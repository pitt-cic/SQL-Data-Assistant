"""API Gateway proxy-response helpers shared by the REST handler."""
import json

from .config import ALLOWED_ORIGINS


class HttpError(Exception):
    def __init__(self, status, detail):
        super().__init__(detail)
        self.status, self.detail = status, detail


def cors_headers(event):
    origin = (event.get("headers") or {}).get("origin") or (event.get("headers") or {}).get("Origin")
    allowed = origin if origin in ALLOWED_ORIGINS else (ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else "*")
    return {"Access-Control-Allow-Origin": allowed, "Access-Control-Allow-Credentials": "true", "Vary": "Origin"}


def response(event, status, body, headers=None, raw=False):
    """JSON-encode `body` (unless raw) into a Lambda proxy response with CORS headers."""
    return {
        "statusCode": status,
        "headers": {**cors_headers(event), "Content-Type": "application/json", **(headers or {})},
        "body": body if raw else json.dumps(body, default=str),
    }
