"""REQUEST authorizer for the WebSocket $connect route: verifies the Cognito ID token passed as ?token=...

(Browsers can't set headers on a WebSocket, and WebSocket APIs have no built-in Cognito authorizer.)
"""
from functools import lru_cache

import jwt

from app.config import AWS_REGION, USER_POOL_CLIENT_ID, USER_POOL_ID

ISSUER = f"https://cognito-idp.{AWS_REGION}.amazonaws.com/{USER_POOL_ID}"


@lru_cache(maxsize=1)
def _jwks():
    return jwt.PyJWKClient(f"{ISSUER}/.well-known/jwks.json")


def handler(event, _context):
    token = (event.get("queryStringParameters") or {}).get("token", "")
    try:
        key = _jwks().get_signing_key_from_jwt(token).key
        claims = jwt.decode(token, key, algorithms=["RS256"], audience=USER_POOL_CLIENT_ID, issuer=ISSUER)
        if claims.get("token_use") != "id":
            raise jwt.InvalidTokenError("not an ID token")
    except jwt.PyJWTError as e:
        print(f"Rejected WebSocket connection: {e}")
        raise Exception("Unauthorized")  # API Gateway turns this exact message into a 401
    return {
        "principalId": claims["sub"],
        "policyDocument": {"Version": "2012-10-17", "Statement": [
            {"Action": "execute-api:Invoke", "Effect": "Allow", "Resource": event["methodArn"]}]},
        "context": {"sub": claims["sub"]},
    }
