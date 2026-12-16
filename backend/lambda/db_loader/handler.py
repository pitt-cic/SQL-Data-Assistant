"""Deploy-time trigger: loads the dataset dumps into Aurora over the RDS Data API and sets up the read-only role.

Databases that already exist are not reloaded, so this is safe to run on every deploy; the read-only role's access
(and the curated `assistant` views) is re-applied each time. To reload one, drop it and redeploy.
"""
import json
import os
import re
import time
import zipfile

import boto3

import pgdump

CLUSTER_ARN = os.environ["DB_CLUSTER_ARN"]
MASTER_SECRET_ARN = os.environ["DB_MASTER_SECRET_ARN"]
RO_SECRET_ARN = os.environ["DB_RO_SECRET_ARN"]
RO_USER = "assistant_ro"
# Datasets and privacy lists come from config/assistant.yaml; CDK passes them in as JSON (infra-stack.ts)
_LOADER = json.loads(os.environ["LOADER_CONFIG"])
DUMPS = _LOADER["dumps"]  # database name (= dataset key in the app) -> dump file
SEARCH_PATHS = _LOADER["search_paths"]
# The read-only role only sees the `assistant` schema of the curated databases: one view per source table/view,
# minus the hidden relations and columns (personal and contact details, tax and regulatory IDs, VINs and serials,
# source system internals). The views keep the source names, so queries read the same as before.
ASSISTANT_SCHEMA = "assistant"
CURATED = _LOADER["curated"]
HIDDEN_RELATIONS = set(_LOADER["hidden_relations"])
HIDDEN_COLUMNS = set(_LOADER["hidden_columns"])
MAX_BATCH_SQL = 60_000
RESUME_WAIT_S = 180
SKIP_RE = re.compile(r"(?is)^(SET\s|SELECT\s+pg_catalog\.set_config\()")
TOLERATED_RE = re.compile(r"(?is)^(CREATE EXTENSION IF NOT EXISTS pg_stat_statements|COMMENT ON EXTENSION)")

rds = boto3.client("rds-data")


def execute(sql, database="postgres"):
    deadline = time.monotonic() + RESUME_WAIT_S
    while True:
        try:
            return rds.execute_statement(resourceArn=CLUSTER_ARN, secretArn=MASTER_SECRET_ARN, database=database, sql=sql)
        except rds.exceptions.DatabaseResumingException:
            if time.monotonic() > deadline:
                raise
            print("Database is resuming, waiting...")
            time.sleep(10)


def literal(value):
    return "NULL" if value is None else "'" + value.replace("'", "''") + "'"


def quote_ident(name):
    return '"' + name.replace('"', '""') + '"'


def insert_batches(table, columns, rows):
    head = f"INSERT INTO {table} ({', '.join(columns)}) VALUES "
    batch, size = [], len(head)
    for row in rows:
        values = "(" + ", ".join(literal(v) for v in row) + ")"
        if batch and size + len(values) + 1 > MAX_BATCH_SQL:
            yield head + ",".join(batch)
            batch, size = [], len(head)
        batch.append(values)
        size += len(values) + 1
    if batch:
        yield head + ",".join(batch)


def database_exists(name):
    result = execute(f"SELECT 1 FROM pg_database WHERE datname = {literal(name)}")
    return bool(result["records"])


def load_dump(database, path):
    statements = copies = 0
    for item in pgdump.read(path):
        if item[0] == "copy":
            _, table, columns, rows = item
            for sql in insert_batches(table, columns, rows):
                execute(sql, database)
            copies += 1
            continue
        sql = item[1]
        if SKIP_RE.match(sql):
            continue
        try:
            execute(sql, database)
        except Exception as e:
            if not TOLERATED_RE.match(sql):
                raise RuntimeError(f"{database}: failed on statement:\n{sql[:500]}") from e
            print(f"{database}: skipped optional statement ({e}): {sql[:80]}")
        statements += 1
    print(f"{database}: ran {statements} statements and loaded {copies} tables")


def setup_read_only_role():
    password = json.loads(boto3.client("secretsmanager").get_secret_value(SecretId=RO_SECRET_ARN)["SecretString"])["password"]
    exists = execute(f"SELECT 1 FROM pg_roles WHERE rolname = {literal(RO_USER)}")["records"]
    execute(f"{'ALTER' if exists else 'CREATE'} ROLE {RO_USER} WITH LOGIN PASSWORD {literal(password)}")
    execute(f"ALTER ROLE {RO_USER} SET default_transaction_read_only = on")
    execute(f"ALTER ROLE {RO_USER} SET statement_timeout = '10s'")


def strings(result):
    return [[f.get("stringValue") for f in record] for record in result["records"]]


def create_assistant_views(database, source_schemas):
    """(Re)build the curated `assistant` schema: one view per source relation with the hidden columns left out.

    Views read the source tables with their owner's rights, so the read-only role needs no access to them.
    Comments on the source tables and columns are copied over, and single-column keys become column comments; the
    app puts both in the model's schema prompt (keys as join hints).
    """
    schemas = ", ".join(literal(s) for s in source_schemas)
    columns = strings(execute(f"""
        SELECT n.nspname, c.relname, a.attname, obj_description(c.oid, 'pg_class'), col_description(c.oid, a.attnum)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE n.nspname IN ({schemas}) AND c.relkind IN ('r', 'p', 'v', 'm')
        ORDER BY n.nspname, c.relname, a.attnum""", database))
    views, table_comments, comments = {}, {}, {}
    for schema, name, column, table_comment, column_comment in columns:
        if name in HIDDEN_RELATIONS or column in HIDDEN_COLUMNS:
            continue
        views.setdefault((schema, name), []).append(column)
        if table_comment:
            table_comments[name] = table_comment
        if column_comment:
            comments[(name, column)] = [column_comment]
    names = [name for _, name in views]
    duplicates = {name for name in names if names.count(name) > 1}
    if duplicates:
        raise RuntimeError(f"{database}: relations with the same name in {source_schemas}: {sorted(duplicates)}")

    execute(f"DROP SCHEMA IF EXISTS {ASSISTANT_SCHEMA} CASCADE", database)
    execute(f"CREATE SCHEMA {ASSISTANT_SCHEMA}", database)
    for (schema, name), cols in views.items():
        execute(f"CREATE VIEW {ASSISTANT_SCHEMA}.{quote_ident(name)} AS SELECT {', '.join(map(quote_ident, cols))} "
                f"FROM {quote_ident(schema)}.{quote_ident(name)}", database)

    exposed = {(name, col) for (_, name), cols in views.items() for col in cols}
    keys = strings(execute(f"""
        SELECT c.relname, a.attname, k.contype::text, fc.relname, fa.attname
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.conkey[1]
        LEFT JOIN pg_class fc ON fc.oid = k.confrelid
        LEFT JOIN pg_attribute fa ON fa.attrelid = fc.oid AND fa.attnum = k.confkey[1]
        WHERE n.nspname IN ({schemas}) AND k.contype IN ('p', 'f') AND cardinality(k.conkey) = 1""", database))
    for table, column, kind, ref_table, ref_column in keys:
        if (table, column) not in exposed or (kind == "f" and (ref_table, ref_column) not in exposed):
            continue
        note = "primary key" if kind == "p" else f"references {ref_table}.{ref_column}"
        comments.setdefault((table, column), []).append(note)
    for table, comment in table_comments.items():
        execute(f"COMMENT ON VIEW {ASSISTANT_SCHEMA}.{quote_ident(table)} IS {literal(comment)}", database)
    for (table, column), notes in comments.items():
        execute(f"COMMENT ON COLUMN {ASSISTANT_SCHEMA}.{quote_ident(table)}.{quote_ident(column)} "
                f"IS {literal('; '.join(notes))}", database)
    print(f"{database}: created {len(views)} views in {ASSISTANT_SCHEMA}")


def grant_read_only(database):
    """Give the read-only role SELECT on what the assistant may read, and nothing else. Safe to re-run."""
    execute(f"GRANT CONNECT ON DATABASE {database} TO {RO_USER}")
    curated = database in CURATED
    if curated:
        create_assistant_views(database, CURATED[database])
    schemas = execute("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' "
                      "AND nspname <> 'information_schema'", database)["records"]
    for (field,) in schemas:
        schema = quote_ident(field["stringValue"])
        # Functions in the dumps (e.g. tin_hash and pgcrypto) are not for the assistant; owners keep their access
        execute(f"REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA {schema} FROM PUBLIC", database)
        if curated and field["stringValue"] != ASSISTANT_SCHEMA:
            execute(f"REVOKE ALL ON ALL TABLES IN SCHEMA {schema} FROM {RO_USER}", database)
            execute(f"REVOKE USAGE ON SCHEMA {schema} FROM {RO_USER}", database)
            continue
        execute(f"GRANT USAGE ON SCHEMA {schema} TO {RO_USER}", database)
        execute(f"GRANT SELECT ON ALL TABLES IN SCHEMA {schema} TO {RO_USER}", database)
    # Extension views such as pg_stat_statements show other sessions' SQL
    for schema, name in strings(execute("""
            SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_depend d ON d.objid = c.oid AND d.deptype = 'e'
            WHERE c.relkind IN ('r', 'v', 'm') AND n.nspname NOT LIKE 'pg\\_%'""", database)):
        execute(f"REVOKE ALL ON {quote_ident(schema)}.{quote_ident(name)} FROM PUBLIC, {RO_USER}", database)
    if database in SEARCH_PATHS:
        execute(f"ALTER ROLE {RO_USER} IN DATABASE {database} SET search_path = {SEARCH_PATHS[database]}")


def handler(_event, _context):
    archive = "/tmp/dumps.zip"
    boto3.client("s3").download_file(os.environ["DUMPS_BUCKET"], os.environ["DUMPS_KEY"], archive)
    with zipfile.ZipFile(archive) as z:
        z.extractall("/tmp/dumps")

    setup_read_only_role()
    for database, filename in DUMPS.items():
        if database_exists(database):
            print(f"{database}: already exists, skipping load")
            grant_read_only(database)  # re-applied so access changes reach existing databases
            continue
        execute(f"CREATE DATABASE {database}")
        # Each Data API call is its own session, so the dump's `SET check_function_bodies = false` is applied
        # database-wide instead (functions in the dump reference tables created after them).
        execute(f"ALTER DATABASE {database} SET check_function_bodies = false")
        try:
            load_dump(database, f"/tmp/dumps/{filename}")
            execute(f"ALTER DATABASE {database} RESET check_function_bodies")
            execute("ANALYZE", database)
        except Exception:
            execute(f"DROP DATABASE {database}")  # leave nothing half-loaded; the next deploy retries
            raise
        grant_read_only(database)
        print(f"{database}: loaded")
    return {"status": "ok"}
