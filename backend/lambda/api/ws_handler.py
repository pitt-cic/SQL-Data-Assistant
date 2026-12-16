"""WebSocket API Lambda: tracks connections and runs chat turns, pushing agent events to the browser.

`sendMessage` returns at once and re-invokes this function asynchronously ("worker" mode), so a turn can
run longer than API Gateway's 29 s integration timeout.
"""
import json
import os
import time
from functools import lru_cache

import boto3

from app import agent, sessions
from app.config import AWS_REGION, CONNECTIONS_TABLE, WS_CALLBACK_URL, table

CONNECTION_TTL_S = 3 * 60 * 60  # API Gateway closes WebSockets after 2 hours anyway
MAX_FRAME_BYTES = 120_000  # API Gateway's WebSocket message limit is 128 KB
ROW_KEYS = {"table": "rows", "chart": "data"}  # events whose row lists are trimmed to fit in one frame
MAX_MESSAGE_CHARS = 2000  # a dashboard question; long pastes are usually prompt-injection attempts


def handler(event, _context):
    if "worker" in event:
        return _work(**event["worker"])
    ctx = event["requestContext"]
    route, connection_id = ctx["routeKey"], ctx["connectionId"]
    if route == "$connect":
        table(CONNECTIONS_TABLE).put_item(Item={"connection_id": connection_id, "user": ctx["authorizer"]["sub"],
                                                "ttl": int(time.time()) + CONNECTION_TTL_S})
    elif route == "$disconnect":
        table(CONNECTIONS_TABLE).delete_item(Key={"connection_id": connection_id})
    elif route == "sendMessage":
        return _send_message(connection_id, event.get("body"))
    return {"statusCode": 200}


def _send_message(connection_id, raw_body):
    try:
        body = json.loads(raw_body or "{}")
    except json.JSONDecodeError:
        body = {}
    message = body.get("message")
    problem = ("Message must be a non-empty string." if not isinstance(message, str) or not message.strip()
               else f"Please keep questions under {MAX_MESSAGE_CHARS:,} characters." if len(message) > MAX_MESSAGE_CHARS
               else None)
    if problem:
        _post(connection_id, "error", {"text": problem})
        _post(connection_id, "done", {})
        return {"statusCode": 400}
    connection = table(CONNECTIONS_TABLE).get_item(Key={"connection_id": connection_id}).get("Item")
    if not connection:
        return {"statusCode": 403}
    boto3.client("lambda", region_name=AWS_REGION).invoke(
        FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"], InvocationType="Event",
        Payload=json.dumps({"worker": {"connection_id": connection_id, "user": connection["user"],
                                       "message": message, "conversation_id": body.get("conversation_id")}}))
    return {"statusCode": 200}


def _work(connection_id, user, message, conversation_id):
    connected = True

    def emit(event, payload):
        nonlocal connected
        if connected:
            connected = _post(connection_id, event, payload)

    try:
        session = sessions.get_session(conversation_id, user, message)
    except PermissionError as e:
        emit("error", {"text": str(e)})
        emit("done", {})
        return
    emit("session", {"conversation_id": session.id})
    try:
        agent.chat(session, message, emit)  # keeps going (and persists the turn) even if the browser has left
    finally:
        emit("done", {})


@lru_cache(maxsize=1)
def _management_client():
    return boto3.client("apigatewaymanagementapi", endpoint_url=WS_CALLBACK_URL, region_name=AWS_REGION)


def _frame(event, payload):
    """Encode one event, dropping trailing rows of large tables/charts until it fits in a WebSocket frame."""
    data = json.dumps({"event": event, "data": payload}, default=str).encode()
    key = ROW_KEYS.get(event)
    while len(data) > MAX_FRAME_BYTES and key and len(payload[key]) > 1:
        payload = {**payload, key: payload[key][: len(payload[key]) // 2]}
        data = json.dumps({"event": event, "data": payload}, default=str).encode()
    return data


def _post(connection_id, event, payload):
    """Send one event to the browser. Returns False once the connection is gone."""
    client = _management_client()
    try:
        client.post_to_connection(ConnectionId=connection_id, Data=_frame(event, payload))
        return True
    except client.exceptions.GoneException:
        return False
