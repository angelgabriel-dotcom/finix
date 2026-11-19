"""Per-account listening signals and recommendation exposure, stored in SQLite."""
from __future__ import annotations
import os
from pathlib import Path
import sqlite3
import threading
import time
from project_env import load_project_env

load_project_env()
DB_PATH = Path(os.environ.get("FINIX_LISTENING_DB", Path(__file__).with_name("listening.sqlite3"))).expanduser()
_lock = threading.RLock()
_db = None
_db_pid = None

def connection():
    global _db, _db_pid
    if _db is not None and _db_pid != os.getpid():
        _db.close()
        _db = None
    if _db is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=5)
        _db.row_factory = sqlite3.Row
        _db.execute("PRAGMA journal_mode=WAL")
        _db.executescript("""
            CREATE TABLE IF NOT EXISTS listening_events (
                account TEXT NOT NULL, track_id TEXT NOT NULL, session_id TEXT NOT NULL,
                event TEXT NOT NULL, listened REAL NOT NULL, duration REAL NOT NULL,
                source_type TEXT NOT NULL, created_at INTEGER NOT NULL,
                PRIMARY KEY(account, session_id, event)
            );
            CREATE INDEX IF NOT EXISTS listening_account_time ON listening_events(account, created_at);
            CREATE TABLE IF NOT EXISTS recommendation_exposure (
                account TEXT NOT NULL, track_id TEXT NOT NULL, served_at INTEGER NOT NULL,
                PRIMARY KEY(account, track_id)
            );
        """)
        _db.commit()
        _db_pid = os.getpid()
    return _db

def record_event(account, track_id, session_id, event, listened_seconds, duration, source_type, *, now=None):
    timestamp = int(time.time() if now is None else now)
    heard = max(0.0, min(float(listened_seconds), float(duration) + 5, 86400))
    with _lock:
        db = connection()
        existing = db.execute("SELECT track_id FROM listening_events WHERE account=? AND session_id=? LIMIT 1", (account, session_id)).fetchone()
        if existing and existing["track_id"] != track_id:
            raise ValueError("A listening session belongs to one track")
        cursor = db.execute("INSERT OR IGNORE INTO listening_events VALUES(?,?,?,?,?,?,?,?)", (account, track_id, session_id, event, heard, duration, source_type, timestamp))
        db.execute("DELETE FROM listening_events WHERE created_at < ?", (timestamp - 180 * 86400,))
        db.execute("DELETE FROM recommendation_exposure WHERE served_at < ?", (timestamp - 90 * 86400,))
        db.commit()
        return cursor.rowcount > 0

def profile(account, *, now=None):
    timestamp = int(time.time() if now is None else now)
    with _lock:
        rows = connection().execute("""
            SELECT track_id, max(created_at) AS last_played,
              count(DISTINCT CASE WHEN event IN ('listen','complete')
                AND listened >= min(30, duration * .7) AND duration > 0
                AND source_type != 'preview' THEN session_id END) AS plays,
              sum(CASE WHEN event='like' THEN 1 ELSE 0 END) AS likes,
              sum(CASE WHEN event='skip' AND listened < min(30, duration * .7) THEN 1 ELSE 0 END) AS skips
            FROM listening_events WHERE account=? AND created_at >= ? GROUP BY track_id
        """, (account, timestamp - 180 * 86400)).fetchall()
        exposure = connection().execute("SELECT track_id,served_at FROM recommendation_exposure WHERE account=?", (account,)).fetchall()
    return {"tracks": {row["track_id"]: dict(row) for row in rows}, "exposure": {row["track_id"]: row["served_at"] for row in exposure}}

def record_exposure(account, track_ids, *, now=None):
    timestamp = int(time.time() if now is None else now)
    with _lock:
        db = connection()
        db.executemany("INSERT INTO recommendation_exposure VALUES(?,?,?) ON CONFLICT(account,track_id) DO UPDATE SET served_at=excluded.served_at", [(account, str(track_id), timestamp) for track_id in track_ids])
        db.commit()
