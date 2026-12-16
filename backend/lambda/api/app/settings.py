"""Assistant settings from config/assistant.yaml: app text, agent instructions, datasets and dashboard overviews.

The deployed Lambda has a copy bundled as assistant.yaml next to app/ (see infra-stack.ts). Locally and in tests the
repo's config/assistant.yaml is used. ASSISTANT_CONFIG overrides both; a relative path is read from the repo root,
e.g. ASSISTANT_CONFIG=config/my-data.yaml.
"""
import os
import re
from pathlib import Path

import yaml

_HERE = Path(__file__).resolve().parent
CHART_TYPES = {"bar", "line", "pie", "scatter"}
PLACEHOLDERS = ("{refusal}", "{sql_rules}", "{datasets}")


def repo_root():
    """Only meaningful in a checkout of the repo; the deployed Lambda has no repo around it."""
    return _HERE.parents[3]


def config_path():
    if os.getenv("ASSISTANT_CONFIG"):
        return repo_root() / os.environ["ASSISTANT_CONFIG"]  # an absolute path stays as it is
    bundled = _HERE.parent / "assistant.yaml"
    return bundled if bundled.exists() else repo_root() / "config" / "assistant.yaml"


class ConfigError(ValueError):
    pass


IDENT = re.compile(r"[a-z_][a-z0-9_]*")


def _require(mapping, key, where, kind=str, allow_empty=False):
    value = mapping.get(key) if isinstance(mapping, dict) else None
    if value is None and allow_empty and isinstance(mapping, dict):
        value = mapping[key] = kind()  # `key:` with nothing after it; stored so readers get a real empty list
    if not isinstance(value, kind) or (kind in (str, list, dict) and not value and not allow_empty):
        raise ConfigError(f"assistant.yaml: {where}.{key} is missing or not a {kind.__name__}")
    return value


def _require_texts(mapping, key, where, allow_empty=False):
    """A list whose items are all non-empty text."""
    items = _require(mapping, key, where, list, allow_empty)
    for i, item in enumerate(items):
        if not isinstance(item, str) or not item.strip():
            raise ConfigError(f"assistant.yaml: {where}.{key}[{i}] must be text (put it in quotes if it's a number)")
    return items


def validate(cfg):
    """Checks the parsed file and returns it; raises ConfigError naming the bad field."""
    if not isinstance(cfg, dict):
        raise ConfigError("assistant.yaml: the file is empty or not a mapping")
    app = _require(cfg, "app", "", dict)
    for key in ("name", "welcome_title", "welcome_text", "input_placeholder", "refusal"):
        _require(app, key, "app")
    agent = _require(cfg, "agent", "", dict)
    instructions = _require(agent, "instructions", "agent")
    missing = [p for p in PLACEHOLDERS if p not in instructions]
    if missing:
        raise ConfigError(f"assistant.yaml: agent.instructions must contain {', '.join(missing)}")
    _require_texts(agent, "sql_rules", "agent")
    # Read by the deploy (infra-stack.ts), checked here too so tests catch a broken file before a deploy does
    guardrail = _require(cfg, "guardrail", "", dict)
    _require(guardrail, "off_topic_definition", "guardrail")
    _require_texts(guardrail, "off_topic_examples", "guardrail")
    privacy = _require(cfg, "privacy", "", dict)
    for key in ("hidden_tables", "hidden_columns"):  # may be empty if nothing needs hiding
        _require_texts(privacy, key, "privacy", allow_empty=True)
    datasets = _require(cfg, "datasets", "", dict)
    for name, ds in datasets.items():
        where = f"datasets.{name}"
        if not IDENT.fullmatch(str(name)):
            raise ConfigError(f"assistant.yaml: dataset key {name!r} must be a lowercase database name")
        for key in ("label", "description", "dump"):
            _require(ds, key, where)
        # Database and schema names end up in the loader's SQL, so only plain lowercase names are allowed
        schemas = [_require(ds, "search_path", where)] if "search_path" in ds else []
        schemas += _require_texts(ds, "curated_schemas", where) if "curated_schemas" in ds else []
        for schema in schemas:
            if not IDENT.fullmatch(schema):
                raise ConfigError(f"assistant.yaml: {where}: schema name {schema!r} must be a plain lowercase name")
        _require_texts(ds, "starter_questions", where)
        overview = _require(ds, "overview", where, dict)
        # A dataset may have only KPIs or only charts
        for i, kpi in enumerate(_require(overview, "kpis", f"{where}.overview", list, allow_empty=True)):
            for key in ("label", "sql"):
                _require(kpi, key, f"{where}.overview.kpis[{i}]")
        for i, chart in enumerate(_require(overview, "charts", f"{where}.overview", list, allow_empty=True)):
            for key in ("title", "type", "sql"):
                _require(chart, key, f"{where}.overview.charts[{i}]")
            if chart["type"] not in CHART_TYPES:
                raise ConfigError(f"assistant.yaml: {where}.overview.charts[{i}].type must be one of "
                                  f"{', '.join(sorted(CHART_TYPES))}, not {chart['type']!r}")
    return cfg


def load(path=None):
    with open(path or config_path(), encoding="utf-8") as f:
        return validate(yaml.safe_load(f))


CONFIG = load()
APP = CONFIG["app"]
REFUSAL = APP["refusal"]
INSTRUCTIONS = CONFIG["agent"]["instructions"]
SQL_RULES = CONFIG["agent"]["sql_rules"]
DATASETS = {name: ds["description"] for name, ds in CONFIG["datasets"].items()}
LABELS = {name: ds["label"] for name, ds in CONFIG["datasets"].items()}
STARTER_QUESTIONS = {name: ds["starter_questions"] for name, ds in CONFIG["datasets"].items()}
OVERVIEW = {name: ds["overview"] for name, ds in CONFIG["datasets"].items()}
