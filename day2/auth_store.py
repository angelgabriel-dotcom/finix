"""SQLite-backed account and email-verification storage."""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from project_env import load_project_env

load_project_env()

log = logging.getLogger("auth.store")
DB_PATH = Path(os.environ.get("FINIX_AUTH_DB", Path(__file__).with_name("auth.sqlite3"))).expanduser()

_lock = threading.RLock()
_db: sqlite3.Connection | None = None
_db_pid: int | None = None


@dataclass(frozen=True)
class PendingReservation:
    status: str
    retry_after: int = 0


@dataclass(frozen=True)
class VerificationResult:
    status: str
    attempts_left: int = 0


def _connection() -> sqlite3.Connection:
    global _db, _db_pid
    process_id = os.getpid()
    if _db is not None and _db_pid != process_id:
        _db.close()
        _db = None
    if _db is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=5)
        _db.row_factory = sqlite3.Row
        _db.execute("PRAGMA journal_mode=WAL")
        _db.execute("PRAGMA synchronous=NORMAL")
        _db.execute("PRAGMA busy_timeout=5000")
        _db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                email TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS pending_verifications (
                email TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                code_hash TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS pending_expiry_idx
                ON pending_verifications(expires_at);
            """
        )
        _db.commit()
        _db_pid = process_id
    return _db


def get_password_hash(email: str) -> str | None:
    with _lock:
        row = _connection().execute(
            "SELECT password_hash FROM users WHERE email = ?", (email,)
        ).fetchone()
    return str(row["password_hash"]) if row else None


def user_exists(email: str) -> bool:
    return get_password_hash(email) is not None


def reserve_pending(
    email: str,
    password_hash: str,
    code_hash: str,
    expires_at: int,
    *,
    resend_wait_seconds: int = 60,
    now: int | None = None,
) -> PendingReservation:
    current = int(time.time() if now is None else now)
    with _lock:
        db = _connection()
        db.execute("BEGIN IMMEDIATE")
        try:
            if db.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                db.rollback()
                return PendingReservation("user_exists")

            pending = db.execute(
                "SELECT created_at, expires_at FROM pending_verifications WHERE email = ?",
                (email,),
            ).fetchone()
            if pending and int(pending["expires_at"]) > current:
                elapsed = current - int(pending["created_at"])
                if elapsed < resend_wait_seconds:
                    db.rollback()
                    return PendingReservation("too_soon", resend_wait_seconds - elapsed)

            db.execute(
                """INSERT INTO pending_verifications(
                       email, password_hash, code_hash, expires_at, attempts, created_at
                   ) VALUES(?,?,?,?,0,?)
                   ON CONFLICT(email) DO UPDATE SET
                       password_hash=excluded.password_hash,
                       code_hash=excluded.code_hash,
                       expires_at=excluded.expires_at,
                       attempts=0,
                       created_at=excluded.created_at""",
                (email, password_hash, code_hash, int(expires_at), current),
            )
            db.commit()
            return PendingReservation("reserved")
        except Exception:
            db.rollback()
            raise


def remove_pending(email: str, code_hash: str) -> None:
    with _lock:
        db = _connection()
        db.execute(
            "DELETE FROM pending_verifications WHERE email = ? AND code_hash = ?",
            (email, code_hash),
        )
        db.commit()


def verify_pending(
    email: str,
    supplied_code_hash: str,
    *,
    max_attempts: int,
    now: int | None = None,
) -> VerificationResult:
    current = int(time.time() if now is None else now)
    with _lock:
        db = _connection()
        db.execute("BEGIN IMMEDIATE")
        try:
            row = db.execute(
                """SELECT password_hash, code_hash, expires_at, attempts
                   FROM pending_verifications WHERE email = ?""",
                (email,),
            ).fetchone()
            if not row or int(row["expires_at"]) <= current:
                db.execute("DELETE FROM pending_verifications WHERE email = ?", (email,))
                db.commit()
                return VerificationResult("expired")

            if not hmac.compare_digest(str(row["code_hash"]), supplied_code_hash):
                attempts = int(row["attempts"]) + 1
                if attempts >= max_attempts:
                    db.execute("DELETE FROM pending_verifications WHERE email = ?", (email,))
                    db.commit()
                    return VerificationResult("too_many")
                db.execute(
                    "UPDATE pending_verifications SET attempts = ? WHERE email = ?",
                    (attempts, email),
                )
                db.commit()
                return VerificationResult("wrong", max_attempts - attempts)

            try:
                db.execute(
                    "INSERT INTO users(email, password_hash, created_at) VALUES(?,?,?)",
                    (email, str(row["password_hash"]), current),
                )
            except sqlite3.IntegrityError:
                db.execute("DELETE FROM pending_verifications WHERE email = ?", (email,))
                db.commit()
                return VerificationResult("user_exists")

            db.execute("DELETE FROM pending_verifications WHERE email = ?", (email,))
            db.commit()
            return VerificationResult("registered")
        except Exception:
            db.rollback()
            raise


def migrate_users_json(path: Path) -> int:
    if not path.is_file():
        return 0
    try:
        users = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        log.exception("Could not read legacy users file %s", path)
        return 0
    if not isinstance(users, dict):
        return 0

    rows = [
        (str(email).strip().lower(), password_hash, int(time.time()))
        for email, password_hash in users.items()
        if isinstance(password_hash, str) and password_hash.startswith("pbkdf2_sha256$")
    ]
    if not rows:
        return 0
    with _lock:
        db = _connection()
        before = db.total_changes
        db.executemany(
            "INSERT OR IGNORE INTO users(email, password_hash, created_at) VALUES(?,?,?)",
            rows,
        )
        db.commit()
        migrated = db.total_changes - before
    if migrated:
        log.info("Migrated %d account(s) from %s", migrated, path.name)
    return migrated


def migrate_plaintext_users(path: Path, hasher: Callable[[str], str]) -> int:
    if not path.is_file():
        return 0
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        value = line.strip()
        username_first = re.fullmatch(
            r"username:(.+?)\s*\|\s*password:(.+)", value
        )
        password_first = re.fullmatch(
            r"password:(.+?)\s*\|\s*username:(.+)", value
        )
        if username_first:
            email = username_first.group(1).strip().lower()
            password = username_first.group(2).strip()
        elif password_first:
            password = password_first.group(1).strip()
            email = password_first.group(2).strip().lower()
        else:
            continue
        if email and password:
            rows.append((email, hasher(password), int(time.time())))
    if not rows:
        return 0
    with _lock:
        db = _connection()
        before = db.total_changes
        db.executemany(
            "INSERT OR IGNORE INTO users(email, password_hash, created_at) VALUES(?,?,?)",
            rows,
        )
        db.commit()
        migrated = db.total_changes - before
    if migrated:
        log.warning(
            "Migrated %d plaintext account(s). Remove %s after confirming the migration.",
            migrated,
            path,
        )
    return migrated
