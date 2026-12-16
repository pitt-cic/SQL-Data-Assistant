"""The agent's system prompt: instructions and SQL rules from config/assistant.yaml plus each dataset's schema, read
live from the databases."""
import re
from concurrent.futures import ThreadPoolExecutor

from .settings import DATASETS, INSTRUCTIONS, REFUSAL, SQL_RULES
from .db import schema_ddl, search_path

_PLACEHOLDER_RE = re.compile(r"\{(refusal|sql_rules|datasets)\}")


def _dataset_block(db_name):
    return "\n".join([f"## Dataset `{db_name}`: {DATASETS[db_name]}",
                      f"Schemas on the search path (unqualified table names work): {search_path(db_name)}",
                      "### Schema", "```sql", *schema_ddl(db_name), "```"])


def build_system_prompt():
    with ThreadPoolExecutor(max_workers=len(DATASETS)) as pool:
        blocks = list(pool.map(_dataset_block, DATASETS))
    # One pass over the three placeholders only: other braces (e.g. in SQL examples) are left alone, and a placeholder
    # written inside the refusal or a SQL rule is not filled in a second time
    values = {"refusal": REFUSAL, "sql_rules": "\n".join(SQL_RULES), "datasets": "\n\n".join(blocks)}
    return _PLACEHOLDER_RE.sub(lambda m: values[m.group(1)], INSTRUCTIONS.strip()) + "\n"
