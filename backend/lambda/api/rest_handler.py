"""REST API Lambda for the SQL Data Assistant. API Gateway (Cognito-authorized) routes every method here."""
import json

from app import agent, pins, sessions
from app.config import AWS_REGION, MODEL_ID
from app.db import allowed_relations, clean_sql, run_query, table_list
from app.http import HttpError, response
from app.settings import APP, DATASETS, LABELS, OVERVIEW, STARTER_QUESTIONS


def info(event):
    return {"model": MODEL_ID, "region": AWS_REGION,
            "app": {k: APP[k] for k in ("name", "welcome_title", "welcome_text", "input_placeholder")},
            "datasets": [{"name": k, "label": LABELS[k], "description": v} for k, v in DATASETS.items()],
            "examples": STARTER_QUESTIONS}


def tables(event):
    dataset = _param(event, "dataset")
    _check_dataset(dataset)
    return table_list(dataset)


def result_csv(event):
    session, result_id = _own_session(event), _param(event, "result_id")
    if result_id not in session.results:
        raise HttpError(404, "Result not found.")
    try:
        df = session.result_df(result_id)
    except Exception as e:
        raise HttpError(400, f"Could not re-run query: {e}")
    return response(event, 200, df.to_csv(index=False), raw=True, headers={
        "Content-Type": "text/csv", "Content-Disposition": f'attachment; filename="{result_id}.csv"'})


def overview(event):
    dataset = _param(event, "dataset")
    _check_dataset(dataset)
    cfg = OVERVIEW[dataset]
    kpis = []
    for kpi in cfg["kpis"]:
        label, sql = kpi["label"], kpi["sql"]
        value = run_query(dataset, sql)[0].iat[0, 0]
        kpis.append({"label": label, "value": value.item() if hasattr(value, "item") else value})  # numpy -> Python
    charts = []
    for chart in cfg["charts"]:
        title, kind, sql = chart["title"], chart["type"], chart["sql"]
        df, _ = run_query(dataset, sql)
        spec = {"chart_type": kind, "x": df.columns[0], "y": [df.columns[1]], "title": title}
        data, ys = agent.chart_data(df, spec)
        charts.append({"spec": spec, "y_keys": ys, "data": data, "dataset": dataset, "sql": sql})
    return {"kpis": kpis, "charts": charts}


def list_conversations(event):
    return sessions.list_for(_user(event))


def get_conversation(event):
    session = _own_session(event)
    return {"id": session.id, "title": session.title, "created_at": session.created_at,
            "turns": agent.transcript(session)}


def delete_conversation(event):
    sessions.delete(_own_session(event).id)
    return {"ok": True}


def list_pins(event):
    return pins.load(_user(event))


MAX_QUESTION = 500  # characters of the chat question kept with a pin


def add_pin(event):
    body = _body(event)
    missing = [k for k in ("title", "dataset", "sql", "spec") if k not in body]
    if missing:
        raise HttpError(400, f"Missing fields: {missing}")
    _check_dataset(body["dataset"])
    try:  # pin SQL is re-run live, so reject SQL the assistant itself couldn't run
        clean_sql(body["sql"], allowed_relations(body["dataset"]))
    except ValueError as e:
        raise HttpError(400, f"Can't pin this chart: {e}")
    question = body.get("question")
    if question is not None and not isinstance(question, str):
        raise HttpError(400, "question must be a string")
    return pins.add(body["title"], body["dataset"], body["sql"], body["spec"], _user(event),
                    (question or "").strip()[:MAX_QUESTION] or None)


def delete_pin(event):
    pins.remove(_own_pin(event)["id"])
    return {"ok": True}


def pin_data(event):
    pin = _own_pin(event)
    try:
        df, _ = run_query(pin["dataset"], pin["sql"])
        data, ys = agent.chart_data(df, pin["spec"])
    except Exception as e:
        raise HttpError(400, f"Could not refresh pin: {e}")
    return {"data": data, "y_keys": ys}


ROUTES = {
    ("GET", "/info"): info,
    ("GET", "/datasets/{dataset}/tables"): tables,
    ("GET", "/results/{conversation_id}/{result_id}"): result_csv,
    ("GET", "/overview/{dataset}"): overview,
    ("GET", "/conversations"): list_conversations,
    ("GET", "/conversations/{conversation_id}"): get_conversation,
    ("DELETE", "/conversations/{conversation_id}"): delete_conversation,
    ("GET", "/pins"): list_pins,
    ("POST", "/pins"): add_pin,
    ("DELETE", "/pins/{pin_id}"): delete_pin,
    ("GET", "/pins/{pin_id}/data"): pin_data,
}


def handler(event, _context):
    route = ROUTES.get((event["httpMethod"], event["resource"]))
    try:
        if route is None:
            raise HttpError(404, "Not found")
        result = route(event)
        return result if isinstance(result, dict) and "statusCode" in result else response(event, 200, result)
    except HttpError as e:
        return response(event, e.status, {"detail": e.detail})
    except Exception as e:
        print(f"Unhandled error on {event['httpMethod']} {event['resource']}: {e!r}")
        return response(event, 500, {"detail": "Something went wrong on the server."})  # details stay in the logs


def _param(event, name):
    return (event.get("pathParameters") or {})[name]


def _user(event):
    return event["requestContext"]["authorizer"]["claims"]["sub"]


def _own_session(event):
    """The conversation in the path, if it belongs to the caller."""
    try:
        session = sessions.load(_param(event, "conversation_id"), _user(event))
    except PermissionError as e:
        raise HttpError(403, str(e))
    if not session:
        raise HttpError(404, "Conversation not found.")
    return session


def _own_pin(event):
    """The pin in the path, if the caller pinned it. Other users' pins are reported as missing."""
    pin = pins.get(_param(event, "pin_id"))
    if not pin or pin.get("created_by") != _user(event):
        raise HttpError(404, "Pin not found")
    return pin


def _body(event):
    try:
        return json.loads(event.get("body") or "{}")
    except json.JSONDecodeError:
        raise HttpError(400, "Body must be JSON")


def _check_dataset(dataset):
    if dataset not in DATASETS:
        raise HttpError(404, f"Unknown dataset {dataset!r}")
