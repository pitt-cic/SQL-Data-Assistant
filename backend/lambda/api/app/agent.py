"""Claude tool-use agent on AWS Bedrock (Converse API): queries the PostgreSQL datasets, builds charts, explains results."""
import json
import time
from functools import lru_cache

import pandas as pd

from .config import DATASETS, GUARDRAIL_ID, GUARDRAIL_VERSION, MODEL_ID, bedrock_client, friendly_aws_error
from .db import records, run_query
from .knowledge import build_system_prompt

MAX_STEPS = 8
MODEL_PREVIEW_ROWS = 50  # rows of each result the model sees
TABLE_ROWS = 500  # rows of each result sent to the browser
CHART_ROWS = 500
CHART_TYPES = ["bar", "line", "pie", "scatter"]
PROMPT_TTL_S = 3600

TOOLS = {"tools": [
    {"toolSpec": {
        "name": "run_sql",
        "description": "Run one read-only PostgreSQL SELECT/WITH query against one dataset. Returns a result_id, the "
                       f"column names, the total row count and the first {MODEL_PREVIEW_ROWS} rows.",
        "inputSchema": {"json": {
            "type": "object",
            "properties": {
                "dataset": {"type": "string", "enum": list(DATASETS)},
                "sql": {"type": "string", "description": "A single PostgreSQL SELECT or WITH statement."},
                "purpose": {"type": "string", "description": "Short phrase shown to the user, e.g. 'Count orders per store'."},
            },
            "required": ["dataset", "sql", "purpose"],
        }},
    }},
    {"toolSpec": {
        "name": "make_chart",
        "description": "Show a chart of a previous run_sql result to the user. x is the category/time column, y one "
                       "or more numeric columns. For long-format data (one row per x and category) pass a single y "
                       "column and the category column as series; it is pivoted into one line/bar per category.",
        "inputSchema": {"json": {
            "type": "object",
            "properties": {
                "result_id": {"type": "string"},
                "chart_type": {"type": "string", "enum": CHART_TYPES},
                "x": {"type": "string"},
                "y": {"type": "array", "items": {"type": "string"}, "minItems": 1},
                "series": {"type": "string", "description": "Optional category column to split y into several series. "
                           "Use it when comparing groups the user mentioned (e.g. store formats) so the legend names "
                           "each group."},
                "title": {"type": "string", "description": "Names what is compared, e.g. 'Revenue by "
                          "category: online vs in-store'."},
                "x_label": {"type": "string", "description": "Plain-language axis title, e.g. 'Product category'."},
                "y_label": {"type": "string", "description": "Plain-language axis title with units, e.g. "
                            "'Orders' or 'Revenue ($)'."},
                "description": {"type": "string", "description": "1-2 plain-language sentences on what the chart "
                                "shows and how to read it, saved with the chart if the user pins it. No numbers that "
                                "aren't in the data."},
            },
            "required": ["result_id", "chart_type", "x", "y", "title", "x_label", "y_label", "description"],
        }},
    }},
    {"toolSpec": {
        "name": "ask_user",
        "description": "Ask the user ONE clarifying question when their request is too vague to query well, with 2-5 "
                       "clickable answer options drawn from what the data actually contains. Call it on its own; "
                       "this ends your turn and the user's reply comes back as this tool's result.",
        "inputSchema": {"json": {
            "type": "object",
            "properties": {
                "question": {"type": "string"},
                "options": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 5,
                            "description": "Short, plain-language answers naming real things in the data."},
            },
            "required": ["question", "options"],
        }},
    }},
    {"toolSpec": {
        "name": "suggest_followups",
        "description": "Offer 2-4 short follow-up questions the data can answer, shown as clickable chips under your "
                       "answer. Call it once, after your make_chart calls; then write your final answer as text.",
        "inputSchema": {"json": {
            "type": "object",
            "properties": {
                "questions": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 4},
            },
            "required": ["questions"],
        }},
    }},
]}
# Tools that end the turn and wait for the user; their tool result is the user's next message
TURN_ENDING = {"ask_user": ("ask", lambda a: {"question": a.get("question", ""), "options": a.get("options", [])}),
               "suggest_followups": ("followups", lambda a: {"questions": a.get("questions", [])})}


_prompt = {"built_at": 0.0, "text": ""}


def system_prompt():
    """The system prompt, rebuilt from the live schema every PROMPT_TTL_S so schema changes are picked up."""
    if time.monotonic() - _prompt["built_at"] > PROMPT_TTL_S or not _prompt["text"]:
        _prompt["text"], _prompt["built_at"] = build_system_prompt(), time.monotonic()
    return _prompt["text"]


@lru_cache(maxsize=1)
def client():
    return bedrock_client()


# ---------- results & charts ----------

def chart_data(df, spec):
    """Return (rows as dicts, y keys) ready for the frontend, pivoting long data when spec has a series."""
    x, ys, series = spec["x"], list(spec["y"]), spec.get("series")
    missing = [c for c in [x, *ys, *([series] if series else [])] if c not in df.columns]
    if missing:
        raise ValueError(f"Columns not in result: {missing}. Available: {list(df.columns)}")
    if series:
        wide = df.pivot_table(index=x, columns=series, values=ys[0], aggfunc="sum", sort=False).reset_index()
        wide.columns = [str(c) for c in wide.columns]
        df, ys = wide, [c for c in wide.columns if c != x]
    else:
        df = df[[x, *ys]]
    df = df.head(CHART_ROWS).copy()
    if spec["chart_type"] != "scatter":
        df[x] = df[x].where(df[x].notna(), "(none)").astype(str)
    for y in ys:
        df[y] = pd.to_numeric(df[y], errors="coerce")
    cols = list(df.columns)
    return [dict(zip(cols, r)) for r in records(df)], ys


# ---------- tools ----------

def _run_sql(session, args, emit):
    dataset, sql = args["dataset"], args["sql"]
    emit("sql", {"dataset": dataset, "sql": sql, "purpose": args.get("purpose", "")})
    df, truncated = run_query(dataset, sql)
    result_id = session.add_result(dataset, sql, df, truncated)
    emit("table", {"result_id": result_id, "dataset": dataset, "sql": sql, "columns": list(df.columns),
                   "rows": records(df.head(TABLE_ROWS)), "row_count": len(df), "truncated": truncated})
    return {"result_id": result_id, "columns": list(df.columns), "row_count": len(df),
            "truncated_at_5000_rows": truncated, "rows": records(df.head(MODEL_PREVIEW_ROWS))}


def _chart_spec(args):
    return {k: args[k] for k in ("chart_type", "x", "y", "series", "title", "x_label", "y_label", "description") if args.get(k)}


def _make_chart(session, args, emit):
    result = session.results.get(args["result_id"])
    if result is None:
        raise ValueError(f"Unknown result_id {args['result_id']!r}. Known: {list(session.results)}")
    spec = _chart_spec(args)
    rows, ys = chart_data(session.result_df(args["result_id"]), spec)
    emit("chart", {"spec": spec, "y_keys": ys, "data": rows, "result_id": args["result_id"],
                   "dataset": result["dataset"], "sql": result["sql"]})
    return {"ok": True, "points": len(rows), "series": ys}


NOT_ANSWERED = ("The follow-ups are shown to the user. Now write your final answer as text (direct answer, key numbers, "
                "caveats). Do not call suggest_followups again.")
NUDGE = "Write your final answer now as text: the direct answer, the key numbers and any caveats."
# How answers to ask_user / suggest_followups were stored before they became their own text block (see _user_turn).
# Still read by transcript() so older chats reopen correctly.
REPLY_PREFIX = "The user replied: "


def _early_followups(session, args, emit):
    """suggest_followups called without the answer text: show them and have the model write the answer next."""
    event, payload = TURN_ENDING["suggest_followups"]
    emit(event, payload(args))
    return {"shown": True, "note": NOT_ANSWERED}


TOOL_FUNCS = {"run_sql": _run_sql, "make_chart": _make_chart, "suggest_followups": _early_followups}


def _json_safe(obj):
    return json.loads(json.dumps(obj, default=str))


# ---------- loop ----------

def _user_turn(session, user_text):
    """Append the user's message. If the last turn ended on ask_user / suggest_followups, the reply is the result
    of those tool uses (Converse needs a toolResult for every toolUse before the conversation can go on)."""
    last = session.messages[-1] if session.messages else None
    pending = [c["toolUse"] for c in last["content"] if "toolUse" in c] if last and last["role"] == "assistant" else []
    if not pending:
        session.messages.append({"role": "user", "content": [{"text": user_text}]})
        return
    results = []
    for use in pending:
        if use["name"] in TURN_ENDING:
            results.append({"toolResult": {"toolUseId": use["toolUseId"],
                                           "content": [{"text": "The user replied in the message below."}]}})
        else:
            results.append({"toolResult": {"toolUseId": use["toolUseId"], "status": "error",
                                           "content": [{"text": "Not run: the turn ended to wait for the user."}]}})
    # The reply is its own text block so the Guardrail can check it (see _guarded)
    session.messages.append({"role": "user", "content": [*results, {"text": user_text}]})


def _guarded(messages, turn):
    """Messages for Converse, with the user's text of this turn marked as guardContent. The Guardrail's input
    checks then apply to what the user typed, not to SQL results or earlier (already checked) turns."""
    if not GUARDRAIL_ID:
        return messages
    marked = {**messages[turn], "content": [{"guardContent": {"text": {"text": c["text"]}}} if "text" in c else c
                                            for c in messages[turn]["content"]]}
    return [*messages[:turn], marked, *messages[turn + 1:]]


def _ending(tool_uses, text):
    """The turn-ending tool uses of an assistant message. Follow-ups only end the turn alongside the written answer;
    without it they run as a normal tool (see _early_followups) so the model goes on to chart and explain."""
    return [u for u in tool_uses if u["name"] in TURN_ENDING and (text.strip() or u["name"] != "suggest_followups")]


def chat(session, user_text, emit):
    """Run one user turn and persist it. `emit(event, payload)` is called for every UI event."""
    _user_turn(session, user_text)
    turn = len(session.messages) - 1
    guardrail = {"guardrailConfig": {"guardrailIdentifier": GUARDRAIL_ID, "guardrailVersion": GUARDRAIL_VERSION,
                                     "trace": "disabled"}} if GUARDRAIL_ID else {}
    queried = nudged = False
    try:
        for _ in range(MAX_STEPS):
            emit("status", {"text": "Thinking..."})
            # A Guardrail block comes back as an ordinary text reply (its blocked message) and ends the turn
            response = client().converse(
                modelId=MODEL_ID,
                system=[{"text": system_prompt()}, {"cachePoint": {"type": "default"}}],
                messages=_guarded(session.messages, turn),
                toolConfig=TOOLS,
                inferenceConfig={"maxTokens": 4000},
                **guardrail,
            )
            message = response["output"]["message"]
            session.messages.append(message)
            tool_uses = [c["toolUse"] for c in message["content"] if "toolUse" in c]
            text = "".join(c.get("text", "") for c in message["content"])
            ending = _ending(tool_uses, text)
            if not tool_uses or ending:
                if not tool_uses and not text.strip() and queried and not nudged:  # never end on charts alone
                    nudged = True
                    session.messages.append({"role": "user", "content": [{"text": NUDGE}]})
                    continue
                session.commit()
                if text.strip():
                    emit("text", {"text": text})
                for use in ending:
                    event, payload = TURN_ENDING[use["name"]]
                    emit(event, payload(use["input"]))
                return
            if text.strip():
                emit("note", {"text": text})

            results = []
            for use in tool_uses:
                name, args = use["name"], use["input"]
                if name == "run_sql":
                    queried = True
                    emit("status", {"text": f"Querying {args.get('dataset', '').upper()}: {args.get('purpose', '')}"})
                try:
                    out = TOOL_FUNCS[name](session, args, emit)
                    results.append({"toolResult": {"toolUseId": use["toolUseId"], "content": [{"json": _json_safe(out)}]}})
                except Exception as e:  # SQL / spec errors go back to the model so it can fix them
                    emit("tool_error", {"tool": name, "error": str(e)})
                    results.append({"toolResult": {"toolUseId": use["toolUseId"], "status": "error",
                                                   "content": [{"text": f"Error: {e}"}]}})
            session.messages.append({"role": "user", "content": results})

        stop = "_I stopped after several steps without a final answer. Try narrowing the question._"
        session.messages.append({"role": "assistant", "content": [{"text": stop}]})  # keep user/assistant alternation
        session.commit()
        emit("text", {"text": stop})
    except Exception as e:  # Bedrock / credential errors: drop this turn so the conversation stays valid
        session.rollback()
        emit("error", {"text": friendly_aws_error(e)})


# ---------- history ----------

def _assistant_turn():
    return {"role": "assistant", "queries": [], "charts": [], "notes": [], "text": ""}


def _result_texts(result):
    return [c["text"] for c in result.get("content", []) if "text" in c]


def transcript(session):
    """Rebuild what the chat showed from the stored Converse messages, as a list of turns:
    {"role": "user", "text"} or {"role": "assistant", "queries", "charts", "notes", "text", "question"?,
    "followups"?, "error"?}. Tables carry the model's preview rows; chart data is re-run from the stored SQL."""
    turns, current, calls = [], None, {}  # calls: toolUseId -> (tool name, input, query dict for run_sql)
    for message in session.messages:
        content = message["content"]
        if message["role"] == "user":
            user_text = None
            for c in content:
                if "text" in c and c["text"] != NUDGE:
                    user_text = c["text"]
                elif "toolResult" in c:
                    result = c["toolResult"]
                    reply = next((t for t in _result_texts(result) if t.startswith(REPLY_PREFIX)), None)
                    if reply is not None:
                        user_text = reply[len(REPLY_PREFIX):]
                    elif current is not None and result["toolUseId"] in calls:
                        _apply_result(session, current, *calls.pop(result["toolUseId"]), result)
            if user_text is not None:
                turns.append({"role": "user", "text": user_text})
                current = None
            continue

        if current is None:
            current = _assistant_turn()
            turns.append(current)
        tool_uses = [c["toolUse"] for c in content if "toolUse" in c]
        text = "".join(c.get("text", "") for c in content).strip()
        ending = _ending(tool_uses, text)
        if text:
            if not tool_uses or ending:
                current["text"] = text
            else:
                current["notes"].append(text)
        for use in tool_uses:
            name, args = use["name"], use["input"]
            if name == "run_sql":
                query = {"dataset": args.get("dataset", ""), "sql": args.get("sql", ""), "purpose": args.get("purpose", "")}
                current["queries"].append(query)
                calls[use["toolUseId"]] = (name, args, query)
            elif name == "make_chart":
                calls[use["toolUseId"]] = (name, args, None)
            elif name == "ask_user":
                current["question"] = TURN_ENDING[name][1](args)
            elif name == "suggest_followups":
                current["followups"] = TURN_ENDING[name][1](args)["questions"]
    return turns


def _apply_result(session, turn, name, args, query, result):
    """Fill in a run_sql table / make_chart chart from its stored toolResult."""
    failed = result.get("status") == "error"
    if name == "run_sql":
        if failed:
            query["error"] = " ".join(_result_texts(result)).removeprefix("Error: ")
            return
        out = next((c["json"] for c in result.get("content", []) if "json" in c), {})
        query["table"] = {"result_id": out.get("result_id"), "dataset": query["dataset"], "sql": query["sql"],
                          "columns": out.get("columns", []), "rows": out.get("rows", []),
                          "row_count": out.get("row_count", 0), "truncated": bool(out.get("truncated_at_5000_rows"))}
    elif name == "make_chart" and not failed:
        result_id = args.get("result_id")
        stored = session.results.get(result_id)
        if stored is None:
            return
        spec = _chart_spec(args)
        try:
            rows, ys = chart_data(session.result_df(result_id), spec)
        except Exception as e:  # e.g. the database is waking up; the rest of the transcript still shows
            turn["error"] = f"Couldn't redraw the chart \"{spec.get('title', '')}\": {e}"
            return
        turn["charts"].append({"spec": spec, "y_keys": ys, "data": rows, "result_id": result_id,
                               "dataset": stored["dataset"], "sql": stored["sql"]})
