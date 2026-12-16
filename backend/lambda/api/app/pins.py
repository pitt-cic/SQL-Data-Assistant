"""Pinned dashboard charts, private to the user who pinned them, stored in DynamoDB. Pins keep their SQL so their data
is re-run live."""
import json
import uuid
from datetime import datetime, timezone

from boto3.dynamodb.conditions import Key

from .config import PINS_TABLE, table


def _table():
    return table(PINS_TABLE)


def _from_item(item):
    return {**item, "spec": json.loads(item["spec"])}  # spec is stored as JSON to avoid DynamoDB Decimal conversion


def load(user):
    """The user's pins, oldest first (index by_user: created_by + created_at)."""
    items, kwargs = [], {"IndexName": "by_user", "KeyConditionExpression": Key("created_by").eq(user)}
    while True:
        page = _table().query(**kwargs)
        items += page["Items"]
        if "LastEvaluatedKey" not in page:
            break
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
    return [_from_item(i) for i in items]


def add(title, dataset, sql, spec, created_by, question=None):
    pin = {"id": uuid.uuid4().hex[:12], "title": title, "dataset": dataset, "sql": sql, "spec": spec,
           "created_by": created_by, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if question:  # the chat question the chart answered; older pins don't have one
        pin["question"] = question
    _table().put_item(Item={**pin, "spec": json.dumps(spec)})
    return pin


def get(pin_id):
    item = _table().get_item(Key={"id": pin_id}).get("Item")
    return item and _from_item(item)


def remove(pin_id):
    return "Attributes" in _table().delete_item(Key={"id": pin_id}, ReturnValues="ALL_OLD")
