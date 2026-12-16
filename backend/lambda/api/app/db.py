"""Read-only access to the dataset databases (Aurora PostgreSQL) over the RDS Data API.

Queries run as the `assistant_ro` role, which is read-only with a 10 s statement timeout (set up by the db_loader).
In datasets with `curated_schemas` that role can only read the curated `assistant` schema, which leaves out the
tables and columns listed under `privacy` in the settings file.
"""
import re
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import boto3
import pandas as pd
import sqlglot
from sqlglot import exp

from .config import AWS_REGION, DATASETS, DB_CLUSTER_ARN, DB_SECRET_ARN

MAX_ROWS = 5000
TIMEOUT_S = 10
RESUME_WAIT_S = 20
RELATIONS_TTL_S = 3600
WRITE_NODES = (exp.Insert, exp.Update, exp.Delete, exp.Merge, exp.Create, exp.Drop, exp.Alter, exp.Command)
# Functions that read server settings (e.g. the TIN salt), run nested SQL, inspect the server or stall it. The
# Data API reuses connections, so set_config here could also outlive the query and switch off the read-only role's
# statement timeout or read-only default for later ones.
BLOCKED_FUNCTIONS = re.compile(r"^(pg_|current_setting$|set_config$|.*_to_xml(schema)?$|query_to_xml|dblink|lo_|"
                               r"inet_(client|server)|txid_|has_.*_privilege$|version$|currentversion$)")
NUMERIC_TYPES = {"numeric", "decimal"}  # returned as strings by the Data API
# Column types whose distinct values are listed in the schema prompt when there are few of them
PROFILE_TYPES = {"text", "character varying", "character", "boolean", "smallint", "integer"}
# Columns whose values are never listed in the prompt, even if a view exposes one by mistake
PROFILE_SKIP = re.compile(r"(?i)(^|_)(email|phone|street|address|vin|serial|hin|tin|ssn|plate|url|contact)(_|$)|"
                          r"(^|_)(first|last)_name$")
PROFILE_MAX_VALUES = 20
PROFILE_MAX_LEN = 40
PROFILE_MAX_LIST = 300  # characters of each column's value list
VIEWDEF_MAX_LEN = 800
PROFILE_WORKERS = 8


@lru_cache(maxsize=1)
def _client():
    return boto3.client("rds-data", region_name=AWS_REGION)


def _value(field):
    if field.get("isNull"):
        return None
    if "arrayValue" in field:
        return [_value({k: v}) for k, vs in field["arrayValue"].items() for v in vs]
    return next(iter(field.values()))


def _execute(db_name, sql):
    """Run one statement. Returns (column names, rows)."""
    if db_name not in DATASETS:
        raise ValueError(f"Unknown dataset {db_name!r}. Use one of: {', '.join(DATASETS)}.")
    client = _client()
    deadline = time.monotonic() + RESUME_WAIT_S
    while True:
        try:
            result = client.execute_statement(resourceArn=DB_CLUSTER_ARN, secretArn=DB_SECRET_ARN,
                                              database=db_name, sql=sql, includeResultMetadata=True)
            break
        except client.exceptions.DatabaseResumingException:
            if time.monotonic() > deadline:
                raise ValueError("The database is waking up after being idle; try again in a few seconds.")
            time.sleep(2)
        except client.exceptions.UnsupportedResultException as e:  # e.g. pg_catalog's one-byte "char" type
            raise ValueError("The result has a column type the Data API can't return; cast that column to text "
                             "(e.g. col::text).") from e
        except client.exceptions.BadRequestException as e:
            message = e.response["Error"]["Message"]
            if "statement timeout" in message:
                raise ValueError(f"Query took longer than {TIMEOUT_S}s and was stopped.") from e
            if "response size" in message.lower():
                raise ValueError("Result too large (over 1 MB); select fewer columns or add a LIMIT.") from e
            raise ValueError(message) from e
    meta = result.get("columnMetadata", [])
    numeric = [m["typeName"].lower() in NUMERIC_TYPES for m in meta]
    rows = []
    for record in result.get("records", []):
        row = [_value(f) for f in record]
        rows.append([float(v) if is_num and v is not None else v for v, is_num in zip(row, numeric)])
    return [m["label"] for m in meta], rows


def _identifier(ident):
    """Name as PostgreSQL resolves it: unquoted identifiers fold to lower case."""
    return ident.this if ident.quoted else ident.this.lower()


def clean_sql(sql, relations=None):
    """Validate one read-only SELECT/WITH query and return it re-generated from its parse tree.

    The re-generated SQL (without comments) is what runs, so the database executes exactly what was checked and
    quoting or nested-comment tricks can't hide anything from the check. `relations` is
    (search path schemas, {(schema, name)}) of the relations the query may read; system catalogs, other schemas
    and functions that read settings, run nested SQL or touch the server are rejected.
    """
    try:
        statements = [s for s in sqlglot.parse(sql, read="postgres") if s is not None]
    except sqlglot.errors.SqlglotError as e:
        raise ValueError(f"Could not parse the query; use plain PostgreSQL SELECT syntax. ({e})") from e
    if len(statements) != 1:
        raise ValueError("Only one statement per query is allowed.")
    tree = statements[0]
    if not isinstance(tree, exp.Query) or tree.args.get("into") or any(tree.find_all(*WRITE_NODES)):
        raise ValueError("Only SELECT / WITH queries are allowed.")
    for func in tree.find_all(exp.Func):
        name = func.name if isinstance(func, exp.Anonymous) else func.sql_name()
        if any(BLOCKED_FUNCTIONS.match(n.lower()) for n in (name, func.key) if n):
            raise ValueError(f"The function {name.lower()}() is not available to the assistant.")
        if isinstance(func.parent, exp.Dot) and func.parent.expression is func:
            raise ValueError("Schema-qualified function calls are not available to the assistant.")
    if relations is not None:
        schemas, allowed = relations
        ctes = {_identifier(c.args["alias"].this) for c in tree.find_all(exp.CTE) if c.args.get("alias")}
        for table in tree.find_all(exp.Table):
            if not isinstance(table.this, exp.Identifier):  # e.g. FROM generate_series(...), checked as a function
                continue
            name, schema = _identifier(table.this), table.args.get("db")
            if table.args.get("catalog"):
                ok = False
            elif schema:
                ok = (_identifier(schema), name) in allowed
            else:
                ok = name in ctes or any((s, name) in allowed for s in schemas)
            if not ok:
                raise ValueError(f"The table {table.sql(dialect='postgres')} is not available to the assistant. "
                                 "Use only the tables in the schema you were given.")
    return tree.sql(dialect="postgres", comments=False)


_relations = {}


def allowed_relations(db_name):
    """(search path schemas, {(schema, name)}) the read-only role can read, cached for RELATIONS_TTL_S."""
    cached = _relations.get(db_name)
    if cached and time.monotonic() - cached[0] < RELATIONS_TTL_S:
        return cached[1]
    _, rows = _execute(db_name, f"SELECT n.nspname, c.relname {_FROM_RELATIONS} WHERE {_USER_RELATIONS}")
    _, path = _execute(db_name, "SELECT current_schemas(false)::text")
    schemas = [s.strip().strip('"') for s in path[0][0].strip("{}").split(",") if s.strip()]
    value = (schemas, {(schema, name) for schema, name in rows})
    _relations[db_name] = (time.monotonic(), value)
    return value


def run_query(db_name, sql):
    """Run a single read-only query. Returns (DataFrame capped at MAX_ROWS, truncated flag)."""
    query = clean_sql(sql, allowed_relations(db_name))
    cols, rows = _execute(db_name, f"SELECT * FROM ({query}) AS q LIMIT {MAX_ROWS + 1}")
    return pd.DataFrame(rows[:MAX_ROWS], columns=cols), len(rows) > MAX_ROWS


# Tables, views and materialized views outside the system schemas that the read-only role may read. pg_class lists
# every relation to every role, so without the privilege check hidden tables would still reach the prompt.
_FROM_RELATIONS = "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
_USER_RELATIONS = ("c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname NOT LIKE 'pg\\_%' "
                   "AND n.nspname <> 'information_schema' "
                   "AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e') "  # not extensions
                   "AND has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')")
_KINDS = {"r": "table", "p": "table", "v": "view", "m": "materialized view"}


def _qualified(schema, name):
    return name if schema == "public" else f"{schema}.{name}"


def table_list(db_name):
    _, rows = _execute(db_name, f"""
        SELECT n.nspname, c.relname, c.relkind::text,
               (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname),
                                                    false, true, '')))[1]::text::bigint
        {_FROM_RELATIONS} WHERE {_USER_RELATIONS}
        ORDER BY c.relkind, n.nspname, c.relname""")
    return [{"name": _qualified(s, name), "type": _KINDS[kind], "rows": count} for s, name, kind, count in rows]


def search_path(db_name):
    """Schemas on the read-only role's search path, e.g. 'central, mart, public'."""
    _, rows = _execute(db_name, "SELECT array_to_string(current_schemas(false), ', ')")
    return rows[0][0]


def _ident(name):
    return '"' + name.replace('"', '""') + '"'


def _one_line(text):
    return " ".join(text.split()) if text else ""


def _truncate(text, limit):
    return text if len(text) <= limit else text[:limit].rstrip() + " …"


def _profile(db_name, schema, name, columns):
    """Row count, null share and (for low-cardinality text/flag columns) distinct values, in one table scan.

    Returns (row count, {column: comment}), or (None, {}) if the query fails so one slow table can't break the prompt.
    """
    exprs = ["count(*)"]
    for col, col_type in columns:
        q = _ident(col)
        exprs.append(f"count({q})")
        if col_type.split("(")[0] in PROFILE_TYPES and not PROFILE_SKIP.search(col):
            exprs.append(f"CASE WHEN count(DISTINCT {q}) <= {PROFILE_MAX_VALUES} "
                         f"THEN string_agg(DISTINCT left({q}::text, {PROFILE_MAX_LEN}), ' | ') END")
        else:
            exprs.append("NULL::text")
    try:
        _, rows = _execute(db_name, f"SELECT {', '.join(exprs)} FROM {_ident(schema)}.{_ident(name)}")
    except Exception as e:
        print(f"Skipping profile of {db_name}.{schema}.{name}: {e}")
        return None, {}
    total, *stats = rows[0]
    notes = {}
    for (col, _), non_null, values in zip(columns, stats[0::2], stats[1::2]):
        parts = []
        if values is not None:
            parts.append(f"values: {_truncate(values, PROFILE_MAX_LIST)}")
        if total and (total - non_null) / total >= 0.5:
            parts.append(f"{round(100 * (total - non_null) / total)}% null")
        if parts:
            notes[col] = "; ".join(parts)
    return total, notes


def schema_ddl(db_name):
    """Compact CREATE statements for the model's system prompt, read live from the database.

    Columns, primary and foreign keys, table/column comments, view definitions, row counts and value profiles
    (distinct values of low-cardinality columns, share of nulls) are all added as SQL comments.
    """
    _, columns = _execute(db_name, f"""
        SELECT n.nspname, c.relname, c.relkind::text, a.attname, format_type(a.atttypid, a.atttypmod),
               obj_description(c.oid, 'pg_class'), col_description(c.oid, a.attnum)
        {_FROM_RELATIONS} JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE {_USER_RELATIONS}
        ORDER BY n.nspname, c.relname, a.attnum""")
    _, keys = _execute(db_name, """
        SELECT n.nspname, c.relname, pg_get_constraintdef(k.oid)
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE k.contype IN ('p', 'f') ORDER BY n.nspname, c.relname, k.contype DESC""")
    _, views = _execute(db_name, f"""
        SELECT n.nspname, c.relname, pg_get_viewdef(c.oid, true)
        {_FROM_RELATIONS} WHERE {_USER_RELATIONS} AND c.relkind IN ('v', 'm')""")
    tables = {}
    for schema, name, kind, col, col_type, table_comment, col_comment in columns:
        entry = tables.setdefault((schema, name), {"kind": kind, "comment": table_comment, "columns": [],
                                                   "comments": {}, "keys": []})
        entry["columns"].append((col, col_type))
        if col_comment:
            entry["comments"][col] = _one_line(col_comment)
    for schema, name, definition in keys:
        if (schema, name) in tables and definition not in tables[(schema, name)]["keys"]:  # some FKs exist twice
            tables[(schema, name)]["keys"].append(definition)
    definitions = {(schema, name): _truncate(_one_line(definition), VIEWDEF_MAX_LEN) for schema, name, definition in views}
    with ThreadPoolExecutor(max_workers=PROFILE_WORKERS) as pool:
        profiles = dict(zip(tables, pool.map(lambda key: _profile(db_name, *key, tables[key]["columns"]), tables)))

    statements = []
    for (schema, name), t in tables.items():
        count, notes = profiles[(schema, name)]
        header = [f"{count} rows" if count is not None else "", _one_line(t["comment"])]
        lines = []
        for col, col_type in t["columns"]:
            comment = "; ".join(c for c in (t["comments"].get(col), notes.get(col)) if c)
            lines.append((f"{col} {col_type}", comment))
        lines += [(key, "") for key in t["keys"]]
        body = "".join(f"\n  {text}{',' if i < len(lines) - 1 else ''}{f' -- {comment}' if comment else ''}"
                       for i, (text, comment) in enumerate(lines))
        head = " -- " + "; ".join(h for h in header if h) if any(header) else ""
        definition = definitions.get((schema, name))
        prefix = f"-- definition: {definition}\n" if definition else ""
        statements.append(f"{prefix}CREATE {_KINDS[t['kind']].upper()} {_qualified(schema, name)} ({head}{body}\n);")
    return statements


def records(df):
    """DataFrame -> JSON-safe list of row lists (NaN -> None)."""
    return df.astype(object).where(df.notna(), None).values.tolist()
