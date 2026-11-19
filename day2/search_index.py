"""Small local FTS5 index for fast track and artist search."""

import json
import logging
import math
import os
import sqlite3
import threading
import time
import unicodedata
from pathlib import Path

from rapidfuzz import fuzz, process

log = logging.getLogger("search")
DB_PATH = Path(os.environ.get("FINIX_SEARCH_DB", Path(__file__).with_name("search_index.sqlite3")))
_lock = threading.RLock()
_db: sqlite3.Connection | None = None
_db_pid: int | None = None
_records: list[tuple[str, str, str, int, str, str, str, str]] | None = None


def _connection() -> sqlite3.Connection:
    global _db, _db_pid, _records
    process_id = os.getpid()
    if _db is not None and _db_pid != process_id:
        _db.close()
        _db = None
        _records = None
    if _db is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(DB_PATH, check_same_thread=False)
        _db.row_factory = sqlite3.Row
        _db.execute("PRAGMA journal_mode=WAL")
        _db.execute("PRAGMA synchronous=NORMAL")
        _db.executescript(
            """
            CREATE TABLE IF NOT EXISTS tracks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                duration INTEGER NOT NULL DEFAULT 0,
                image TEXT NOT NULL DEFAULT '',
                artist_image TEXT NOT NULL DEFAULT '',
                preview TEXT NOT NULL DEFAULT '',
                metadata TEXT NOT NULL DEFAULT '{}'
            );
            CREATE INDEX IF NOT EXISTS tracks_artist_idx ON tracks(artist COLLATE NOCASE);
            CREATE TABLE IF NOT EXISTS discovery_cache (
                cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS youtube_matches (
                cache_key TEXT PRIMARY KEY,
                video_id TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                duration INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
                title, artist, content='tracks', content_rowid='rowid',
                tokenize='unicode61 remove_diacritics 2', prefix='2 3'
            );
            CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
                INSERT INTO tracks_fts(rowid, title, artist) VALUES (new.rowid, new.title, new.artist);
            END;
            CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
                INSERT INTO tracks_fts(tracks_fts, rowid, title, artist) VALUES ('delete', old.rowid, old.title, old.artist);
            END;
            CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE ON tracks BEGIN
                INSERT INTO tracks_fts(tracks_fts, rowid, title, artist) VALUES ('delete', old.rowid, old.title, old.artist);
                INSERT INTO tracks_fts(rowid, title, artist) VALUES (new.rowid, new.title, new.artist);
            END;
            """
        )
        columns = {row[1] for row in _db.execute("PRAGMA table_info(tracks)")}
        if "preview" not in columns:
            _db.execute("ALTER TABLE tracks ADD COLUMN preview TEXT NOT NULL DEFAULT ''")
        if "metadata" not in columns:
            _db.execute("ALTER TABLE tracks ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'")
        _db.commit()
        _records = [tuple(row) for row in _db.execute(
            "SELECT id,title,artist,duration,image,artist_image,preview,metadata FROM tracks"
        ).fetchall()]
        _db_pid = process_id
    return _db


def track_metadata(track: dict) -> dict:
    metadata = {}
    for name in ("bpm", "energy"):
        value = track.get(name)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and (0 < value <= 300 if name == "bpm" else 0 <= value <= 1):
            metadata[name] = value
    for name in ("mood", "release_date", "album_title"):
        if track.get(name): metadata[name] = str(track[name])[:200]
    for name in ("genres", "genre_ids"):
        if isinstance(track.get(name), list) and track[name]: metadata[name] = [str(value)[:100] for value in track[name][:20]]
    if (track.get("artist") or {}).get("id"):
        metadata["artist_id"] = str(track["artist"]["id"])
    return metadata


def row_track(row) -> dict:
    try:
        metadata = json.loads(row["metadata"] or "{}")
    except (ValueError, TypeError):
        metadata = {}
    if not isinstance(metadata, dict): metadata = {}
    return {
        **metadata, "id": row["id"], "title": row["title"], "duration": row["duration"],
        "image": row["image"], "preview": row["preview"],
        "artist": {"id": metadata.get("artist_id", ""), "name": row["artist"], "image": row["artist_image"]},
    }


def upsert_tracks(tracks: list[dict]) -> int:
    """Add/update catalog records; repeated chart refreshes are idempotent."""
    rows = []
    for track in tracks:
        if not isinstance(track, dict): continue
        artist = track.get("artist") if isinstance(track.get("artist"), dict) else {}
        if not isinstance(track.get("title"), str) or not isinstance(artist.get("name"), str): continue
        title = track["title"].strip()
        name = artist["name"].strip()
        raw_id = track.get("id")
        track_id = str(raw_id).strip() if isinstance(raw_id, (str, int)) and not isinstance(raw_id, bool) else ""
        try:
            duration = float(track.get("duration") or 0)
            duration = int(duration) if math.isfinite(duration) and 0 <= duration <= 86400 else 0
        except (TypeError, ValueError):
            duration = 0
        if not track_id or not title or not name:
            continue
        rows.append((track_id, title, name, duration,
                     str(track.get("image") or ""), str(artist.get("image") or ""),
                     str(track.get("preview") or ""), json.dumps(track_metadata(track))))
    if not rows:
        return 0
    global _records
    with _lock:
        db = _connection()
        db.executemany(
            """INSERT INTO tracks(id,title,artist,duration,image,artist_image,preview,metadata) VALUES(?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET title=excluded.title, artist=excluded.artist,
               duration=excluded.duration, image=excluded.image, artist_image=excluded.artist_image,
               preview=excluded.preview, metadata=json_patch(tracks.metadata,excluded.metadata)""",
            rows,
        )
        db.commit()
        _records = [tuple(row) for row in db.execute("SELECT id,title,artist,duration,image,artist_image,preview,metadata FROM tracks").fetchall()]
    return len(rows)


def _fts_query(term: str) -> str:
    # Quote each token, add prefix matching, and keep FTS operators user-controlled out.
    tokens = [token.replace('"', '""') for token in term.split() if token]
    return " AND ".join(f'"{token}"*' for token in tokens)


def discovery_cache_get(key):
    with _lock:
        row = _connection().execute("SELECT payload,updated_at FROM discovery_cache WHERE cache_key=?", (key,)).fetchone()
    if not row: return None
    try: payload = json.loads(row["payload"])
    except (ValueError, TypeError): return None
    return {"data": payload, "updated_at": row["updated_at"]} if isinstance(payload, dict) else None


def discovery_cache_set(key, payload):
    with _lock:
        db = _connection()
        db.execute("INSERT INTO discovery_cache VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at", (key, json.dumps(payload), int(time.time())))
        db.execute("DELETE FROM discovery_cache WHERE cache_key IN (SELECT cache_key FROM discovery_cache ORDER BY updated_at DESC LIMIT -1 OFFSET 500)")
        db.commit()


def _search_text(value: str) -> str:
    return " ".join("".join(
        char for char in unicodedata.normalize("NFKD", str(value).casefold())
        if not unicodedata.combining(char)
    ).split())


def search_catalog(term: str, limit: int = 14) -> dict:
    query = " ".join(term.split())
    if len(query) < 2:
        return {"tracks": [], "artists": []}

    with _lock:
        db = _connection()
        fts_query = _fts_query(query)
        rows = []
        if fts_query:
            try:
                rows = db.execute(
                    """SELECT t.*, bm25(tracks_fts, 4.0, 2.0) AS relevance
                       FROM tracks_fts JOIN tracks t ON t.rowid=tracks_fts.rowid
                       WHERE tracks_fts MATCH ? ORDER BY relevance LIMIT ?""",
                    (fts_query, limit * 4),
                ).fetchall()
            except sqlite3.OperationalError as exc:
                log.debug("FTS query rejected: %s", exc)

        # Fuzzy fallback handles misspellings such as "dr dre" vs "Dr. Dre".
        if len(rows) < limit:
            found_ids = {row["id"] for row in rows}
            candidate_records = [record for record in (_records or []) if record[0] not in found_ids]
            candidate_lookup = {
                f"{str(record[1] or '')} {str(record[2] or '')}".strip(): record
                for record in candidate_records
            }
            for label, score, _ in process.extract(
                query, list(candidate_lookup), scorer=fuzz.WRatio, processor=_search_text,
                limit=max(limit * 3, 30), score_cutoff=48,
            ):
                candidate = candidate_lookup[label]
                rows.append({
                    "id": candidate[0], "title": candidate[1], "artist": candidate[2],
                    "duration": candidate[3], "image": candidate[4],
                    "artist_image": candidate[5], "preview": candidate[6], "metadata": candidate[7], "relevance": -score / 1000,
                })

    # Higher title match weight, then artist match; keep stable results on ties.
    ranked = []
    for row in rows:
        title_score = fuzz.WRatio(query, row["title"], processor=_search_text)
        artist_score = fuzz.WRatio(query, row["artist"], processor=_search_text)
        combined = max(title_score, artist_score * 0.88, fuzz.WRatio(query, row["title"] + " " + row["artist"], processor=_search_text) * 0.82)
        ranked.append((combined, float(row["relevance"]), row))
    ranked.sort(key=lambda item: (-item[0], item[1], item[2]["title"].casefold()))

    tracks = []
    seen = set()
    artists = []
    artist_seen = set()
    for score, _, row in ranked:
        if score < 43:
            continue
        key = row["id"]
        if key not in seen:
            tracks.append(row_track(row))
            seen.add(key)
        artist_key = row["artist"].casefold()
        if artist_key not in artist_seen:
            artists.append({"id": artist_key, "name": row["artist"], "image": row["artist_image"]})
            artist_seen.add(artist_key)
        if len(tracks) >= limit and len(artists) >= 6:
            break
    return {"tracks": tracks[:limit], "artists": artists[:6]}


def catalog_size() -> int:
    with _lock:
        return int(_connection().execute("SELECT count(*) FROM tracks").fetchone()[0])


def catalog_track_by_id(track_id: str) -> dict | None:
    """Return one indexed track for playback-source fallback lookup."""
    with _lock:
        row = _connection().execute(
            """SELECT id,title,artist,duration,image,artist_image,preview,metadata
               FROM tracks WHERE id = ?""",
            (track_id.strip(),),
        ).fetchone()
    if not row:
        return None
    return row_track(row)


def youtube_match(cache_key: str) -> dict | None:
    """Return a cached official YouTube embed match, including negative matches."""
    key = cache_key.strip()
    if not key:
        return None
    with _lock:
        row = _connection().execute(
            """SELECT video_id,title,duration,updated_at
               FROM youtube_matches WHERE cache_key = ?""",
            (key,),
        ).fetchone()
    if not row:
        return None
    return {
        "video_id": row["video_id"],
        "title": row["title"],
        "duration": row["duration"],
        "updated_at": row["updated_at"],
    }


def cache_youtube_match(
    cache_key: str,
    video_id: str = "",
    title: str = "",
    duration: int = 0,
) -> None:
    """Persist a YouTube video match so Data API search quota is not repeatedly spent."""
    key = cache_key.strip()
    if not key:
        return
    with _lock:
        db = _connection()
        db.execute(
            """INSERT INTO youtube_matches(cache_key,video_id,title,duration,updated_at)
               VALUES(?,?,?,?,?)
               ON CONFLICT(cache_key) DO UPDATE SET
                   video_id=excluded.video_id,
                   title=excluded.title,
                   duration=excluded.duration,
                   updated_at=excluded.updated_at""",
            (key, video_id.strip(), title.strip(), max(0, int(duration)), int(time.time())),
        )
        db.commit()


def catalog_tracks(limit: int = 100) -> list[dict]:
    """Return saved chart tracks in the same shape used by the Discover page."""
    with _lock:
        rows = _connection().execute(
            """SELECT id,title,artist,duration,image,artist_image,preview,metadata
               FROM tracks ORDER BY rowid DESC LIMIT ?""",
            (max(0, min(int(limit), 500)),),
        ).fetchall()
    return [row_track(row) for row in rows]


def artist_catalog_tracks(name: str, limit: int = 20) -> list[dict]:
    """Return already-indexed chart tracks for an artist as an offline fallback."""
    with _lock:
        rows = _connection().execute(
            """SELECT id,title,artist,duration,image,artist_image,preview,metadata
               FROM tracks WHERE artist = ? COLLATE NOCASE
               ORDER BY rowid DESC LIMIT ?""",
            (name.strip(), limit),
        ).fetchall()
    return [row_track(row) for row in rows]
