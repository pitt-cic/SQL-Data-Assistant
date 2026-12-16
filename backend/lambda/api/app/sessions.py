"""Chat conversations persisted in DynamoDB.

One partition per conversation (PK conversation_id), with sort keys:
  meta      owner (Cognito sub), created_at, title (the first question); listed per user by index by_owner
  msg#00001 one Bedrock Converse message, stored as JSON
  res#r1    a run_sql result: dataset, sql, truncated (the rows are re-run from the SQL when needed)
"""
import json
import uuid
from datetime import datetime, timezone

from boto3.dynamodb.conditions import Key

from .config import CONVERSATIONS_TABLE, table
from .db import run_query


def _table():
    return table(CONVERSATIONS_TABLE)


TITLE_CHARS = 80
HISTORY_LIMIT = 50


class Session:
    def __init__(self, id, owner, messages=None, results=None, title="", created_at=""):
        self.id = id
        self.owner = owner
        self.title = title
        self.created_at = created_at
        self.messages = messages or []
        self.results = results or {}  # result_id -> {"dataset", "sql", "truncated", "df" (only once loaded)}
        self._saved = len(self.messages)

    def add_result(self, dataset, sql, df, truncated):
        result_id = f"r{len(self.results) + 1}"
        self.results[result_id] = {"dataset": dataset, "sql": sql, "truncated": truncated, "df": df}
        _table().put_item(Item={"conversation_id": self.id, "sk": f"res#{result_id}",
                                "dataset": dataset, "sql": sql, "truncated": truncated})
        return result_id

    def result_df(self, result_id):
        """DataFrame for a result, re-running its SQL if it came from an earlier turn."""
        result = self.results[result_id]
        if result.get("df") is None:
            result["df"], _ = run_query(result["dataset"], result["sql"])
        return result["df"]

    def rollback(self):
        """Drop the messages added since the last commit (keeps the conversation valid after an error)."""
        del self.messages[self._saved:]

    def commit(self):
        """Persist the messages added since the last commit."""
        with _table().batch_writer() as batch:
            for i in range(self._saved, len(self.messages)):
                batch.put_item(Item={"conversation_id": self.id, "sk": f"msg#{i + 1:05d}",
                                     "message": json.dumps(self.messages[i], default=str)})
        self._saved = len(self.messages)


def _items(conversation_id):
    items, kwargs = [], {"KeyConditionExpression": Key("conversation_id").eq(conversation_id)}
    while True:
        page = _table().query(**kwargs)
        items += page["Items"]
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def load(conversation_id, owner):
    """Return the stored session, None if it doesn't exist; PermissionError if another user owns it."""
    items = _items(conversation_id)
    meta = next((i for i in items if i["sk"] == "meta"), None)
    if meta is None:
        return None
    if meta["owner"] != owner:
        raise PermissionError("This conversation belongs to another user.")
    messages = [json.loads(i["message"]) for i in items if i["sk"].startswith("msg#")]  # sort key keeps them in order
    results = {i["sk"][4:]: {"dataset": i["dataset"], "sql": i["sql"], "truncated": i["truncated"]}
               for i in items if i["sk"].startswith("res#")}
    return Session(conversation_id, owner, messages, results, meta.get("title", ""), meta.get("created_at", ""))


def _title(message):
    text = " ".join(message.split())
    return text if len(text) <= TITLE_CHARS else text[:TITLE_CHARS - 1].rstrip() + "…"


def get_session(conversation_id, owner, first_message=""):
    """Load the conversation, or start a new one (titled after its first message) if there is none."""
    if conversation_id and (session := load(conversation_id, owner)):
        return session
    session = Session(uuid.uuid4().hex, owner, title=_title(first_message),
                      created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"))
    _table().put_item(Item={"conversation_id": session.id, "sk": "meta", "owner": owner,
                            "created_at": session.created_at, "title": session.title})
    return session


def list_for(owner, limit=HISTORY_LIMIT):
    """The owner's most recent conversations, newest first."""
    page = _table().query(IndexName="by_owner", KeyConditionExpression=Key("owner").eq(owner),
                          ScanIndexForward=False, Limit=limit)
    return [{"id": i["conversation_id"], "title": i.get("title", ""), "created_at": i["created_at"]}
            for i in page["Items"]]


def delete(conversation_id):
    """Delete every item of a conversation (check ownership with load first)."""
    with _table().batch_writer() as batch:
        for item in _items(conversation_id):
            batch.delete_item(Key={"conversation_id": item["conversation_id"], "sk": item["sk"]})
