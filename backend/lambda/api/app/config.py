"""Environment settings and AWS clients. Values come from the Lambda environment (set in CDK)."""
import os
from pathlib import Path

import boto3

from .settings import DATASETS, REFUSAL  # noqa: F401  (from config/assistant.yaml)

ROOT = Path(__file__).resolve().parent.parent

AWS_REGION = os.getenv("AWS_REGION", "us-east-1")
MODEL_ID = os.getenv("BEDROCK_MODEL_ID", "us.anthropic.claude-sonnet-5-5")
# Bedrock Guardrail (set in CDK; unset locally, which runs without one)
GUARDRAIL_ID = os.getenv("GUARDRAIL_ID", "")
GUARDRAIL_VERSION = os.getenv("GUARDRAIL_VERSION", "DRAFT")

CONVERSATIONS_TABLE = os.getenv("CONVERSATIONS_TABLE", "")
PINS_TABLE = os.getenv("PINS_TABLE", "")
CONNECTIONS_TABLE = os.getenv("CONNECTIONS_TABLE", "")
USER_POOL_ID = os.getenv("USER_POOL_ID", "")
USER_POOL_CLIENT_ID = os.getenv("USER_POOL_CLIENT_ID", "")
WS_CALLBACK_URL = os.getenv("WS_CALLBACK_URL", "")
DB_CLUSTER_ARN = os.getenv("DB_CLUSTER_ARN", "")
DB_SECRET_ARN = os.getenv("DB_SECRET_ARN", "")  # read-only role
ALLOWED_ORIGINS = [o for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o]

def bedrock_client():
    return boto3.client("bedrock-runtime", region_name=AWS_REGION)


def table(name):
    return boto3.resource("dynamodb", region_name=AWS_REGION).Table(name)


def friendly_aws_error(e):
    if isinstance(e, ValueError):  # our own database errors (e.g. "waking up") are already user-facing
        return str(e)
    print(f"AWS error: {e!r}")  # details stay in the logs; they can name internal resources
    return "The assistant is unavailable right now. Please try again in a moment."
