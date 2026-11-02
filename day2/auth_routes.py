import hashlib
import hmac
import logging
import re
import secrets
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from auth_store import (
    get_password_hash,
    migrate_plaintext_users,
    migrate_users_json,
    remove_pending,
    reserve_pending,
    user_exists,
    verify_pending,
)
from rate_limit import limiter
from security import JWT_SECRET, create_access_token
from send_verifications import generate_verification_code, send_verification

log = logging.getLogger("auth")
router = APIRouter(tags=["auth"])

BASE_DIR = Path(__file__).resolve().parent
USERS_FILE = BASE_DIR / "users.json"
LEGACY_FILE = BASE_DIR / "password_logins.txt"

PBKDF2_ITERATIONS = 200_000
MIN_PASSWORD_LENGTH = 6
MAX_PASSWORD_LENGTH = 1024
CODE_TTL_SECONDS = 600
MAX_CODE_ATTEMPTS = 5
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{1,63}$")
CODE_RE = re.compile(r"^\d{6}$")


class Credentials(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)


class VerifyBody(BaseModel):
    email: str = Field(max_length=320)
    code: str = Field(max_length=20)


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


DUMMY_PASSWORD_HASH = hash_password("finix-invalid-password-placeholder")


def verification_digest(email: str, code: str) -> str:
    return hmac.new(
        JWT_SECRET.encode("utf-8"),
        f"{email}\0{code}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def client_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def enforce_limit(key: str, limit: int, window_seconds: int) -> None:
    retry_after = limiter.consume(key, limit, window_seconds)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )


@router.post("/register")
def register(body: Credentials, request: Request):
    email = body.email.strip().lower()
    address = client_address(request)
    enforce_limit(f"register:ip:{address}", 5, 15 * 60)
    enforce_limit(f"register:email:{email}", 3, 15 * 60)

    if not EMAIL_RE.fullmatch(email):
        raise HTTPException(status_code=400, detail="Enter a valid email")
    if len(body.password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters",
        )
    if len(body.password) > MAX_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail="Password is too long")
    if user_exists(email):
        raise HTTPException(status_code=409, detail="Email already registered")

    code = generate_verification_code()
    code_hash = verification_digest(email, code)
    reservation = reserve_pending(
        email,
        hash_password(body.password),
        code_hash,
        int(time.time()) + CODE_TTL_SECONDS,
    )
    if reservation.status == "user_exists":
        raise HTTPException(status_code=409, detail="Email already registered")
    if reservation.status == "too_soon":
        raise HTTPException(
            status_code=429,
            detail="A verification code was already sent. Please wait before requesting another.",
            headers={"Retry-After": str(max(1, reservation.retry_after))},
        )

    try:
        send_verification(email, code)
    except Exception as exc:
        remove_pending(email, code_hash)
        log.exception("Could not send verification email")
        raise HTTPException(
            status_code=503,
            detail="Could not send a verification email. Check the mail configuration and try again.",
        ) from exc

    return {"status": "verification_sent", "message": f"Code sent to {email}"}


@router.post("/verify")
def verify(body: VerifyBody, request: Request):
    email = body.email.strip().lower()
    code = body.code.strip()
    address = client_address(request)
    enforce_limit(f"verify:ip:{address}", 20, 15 * 60)
    enforce_limit(f"verify:email:{email}", 8, 15 * 60)

    if not EMAIL_RE.fullmatch(email) or not CODE_RE.fullmatch(code):
        raise HTTPException(status_code=400, detail="Enter the six-digit verification code")

    result = verify_pending(
        email,
        verification_digest(email, code),
        max_attempts=MAX_CODE_ATTEMPTS,
    )
    if result.status == "expired":
        raise HTTPException(status_code=400, detail="Code expired. Register again")
    if result.status == "too_many":
        raise HTTPException(status_code=429, detail="Too many attempts. Register again")
    if result.status == "wrong":
        raise HTTPException(
            status_code=400,
            detail=f"Wrong code. {result.attempts_left} attempt(s) remaining",
        )
    if result.status == "user_exists":
        raise HTTPException(status_code=409, detail="Email already registered")
    return {"status": "registered", "message": "Account created"}


@router.post("/login")
def login(body: Credentials, request: Request):
    email = body.email.strip().lower()
    address = client_address(request)
    enforce_limit(f"login:ip:{address}", 20, 10 * 60)
    enforce_limit(f"login:email:{email}", 10, 10 * 60)

    if len(body.password) > MAX_PASSWORD_LENGTH or len(email) > 320:
        raise HTTPException(status_code=401, detail="Invalid email or password")
    stored = get_password_hash(email)
    password_valid = verify_password(body.password, stored or DUMMY_PASSWORD_HASH)
    # Same response for unknown email and wrong password (no account enumeration).
    if stored and password_valid:
        return {
            "status": "ok",
            "message": "Login successful",
            "token": create_access_token(email),
        }
    raise HTTPException(status_code=401, detail="Invalid email or password")


migrate_users_json(USERS_FILE)
migrate_plaintext_users(LEGACY_FILE, hash_password)
