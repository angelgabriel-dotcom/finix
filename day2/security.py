"""JWT helpers shared by authentication and protected media routes."""

from __future__ import annotations

import hmac
import os
from datetime import datetime, timedelta, timezone

import jwt

from project_env import load_project_env

load_project_env()

JWT_SECRET = os.environ.get("JWT_SECRET", "").strip()
if not JWT_SECRET:
    raise RuntimeError("Set JWT_SECRET in the environment or project .env before starting the API")

JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_HOURS = 24 * 7
STREAM_TICKET_MINUTES = 10


def create_access_token(email: str) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "sub": email,
            "type": "access",
            "iat": now,
            "exp": now + timedelta(hours=ACCESS_TOKEN_HOURS),
        },
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def decode_access_token(token: str) -> str:
    payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    # Tokens created before token types were introduced remain valid until expiry.
    if payload.get("type") not in (None, "access"):
        raise jwt.InvalidTokenError("Wrong token type")
    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject:
        raise jwt.InvalidTokenError("Token has no subject")
    return subject


def create_stream_ticket(video_id: str, subject: str) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "sub": subject,
            "type": "stream",
            "video_id": video_id,
            "iat": now,
            "exp": now + timedelta(minutes=STREAM_TICKET_MINUTES),
        },
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def decode_stream_ticket(ticket: str, video_id: str) -> str:
    payload = jwt.decode(ticket, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    if payload.get("type") != "stream":
        raise jwt.InvalidTokenError("Wrong token type")
    ticket_video_id = payload.get("video_id")
    if not isinstance(ticket_video_id, str) or not hmac.compare_digest(ticket_video_id, video_id):
        raise jwt.InvalidTokenError("Ticket does not match this stream")
    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject:
        raise jwt.InvalidTokenError("Ticket has no subject")
    return subject
