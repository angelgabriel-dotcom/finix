import os
from datetime import datetime, timedelta
import jwt
import hashlib
import hmac
import json
import logging
import re
import secrets
import threading
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from project_env import load_project_env
from send_verifications import send_verification

load_project_env()

log = logging.getLogger("auth")
router = APIRouter(tags=["auth"])

BASE_DIR = Path(__file__).resolve().parent
USERS_FILE = BASE_DIR / "users.json"
LEGACY_FILE = BASE_DIR / "password_logins.txt"

PBKDF2_ITERATIONS = 200_000
MIN_PASSWORD_LENGTH = 6
CODE_TTL_SECONDS = 600
MAX_CODE_ATTEMPTS = 5
JWT_SECRET = os.environ.get("JWT_SECRET", "").strip()
if not JWT_SECRET:
    raise RuntimeError("Set JWT_SECRET in the environment or project .env before starting the API")
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_HOURS = 24 * 7
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_lock = threading.Lock()
_pending: dict[str, dict] = {}  # email -> {"code", "hash", "expires", "attempts"}


class Credentials(BaseModel):
    email: str
    password: str


class VerifyBody(BaseModel):
    email: str
    code: str


# ---------- hashing ----------
def hash_password(password: str, salt_hex: str | None = None) -> str:
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, iterations, salt_hex, digest_hex = stored.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(iterations)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


# ---------- storage ----------
def _load_users() -> dict:
    if not USERS_FILE.exists():
        return {}
    try:
        return json.loads(USERS_FILE.read_text())
    except json.JSONDecodeError:
        log.error("users.json is corrupted")
        return {}


def _save_users(users: dict) -> None:
    tmp = USERS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(users, indent=2))
    tmp.replace(USERS_FILE)  # atomic write


def _add_user(email: str, password_hash: str) -> None:
    with _lock:
        users = _load_users()
        users[email] = password_hash
        _save_users(users)


def migrate_legacy_users() -> None:
    """Hash accounts from the old plaintext password_logins.txt, then retire it."""
    if not LEGACY_FILE.exists():
        return
    migrated = 0
    with _lock:
        users = _load_users()
        for line in LEGACY_FILE.read_text().splitlines():
            m = re.match(r"username:(.+?)\s*\|\s*password:(.+)$", line.strip())
            if m:
                email, password = m.group(1).strip().lower(), m.group(2).strip()
                if email not in users:
                    users[email] = hash_password(password)
                    migrated += 1
        _save_users(users)
    LEGACY_FILE.rename(LEGACY_FILE.with_suffix(".txt.bak"))
    log.warning("Migrated %d legacy users. Delete password_logins.txt.bak (plaintext).", migrated)


# ---------- routes ----------
@router.post("/register")
def register(body: Credentials):
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Enter a valid email")
    if len(body.password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters")
    with _lock:
        if email in _load_users():
            raise HTTPException(status_code=409, detail="Email already registered")

    password_hash = hash_password(body.password)
    try:
        code = send_verification(email)
    except Exception as exc:
        log.exception("Could not send verification email")
        raise HTTPException(
            status_code=503,
            detail="Could not send a verification email. Check the mail server configuration and try again.",
        ) from exc

    with _lock:
        # A concurrent registration may have completed while SMTP was sending.
        if email in _load_users():
            raise HTTPException(status_code=409, detail="Email already registered")
        _pending[email] = {
            "code": code,
            "hash": password_hash,
            "expires": time.time() + CODE_TTL_SECONDS,
            "attempts": 0,
        }
    return {"status": "verification_sent", "message": f"Code sent to {email}"}


@router.post("/verify")
def verify(body: VerifyBody):
    email = body.email.strip().lower()
    with _lock:
        entry = _pending.get(email)
        if not entry or time.time() > entry["expires"]:
            _pending.pop(email, None)
            raise HTTPException(status_code=400, detail="Code expired. Register again")

        entry["attempts"] += 1
        if entry["attempts"] > MAX_CODE_ATTEMPTS:
            _pending.pop(email, None)
            raise HTTPException(status_code=429, detail="Too many attempts. Register again")

        if not hmac.compare_digest(body.code.strip(), entry["code"]):
            raise HTTPException(status_code=400, detail="Wrong code. Try again")

        users = _load_users()
        if email in users:
            _pending.pop(email, None)
            raise HTTPException(status_code=409, detail="Email already registered")
        users[email] = entry["hash"]
        _save_users(users)
        _pending.pop(email, None)
    return {"status": "registered", "message": "Account created"}


@router.post("/login")
def login(body: Credentials):
    email = body.email.strip().lower()
    stored = _load_users().get(email)
    # Same response for unknown email and wrong password (no account enumeration).
    if stored and verify_password(body.password, stored):
        token = jwt.encode(
            {"sub": email, "exp": datetime.utcnow() + timedelta(hours=JWT_EXPIRE_HOURS)},
            JWT_SECRET,
            algorithm=JWT_ALGORITHM,
        )
        return {"status": "ok", "message": "Login successful", "token": token}
    raise HTTPException(status_code=401, detail="Invalid email or password")

migrate_legacy_users()
