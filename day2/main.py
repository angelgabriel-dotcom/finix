import asyncio
import html
import json
import logging
import os
import random
import re
import shutil
import threading
import time
from difflib import SequenceMatcher
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote, urlparse

import httpx
import jwt
import syncedlyrics
import yt_dlp
from bs4 import BeautifulSoup
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from listening_store import record_event, record_feedback, feedback_records, FeedbackConflict
from recommendations import provider_track, recommendations_for, hosted_features
from recommendation_feedback import available_scopes, features_for
from discovery import charts_for, browse_for, album_for, collection_for

from project_env import load_project_env

load_project_env()

from auth_routes import router as auth_router
from rate_limit import limiter
from search_index import (
    artist_catalog_tracks,
    cache_youtube_match,
    catalog_track_by_id,
    catalog_tracks,
    search_catalog,
    upsert_tracks,
    youtube_match,
)
from security import create_stream_ticket, decode_access_token, decode_stream_ticket

log = logging.getLogger("finix.api")

_configured_cors_origins = [
    origin.strip().rstrip("/")
    for origin in os.environ.get("FINIX_CORS_ORIGINS", "").split(",")
    if origin.strip()
]

app = FastAPI()
app.include_router(auth_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", *_configured_cors_origins],
    # Vite may fall back to another 517x port, and browsers treat 127.0.0.1
    # and localhost as distinct origins even when they reach the same machine.
    allow_origin_regex=r"^http://(localhost|127\.0\.0\.1):517[0-9]$",
    allow_methods=["*"],
    allow_headers=["*"],

)

# YouTube audio URLs are signed and expire, so keep them only briefly.
_stream_url_cache: dict[str, tuple[float, str, str]] = {}
_stream_url_cache_lock = threading.Lock()
_STREAM_URL_TTL = 240
BUILTIN_HLS_ROOT = Path(__file__).with_name("media") / "hls"
HLS_ROOT = Path(os.environ.get("FINIX_HLS_DIR", BUILTIN_HLS_ROOT)).expanduser()

def hls_track_root(track_id: str) -> Path:
    if track_id == "hls-demo-001" and not (HLS_ROOT / track_id / "current.json").is_file():
        return BUILTIN_HLS_ROOT
    return HLS_ROOT

HLS_PUBLIC_BASE_URL = os.environ.get("FINIX_HLS_PUBLIC_BASE_URL", "").rstrip("/")
YOUTUBE_DATA_API_KEY = (
    os.environ.get("YOUTUBE_DATA_API_KEY") or os.environ.get("YOUTUBE_API_KEY") or ""
).strip()
_YOUTUBE_MATCH_TTL = 30 * 24 * 60 * 60
_YOUTUBE_NEGATIVE_MATCH_TTL = 6 * 60 * 60
YOUTUBE_FALLBACK_ENABLED = os.environ.get("FINIX_ENABLE_YOUTUBE_FALLBACK", "").strip().lower() in {
    "1", "true", "yes", "on",
}


def get_current_user(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Not authenticated")
    token = authorization.removeprefix("Bearer ").strip()
    if not token or len(token) > 4096:
        raise HTTPException(status_code=401, detail="Invalid token")
    try:
        return decode_access_token(token)
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=401, detail="Token expired") from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="Invalid token") from exc


def _client_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _enforce_rate_limit(
    request: Request,
    bucket: str,
    limit: int,
    window_seconds: int,
    identity: str | None = None,
) -> None:
    key = f"{bucket}:{identity or _client_address(request)}"
    retry_after = limiter.consume(key, limit, window_seconds)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )


def _youtube_runtime_options() -> dict:
    deno = os.environ.get("DENO_BINARY") or shutil.which("deno")
    return {"js_runtimes": {"deno": {"path": deno}}} if deno else {}


def _youtube_network_options() -> dict:
    return {
        "socket_timeout": 10,
        "retries": 1,
        "extractor_retries": 1,
        "fragment_retries": 1,
    }


def _youtube_audio_url(video_id: str):
    now = time.monotonic()
    with _stream_url_cache_lock:
        cached = _stream_url_cache.get(video_id)
        if cached and cached[0] > now:
            return cached[1], cached[2]

    ydl_opts = {
        "format": "bestaudio/best",
        "quiet": True,
        "no_warnings": True,
        **_youtube_network_options(),
        **_youtube_runtime_options(),
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    result = (info["url"], info.get("ext", "webm"))
    with _stream_url_cache_lock:
        _stream_url_cache[video_id] = (now + _STREAM_URL_TTL, *result)
        # Bound memory if the service has been running for a long time.
        if len(_stream_url_cache) > 500:
            expired = [key for key, value in _stream_url_cache.items() if value[0] <= now]
            for key in expired:
                _stream_url_cache.pop(key, None)
            while len(_stream_url_cache) > 500:
                _stream_url_cache.pop(next(iter(_stream_url_cache)))
    return result


def _discard_stream_url(video_id: str) -> None:
    with _stream_url_cache_lock:
        _stream_url_cache.pop(video_id, None)


def _audio_media_type(extension: str) -> str:
    return {
        "webm": "audio/webm",
        "m4a": "audio/mp4",
        "mp4": "audio/mp4",
        "mp3": "audio/mpeg",
        "opus": "audio/ogg",
        "ogg": "audio/ogg",
        "aac": "audio/aac",
        "wav": "audio/wav",
    }.get(extension, "application/octet-stream")


def _preview_source(track: dict | None) -> dict | None:
    if not track:
        return None
    preview_url = str(track.get("preview") or "").strip()
    parsed = urlparse(preview_url)
    hostname = (parsed.hostname or "").casefold()
    if parsed.scheme != "https" or not (hostname == "dzcdn.net" or hostname.endswith(".dzcdn.net") or hostname == "audio-ssl.itunes.apple.com"):
        return None
    return {
        "id": str(track.get("id") or ""),
        "title": str(track.get("title") or ""),
        "duration": min(30, int(track.get("duration") or 30)),
        "type": "preview",
        "url": preview_url,
    }


def _youtube_duration_seconds(value: str) -> int:
    """Convert the subset of ISO-8601 durations returned by YouTube to seconds."""
    match = re.fullmatch(
        r"P(?:(?P<days>\d+)D)?T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+)S)?",
        str(value or ""),
    )
    if not match:
        return 0
    parts = {name: int(number or 0) for name, number in match.groupdict().items()}
    return parts["days"] * 86_400 + parts["hours"] * 3_600 + parts["minutes"] * 60 + parts["seconds"]


def _youtube_embed_payload(
    video_id: str,
    title: str,
    duration: int,
    track_id: str,
) -> dict | None:
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        return None
    return {
        "id": track_id or video_id,
        "video_id": video_id,
        "title": title,
        "duration": max(0, int(duration or 0)),
        "type": "youtube",
        "provider": "youtube",
        "url": f"https://www.youtube.com/embed/{video_id}",
    }


def _select_youtube_match(items: list[dict], term: str, duration: float) -> dict | None:
    ignored = {
        "official", "video", "audio", "music", "lyrics", "lyric", "visualizer",
        "hd", "4k", "hq", "vevo", "topic",
    }
    target_words = set(re.findall(r"[a-z0-9]+", term.casefold())) - ignored
    candidates = []
    for item in items:
        if not isinstance(item, dict):
            continue
        video_id = str(item.get("id") or "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            continue
        status = item.get("status") if isinstance(item.get("status"), dict) else {}
        if status.get("embeddable") is False or status.get("privacyStatus") not in {None, "public"}:
            continue
        snippet = item.get("snippet") if isinstance(item.get("snippet"), dict) else {}
        title = html.unescape(str(snippet.get("title") or "")).strip()
        channel = html.unescape(str(snippet.get("channelTitle") or "")).strip()
        result_duration = _youtube_duration_seconds(
            (item.get("contentDetails") or {}).get("duration", "")
            if isinstance(item.get("contentDetails"), dict) else ""
        )
        if duration > 0 and result_duration > 0 and not duration * 0.75 <= result_duration <= duration * 1.25:
            continue

        candidate_words = set(re.findall(r"[a-z0-9]+", f"{title} {channel}".casefold())) - ignored
        coverage = len(target_words & candidate_words) / max(len(target_words), 1)
        sequence = SequenceMatcher(None, term.casefold(), title.casefold()).ratio()
        if target_words and coverage < 0.45 and sequence < 0.5:
            continue
        duration_score = 0.0
        if duration > 0 and result_duration > 0:
            duration_score = max(0.0, 1 - abs(result_duration - duration) / duration)
        official_bonus = 0.2 if any(
            marker in f"{title} {channel}".casefold()
            for marker in ("official", "vevo", " - topic")
        ) else 0.0
        candidates.append((coverage * 5 + sequence * 2 + duration_score * 2 + official_bonus, {
            "id": video_id,
            "title": title,
            "duration": result_duration,
        }))
    return max(candidates, key=lambda candidate: candidate[0], default=(0, None))[1]


async def _youtube_embed_source(term: str, track_id: str, duration: float) -> dict | None:
    normalized_term = " ".join(term.casefold().split())
    cache_key = f"track:{track_id}" if track_id else f"query:{normalized_term[:220]}"
    cached = youtube_match(cache_key)
    stale_source = None
    if cached:
        age = max(0, int(time.time()) - int(cached.get("updated_at") or 0))
        video_id = str(cached.get("video_id") or "")
        if video_id:
            stale_source = _youtube_embed_payload(
                video_id,
                str(cached.get("title") or ""),
                int(cached.get("duration") or 0),
                track_id,
            )
            if stale_source and age <= _YOUTUBE_MATCH_TTL:
                return stale_source
        elif age <= _YOUTUBE_NEGATIVE_MATCH_TTL:
            return None

    if not YOUTUBE_DATA_API_KEY:
        return stale_source

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=3.0)) as client:
            response = await client.get(
                "https://www.googleapis.com/youtube/v3/search",
                params={
                    "part": "snippet",
                    "q": f"{term} official audio",
                    "type": "video",
                    "videoCategoryId": "10",
                    "videoEmbeddable": "true",
                    "videoSyndicated": "true",
                    "maxResults": 5,
                    "key": YOUTUBE_DATA_API_KEY,
                },
            )
            response.raise_for_status()
            search_payload = response.json()
            search_items = search_payload.get("items", []) if isinstance(search_payload, dict) else []
            video_ids = [
                str((item.get("id") or {}).get("videoId") or "")
                for item in search_items if isinstance(item, dict) and isinstance(item.get("id"), dict)
            ]
            video_ids = [video_id for video_id in video_ids if re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id)]
            if not video_ids:
                cache_youtube_match(cache_key)
                return None

            response = await client.get(
                "https://www.googleapis.com/youtube/v3/videos",
                params={
                    "part": "contentDetails,snippet,status",
                    "id": ",".join(video_ids),
                    "key": YOUTUBE_DATA_API_KEY,
                },
            )
            response.raise_for_status()
            details_payload = response.json()
            details = details_payload.get("items", []) if isinstance(details_payload, dict) else []
    except (httpx.HTTPError, ValueError, TypeError) as exc:
        log.warning("Official YouTube embed lookup failed: %s", type(exc).__name__)
        return stale_source

    match = _select_youtube_match(details, term, duration)
    if not match:
        cache_youtube_match(cache_key)
        return None
    cache_youtube_match(cache_key, match["id"], match["title"], match["duration"])
    return _youtube_embed_payload(match["id"], match["title"], match["duration"], track_id)


async def _deezer_preview_source(term: str, track_id: str, duration: float) -> dict | None:
    if track_id:
        local_source = _preview_source(catalog_track_by_id(track_id))
        if local_source:
            return local_source

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(5.0, connect=2.0)) as client:
            candidates = []
            if track_id.isdigit():
                response = await client.get(f"https://api.deezer.com/track/{track_id}")
                response.raise_for_status()
                payload = response.json()
                if isinstance(payload, dict) and payload.get("id") and not payload.get("error"):
                    candidates.append(payload)

            if not candidates or not candidates[0].get("preview"):
                response = await client.get(
                    "https://api.deezer.com/search",
                    params={"q": term, "limit": 5},
                )
                response.raise_for_status()
                payload = response.json()
                candidates = payload.get("data", []) if isinstance(payload, dict) else []
    except (httpx.HTTPError, ValueError, TypeError):
        return None

    candidates = [candidate for candidate in candidates if isinstance(candidate, dict) and candidate.get("preview")]
    if duration > 0:
        compatible = [
            candidate for candidate in candidates
            if candidate.get("duration") and duration * 0.75 <= float(candidate["duration"]) <= duration * 1.25
        ]
        if compatible:
            candidates = compatible
    if not candidates:
        return None

    track = _deezer_track(candidates[0])
    upsert_tracks([track])
    return _preview_source(track)


@app.get("/search", deprecated=True)
def search(song: str = Query(default="", max_length=200)):
    del song
    raise HTTPException(
        status_code=410,
        detail="Server-side downloads were retired. Use /resolve-track for playback.",
    )


@app.get("/stream")
async def stream(
    request: Request,
    video_id: str = Query(min_length=1, max_length=20),
    ticket: str = Query(min_length=1, max_length=4096),
):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,20}", video_id):
        raise HTTPException(status_code=400, detail="Invalid video id")
    try:
        subject = decode_stream_ticket(ticket, video_id)
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=401, detail="Stream ticket expired") from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="Invalid stream ticket") from exc
    _enforce_rate_limit(request, "stream", 180, 60, subject)

    try:
        audio_url, ext = await asyncio.wait_for(
            run_in_threadpool(_youtube_audio_url, video_id), timeout=20.0
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Could not resolve audio source") from exc

    range_header = request.headers.get("range")
    if range_header and (
        len(range_header) > 100
        or not re.fullmatch(r"bytes=\d*-\d*", range_header)
        or range_header == "bytes=-"
    ):
        raise HTTPException(status_code=416, detail="Invalid byte range")

    client = httpx.AsyncClient(
        timeout=httpx.Timeout(30.0, connect=10.0),
        follow_redirects=True,
    )

    upstream_headers = {"Accept-Encoding": "identity"}
    if range_header:
        upstream_headers["Range"] = range_header

    async def open_upstream(url: str):
        upstream_req = client.build_request("GET", url, headers=upstream_headers)
        return await client.send(upstream_req, stream=True)

    try:
        upstream_resp = await open_upstream(audio_url)
        if upstream_resp.status_code in {401, 403, 410}:
            await upstream_resp.aclose()
            _discard_stream_url(video_id)
            audio_url, ext = await asyncio.wait_for(
                run_in_threadpool(_youtube_audio_url, video_id), timeout=20.0
            )
            upstream_resp = await open_upstream(audio_url)
    except Exception as exc:
        await client.aclose()
        raise HTTPException(status_code=502, detail="Audio source is unavailable") from exc

    if upstream_resp.status_code not in {200, 206, 416}:
        await upstream_resp.aclose()
        await client.aclose()
        raise HTTPException(status_code=502, detail="Audio source returned an invalid response")

    headers = {
        "Accept-Ranges": "bytes",
    }
    if "content-length" in upstream_resp.headers:
        headers["Content-Length"] = upstream_resp.headers["content-length"]
    if "content-range" in upstream_resp.headers:
        headers["Content-Range"] = upstream_resp.headers["content-range"]

    status_code = upstream_resp.status_code

    async def proxy():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=4096):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    return StreamingResponse(
        proxy(),
        status_code=status_code,
        media_type=_audio_media_type(ext),
        headers=headers,
    )


@app.get("/artists")
async def get_artists(request: Request):
    _enforce_rate_limit(request, "artists", 30, 60)
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            res = await client.get("https://groupietrackers.herokuapp.com/api/artists")
            res.raise_for_status()
            data = res.json()
            return data if isinstance(data, list) else []
    except (httpx.HTTPError, ValueError):
        return []


@app.get("/songs")
async def get_songs(
    request: Request,
    artist: str = Query(min_length=1, max_length=200),
    current_user: str = Depends(get_current_user),
):
    _enforce_rate_limit(request, "songs", 20, 60, current_user)
    artist = artist.strip()
    if not artist:
        raise HTTPException(status_code=400, detail="An artist is required")
    ydl_opts = {
        'quiet': True,
        'extract_flat': True,
        **_youtube_network_options(),
        **_youtube_runtime_options(),
    }
    def search_youtube():
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"ytsearch10:{artist[:200]}", download=False)
            return [
                {'title': e['title'], 'duration': e.get('duration', 0), 'id': e['id']}
                for e in info.get('entries', []) if e and e.get('id')
            ]

    try:
        songs = await asyncio.wait_for(run_in_threadpool(search_youtube), timeout=20.0)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Track search is temporarily unavailable") from exc
    return {"songs": songs}


@app.get("/resolve-track")
async def resolve_track(
    request: Request,
    query: str = Query(min_length=2, max_length=200),
    track_id: str = Query(default="", max_length=80),
    duration: float = Query(default=0, ge=0, le=86_400),
    preview_only: bool = Query(default=False),
    current_user: str = Depends(get_current_user),
):
    """Prefer licensed HLS, then an official YouTube embed, then a labeled preview."""
    _enforce_rate_limit(request, "resolve-track", 40, 60, current_user)
    term = query.strip()
    if len(term) < 2:
        raise HTTPException(status_code=400, detail="A track query is required")
    if track_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", track_id):
        raise HTTPException(status_code=400, detail="Invalid track id")

    if track_id:
        package_root = hls_track_root(track_id)
        pointer_path = package_root / track_id / "current.json"
        try:
            pointer = json.loads(pointer_path.read_text(encoding="utf-8"))
            if not isinstance(pointer, dict):
                raise ValueError("Invalid HLS package pointer")
            version = pointer.get("version", "")
            if not isinstance(version, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", version):
                raise ValueError("Invalid HLS package version")
            manifest = package_root / track_id / version / "index.m3u8"
            storage = pointer.get("storage", "local")
            if not isinstance(storage, str) or storage not in {"local", "r2"}:
                raise ValueError("Invalid HLS storage type")
            local_manifest_exists = manifest.is_file()
            if storage == "r2" and HLS_PUBLIC_BASE_URL:
                media_url = f"{HLS_PUBLIC_BASE_URL}/{track_id}/{version}/index.m3u8"
                return {"id": track_id, "type": "hls", "url": media_url}
            if local_manifest_exists:
                local_url = f"/hls-media/{track_id}/{version}/index.m3u8"
                media_url = f"{str(request.base_url).rstrip('/')}{local_url}" if request else local_url
                return {"id": track_id, "type": "hls", "url": media_url}
        except (OSError, ValueError, json.JSONDecodeError):
            # No complete package means provider-backed playback remains available.
            pass

    if not preview_only:
        youtube_source = await _youtube_embed_source(term, track_id, duration)
        if youtube_source:
            return youtube_source

    preview_source = await _deezer_preview_source(term, track_id, duration)
    if preview_source:
        return preview_source

    if preview_only:
        raise HTTPException(status_code=404, detail="No preview is available")

    if not YOUTUBE_FALLBACK_ENABLED:
        raise HTTPException(status_code=404, detail="No embeddable full track or preview is available")

    def search_and_resolve():
        opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,
            **_youtube_network_options(),
            **_youtube_runtime_options(),
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            result = ydl.extract_info(f"ytsearch5:{term}", download=False)
        entries = [
            entry for entry in (result.get("entries", []) if result else [])
            if entry and re.fullmatch(r"[A-Za-z0-9_-]{1,20}", str(entry.get("id", "")))
        ]
        if duration > 0:
            entries_with_duration = [entry for entry in entries if entry.get("duration")]
            full_length = [
                entry for entry in entries_with_duration
                if duration * 0.75 <= float(entry["duration"]) <= duration * 1.25
            ]
            # Prefer a duration-compatible result. If yt-dlp supplies no durations,
            # retain title matching; never silently select an obvious short clip.
            if entries_with_duration and not full_length:
                return None
            if full_length:
                entries = full_length

        ignored = {"official", "video", "audio", "music", "lyrics", "lyric", "visualizer", "hd", "4k", "hq"}
        target_words = set(re.findall(r"[a-z0-9]+", term.casefold())) - ignored

        def match_score(entry):
            title_words = set(re.findall(r"[a-z0-9]+", str(entry.get("title", "")).casefold())) - ignored
            title_match = len(target_words & title_words) / max(len(target_words), 1)
            result_duration = float(entry.get("duration") or 0)
            duration_delta = abs(result_duration - duration) if duration > 0 and result_duration else float("inf")
            return title_match, -duration_delta

        match = max(entries, key=match_score, default=None)
        if not match:
            return None
        _youtube_audio_url(match["id"])
        ticket = create_stream_ticket(match["id"], current_user)
        return {
            "id": match["id"], "title": match.get("title", ""),
            "duration": match.get("duration", 0), "type": "progressive",
            # Keep the signed upstream URL on the server. The frontend streams
            # through our range-aware proxy so seeking works and URLs stay private.
            "url": (
                f"{str(request.base_url).rstrip('/')}/stream"
                f"?video_id={match['id']}&ticket={ticket}"
            ),
        }

    try:
        track = await asyncio.wait_for(run_in_threadpool(search_and_resolve), timeout=30.0)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Track resolution is temporarily unavailable") from exc
    if not track:
        raise HTTPException(status_code=404, detail="No full-length match found")
    return track


@app.get("/hls-media/{track_id}/{version}/{asset_name}")
async def hls_media_asset(track_id: str, version: str, asset_name: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", track_id) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", version):
        raise HTTPException(status_code=404, detail="Media asset not found")
    if asset_name not in {"index.m3u8", "init.mp4"} and not re.fullmatch(r"segment_\d{5}\.m4s", asset_name):
        raise HTTPException(status_code=404, detail="Media asset not found")
    package_root = hls_track_root(track_id)
    asset_path = (package_root / track_id / version / asset_name).resolve()
    try:
        asset_path.relative_to(package_root.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Media asset not found") from exc
    if not asset_path.is_file():
        raise HTTPException(status_code=404, detail="Media asset not found")

    media_type = (
        "application/vnd.apple.mpegurl" if asset_name.endswith(".m3u8")
        else "video/mp4" if asset_name == "init.mp4"
        else "video/iso.segment"
    )
    return FileResponse(
        asset_path,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


_discover_tracks_cache = {}
_discover_tracks_cached_at = {}
_genre_cache = (0.0, [])
_GENRE_NAMES = {
    "Afrosounds": {"african music", "afro", "afrobeats"},
    "Hip-Hop/Rap": {"rap/hip hop", "rap/hip-hop", "hip-hop", "hip hop"},
    "R&B": {"r&b", "rnb"}, "Gospel": {"christian", "gospel", "christian & gospel"}, "Pop": {"pop"},
}


def _deezer_track(song: dict) -> dict:
    return provider_track(song)


@app.get("/discover-tracks")
async def discover_tracks(request: Request, category: Literal["All", "Afrosounds", "Hip-Hop/Rap", "R&B", "Gospel", "Pop"] = "All"):
    """Return actual genre charts, with indexed genre metadata as the offline fallback."""
    _enforce_rate_limit(request, "discover-tracks", 120, 60)
    global _genre_cache
    if _discover_tracks_cache.get(category) and time.monotonic() - _discover_tracks_cached_at.get(category, 0) < 300:
        return _discover_tracks_cache[category]
    genre_id = "0"
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            if category != "All":
                if time.monotonic() - _genre_cache[0] > 21600 or not _genre_cache[1]:
                    genres = await client.get("https://api.deezer.com/genre")
                    genres.raise_for_status()
                    _genre_cache = (time.monotonic(), genres.json().get("data", []))
                genre = next((item for item in _genre_cache[1] if str(item.get("name", "")).casefold() in _GENRE_NAMES[category]), None)
                if not genre: return []
                genre_id = str(genre["id"])
            response = await client.get(f"https://api.deezer.com/chart/{genre_id}/tracks", params={"limit": 100})
            response.raise_for_status()
            payload = response.json()
            rows = payload.get("data", []) if isinstance(payload, dict) else []
        tracks = [_deezer_track(song) for song in rows if isinstance(song, dict) and song.get("title")]
        if category != "All":
            tracks = [{**track, "genre_ids": [genre_id], "genres": [category]} for track in tracks]
        if tracks: upsert_tracks(tracks)
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        tracks = _discover_tracks_cache.get(category, [])
    if not tracks:
        tracks = catalog_tracks(100) if category == "All" else [track for track in catalog_tracks(500) if category.casefold() in {str(value).casefold() for value in track.get("genres", [])}][:100]
    _discover_tracks_cache[category] = tracks
    _discover_tracks_cached_at[category] = time.monotonic()
    return tracks


@app.get("/music-search")
async def music_search(
    request: Request,
    query: str = Query(min_length=1, max_length=100),
):
    _enforce_rate_limit(request, "music-search", 60, 60)
    term = query.strip()
    if len(term) < 2:
        return {"tracks": [], "artists": []}

    local_results = search_catalog(term)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(4.0, connect=2.0)) as client:
            response = await client.get(
                "https://api.deezer.com/search",
                params={"q": term, "limit": 20},
            )
            response.raise_for_status()
            payload = response.json()
            rows = payload.get("data", []) if isinstance(payload, dict) else []
    except (httpx.HTTPError, ValueError, TypeError):
        return local_results

    live_tracks = [
        _deezer_track(song)
        for song in rows
        if isinstance(song, dict) and song.get("id") and song.get("title")
    ]
    if live_tracks:
        upsert_tracks(live_tracks)

    tracks = []
    track_ids = set()
    for track in [*live_tracks, *local_results.get("tracks", [])]:
        track_id = str(track.get("id", ""))
        if not track_id or track_id in track_ids:
            continue
        track_ids.add(track_id)
        tracks.append(track)
        if len(tracks) >= 14:
            break

    artists = []
    artist_keys = set()
    live_artists = [track.get("artist") or {} for track in live_tracks]
    for artist in [*live_artists, *local_results.get("artists", [])]:
        name = str(artist.get("name", "")).strip()
        key = name.casefold()
        if not name or key in artist_keys:
            continue
        artist_keys.add(key)
        artists.append({
            "id": str(artist.get("id") or key),
            "name": name,
            "image": str(artist.get("image") or ""),
        })
        if len(artists) >= 6:
            break

    return {"tracks": tracks, "artists": artists}


@app.get("/artist-search")
async def artist_search(
    request: Request,
    name: str = Query(min_length=1, max_length=100),
):
    _enforce_rate_limit(request, "artist-search", 30, 60)
    term = name.strip()
    if len(term) < 2:
        return {"name": term, "image": "", "bio": "", "fans": 0}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(4.0, connect=2.0)) as client:
            res = await client.get(
                "https://api.deezer.com/search/artist",
                params={"q": term, "limit": 10},
            )
            res.raise_for_status()
            data = res.json()
    except (httpx.HTTPError, ValueError):
        return {"name": term, "image": "", "bio": "", "fans": 0}

    artists = data.get("data", [])
    if not artists:
        return {"name": term, "image": "", "bio": "", "fans": 0}
    
    artist = artists[0]
    return {
        "name": artist.get("name", term),
        "image": artist.get("picture_xl", ""),
        "fans": artist.get("nb_fan", 0),
    }


@app.get("/artist-search-live")
async def artist_search_live(
    request: Request,
    name: str = Query(min_length=1, max_length=100),
):
    _enforce_rate_limit(request, "artist-search-live", 60, 60)
    term = name.strip()
    if len(term) < 2:
        return []

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.get("https://api.deezer.com/search/artist", params={"q": term, "limit": 25})
            response.raise_for_status()
            artists = response.json().get("data", [])
        needle = term.casefold().strip()
        artists.sort(key=lambda item: (
            item.get("name", "").casefold().strip() != needle,
            -int(item.get("nb_fan") or 0),
        ))
        artists = artists[:6]
        return [
            {
                "id": str(artist.get("id", "")),
                "name": artist.get("name", ""),
                "image": artist.get("picture_medium", ""),
                "fans": artist.get("nb_fan", 0),
            }
            for artist in artists
            if artist.get("name")
        ]
    except (httpx.HTTPError, ValueError, TypeError):
        return []


async def fetch_artist_bio(client: httpx.AsyncClient, name: str) -> tuple[str, str]:
    try:
        response = await client.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query", "list": "search", "srsearch": f'"{name}" musician OR singer',
                "srlimit": 5, "prop": "", "format": "json",
            },
            headers={"User-Agent": "FinixMusic/1.0 (artist profile bio lookup)"},
        )
        response.raise_for_status()
        results = response.json().get("query", {}).get("search", [])
        if not results:
            return "", ""
        best = max(
            results,
            key=lambda item: SequenceMatcher(None, name.casefold(), item.get("title", "").casefold()).ratio(),
        )
        if SequenceMatcher(None, name.casefold(), best.get("title", "").casefold()).ratio() < 0.45:
            return "", ""
        page = await client.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1,
                "titles": best["title"], "format": "json",
            },
            headers={"User-Agent": "FinixMusic/1.0 (artist profile bio lookup)"},
        )
        page.raise_for_status()
        pages = page.json().get("query", {}).get("pages", {})
        page_data = next(iter(pages.values()), {})
        extract = page_data.get("extract", "")
        source = f"https://en.wikipedia.org/?curid={page_data['pageid']}" if page_data.get("pageid") else ""
        return " ".join(extract.split())[:1100], source
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return "", ""


def _profile_picks(candidates, limit: int, excluded: set[str]):
    """Choose a varied subset, avoiding the previous page load when possible."""
    unique = {}
    for track in candidates:
        if not isinstance(track, dict):
            continue
        track_id = str(track.get("id", ""))
        if track_id:
            unique.setdefault(track_id, track)
    pool = list(unique.values())
    fresh = [track for track in pool if str(track["id"]) not in excluded]
    rng = random.SystemRandom()
    # Prefer a shorter list to repeating songs already shown on the previous load.
    # If the whole catalog has been seen, cycle to a fresh random subset.
    return rng.sample(fresh or pool, min(limit, len(fresh or pool)))


@app.get("/artist-profile")
async def artist_profile(
    request: Request,
    name: str = Query(default="", max_length=100),
    artist_id: str = Query(default="", max_length=20),
    artist_image: str = Query(default="", max_length=2048),
    trending_exclude: str = Query(default="", max_length=5000),
    recent_exclude: str = Query(default="", max_length=5000),
):
    _enforce_rate_limit(request, "artist-profile", 30, 60)
    artist_name = name.strip()
    if artist_id and not artist_id.isdigit():
        raise HTTPException(status_code=400, detail="Invalid artist id")
    trending_excluded = {
        value for value in trending_exclude.split(",")[:300]
        if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value)
    }
    recent_excluded = {
        value for value in recent_exclude.split(",")[:300]
        if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value)
    }
    if len(artist_name) < 1 and not artist_id.isdigit():
        return {"artist": {}, "bio": "", "trending": [], "recent": []}

    def chart_fallback():
        catalog = artist_catalog_tracks(artist_name, 200)
        fallback_image = catalog[0].get("artist", {}).get("image", "") if catalog else artist_image
        trending = _profile_picks(catalog, 5, trending_excluded)
        trending_ids = {str(track["id"]) for track in trending}
        recent = _profile_picks(
            [track for track in catalog if str(track["id"]) not in trending_ids],
            10, recent_excluded,
        )
        return {
            "artist": {"id": artist_id, "name": artist_name, "image": fallback_image},
            "bio": "",
            "bio_source": "",
            "trending": trending,
            "trending_source": "local-chart",
            "recent": recent,
            "recent_source": "local-chart",
        }

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0)) as client:
            artist_data = {
                "id": artist_id,
                "name": artist_name,
                "picture_medium": artist_image,
            }
            if artist_id.isdigit():
                try:
                    artist_response = await client.get(f"https://api.deezer.com/artist/{artist_id}")
                    artist_response.raise_for_status()
                    artist_data = artist_response.json()
                except httpx.HTTPError:
                    # Search already supplied the artist ID and artwork. Still
                    # request top tracks and albums if detail metadata is down.
                    pass
            else:
                lookup = await client.get("https://api.deezer.com/search/artist", params={"q": artist_name, "limit": 25})
                lookup.raise_for_status()
                candidates = lookup.json().get("data") or []
                exact = [item for item in candidates if item.get("name", "").casefold().strip() == artist_name.casefold()]
                match = max(exact or candidates, key=lambda item: int(item.get("nb_fan") or 0), default=None)
                if not match:
                    return chart_fallback()
                artist_id = str(match.get("id", ""))
                artist_data = match
                try:
                    artist_response = await client.get(f"https://api.deezer.com/artist/{artist_id}")
                    artist_response.raise_for_status()
                    artist_data = artist_response.json()
                except httpx.HTTPError:
                    pass
            artist_name = artist_data.get("name") or artist_name

            top_response, albums_response = await asyncio.gather(
                client.get(f"https://api.deezer.com/artist/{artist_id}/top", params={"limit": 50}),
                client.get(f"https://api.deezer.com/artist/{artist_id}/albums", params={"limit": 20}),
                return_exceptions=True,
            )
            trending = []
            if not isinstance(top_response, Exception):
                try:
                    top_response.raise_for_status()
                    trending = top_response.json().get("data", [])
                except (httpx.HTTPError, ValueError):
                    pass
            albums = []
            if not isinstance(albums_response, Exception):
                try:
                    albums_response.raise_for_status()
                    albums = albums_response.json().get("data", [])
                except (httpx.HTTPError, ValueError):
                    pass
            albums.sort(key=lambda album: album.get("release_date") or "", reverse=True)

            async def album_tracks(album):
                try:
                    response = await client.get(
                        f"https://api.deezer.com/album/{album['id']}/tracks", params={"limit": 20}
                    )
                    response.raise_for_status()
                    return [
                        {**track, "album": album}
                        for track in response.json().get("data", [])
                    ]
                except (httpx.HTTPError, KeyError, ValueError):
                    return []

            try:
                recent_rows = await asyncio.wait_for(
                    asyncio.gather(*(album_tracks(album) for album in albums[:10])),
                    timeout=5.0,
                )
            except asyncio.TimeoutError:
                recent_rows = []

        def profile_track(track):
            album = track.get("album") or {}
            return {
                "id": str(track.get("id", "")),
                "title": track.get("title", "Untitled track"),
                "duration": track.get("duration", 0),
                "preview": track.get("preview", ""),
                "bpm": track.get("bpm"),
                "genre_ids": [str(album["genre_id"])] if album.get("genre_id") else track.get("genre_ids", []),
                "image": album.get("cover_medium") or album.get("cover_big") or track.get("image", ""),
                "release_date": album.get("release_date") or track.get("release_date", ""),
                "artist": {
                    "id": str(artist_id),
                    "name": artist_name,
                    "image": artist_data.get("picture_medium") or (track.get("artist") or {}).get("image", ""),
                },
            }

        recent = []
        recent_seen = set()
        for album_tracks_list in recent_rows:
            for track in album_tracks_list:
                if track.get("id") not in recent_seen:
                    recent.append(profile_track(track))
                    recent_seen.add(track.get("id"))
        trending_source = "deezer"
        if not trending:
            fallback_tracks = artist_catalog_tracks(artist_name, 200)
            trending = fallback_tracks
            trending_source = "local-chart"
        all_top_tracks = list(trending)
        trending = _profile_picks(trending, 5, trending_excluded)
        recent_source = "deezer"
        if not recent:
            recent = all_top_tracks
            recent_source = "top-tracks"
        trending_ids = {str(track.get("id", "")) for track in trending}
        recent_candidates = [track for track in recent if str(track.get("id", "")) not in trending_ids]
        recent = _profile_picks(recent_candidates, 10, recent_excluded)
        upsert_tracks([profile_track(track) for track in [*all_top_tracks, *recent]])
        return {
            "artist": {
                "id": str(artist_data.get("id", artist_id)),
                "name": artist_name,
                "image": artist_data.get("picture_xl") or artist_data.get("picture_big") or artist_data.get("picture_medium", ""),
                "fans": artist_data.get("nb_fan", 0),
                "link": artist_data.get("link", ""),
            },
            "bio": "",
            "bio_source": "",
            "trending": [profile_track(track) for track in trending],
            "trending_source": trending_source,
            "recent": [profile_track(track) for track in recent[:20]],
            "recent_source": recent_source,
        }
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return chart_fallback()


@app.get("/artist-bio")
async def artist_bio(
    request: Request,
    name: str = Query(min_length=1, max_length=100),
):
    _enforce_rate_limit(request, "artist-bio", 30, 60)
    term = name.strip()
    if not term:
        return {"bio": "", "bio_source": ""}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(2.5, connect=1.0)) as client:
            bio, source = await asyncio.wait_for(fetch_artist_bio(client, term), timeout=3.0)
        return {"bio": bio, "bio_source": source}
    except (httpx.HTTPError, asyncio.TimeoutError, ValueError):
        return {"bio": "", "bio_source": ""}


GENIUS_TOKEN = os.environ.get("GENIUS_TOKEN", "").strip()
_LYRICS_SUCCESS_TTL = 6 * 60 * 60
_LYRICS_MISS_TTL = 10 * 60
_LYRICS_MAX_LENGTH = 200_000
_lyrics_cache: dict[str, tuple[float, dict]] = {}
_lyrics_inflight: dict[str, asyncio.Task] = {}


def _bounded_lyrics(value) -> str:
    return str(value or "").strip()[:_LYRICS_MAX_LENGTH]


async def fetch_synced_lyrics(artist: str, title: str):
    def _search():
        return syncedlyrics.search(f"{artist} {title}")

    lrc = await asyncio.to_thread(_search)
    if not lrc:
        return None
    lrc = _bounded_lyrics(lrc)
    plain_lines = [
        line.split("]", 1)[1].strip()
        for line in lrc.splitlines()
        if "]" in line
    ]
    plain = _bounded_lyrics("\n".join(plain_lines))
    return {"lyrics": plain, "synced": lrc, "found": True}


async def fetch_lrclib_lyrics(artist: str, title: str):
    async with httpx.AsyncClient(timeout=httpx.Timeout(6.0, connect=2.0)) as client:
        response = await client.get(
            "https://lrclib.net/api/get",
            params={"artist_name": artist, "track_name": title},
        )
        if response.status_code == 404:
            return None
        response.raise_for_status()
        data = response.json()
    plain = _bounded_lyrics(data.get("plainLyrics"))
    if not plain:
        return None
    return {
        "lyrics": plain,
        "synced": _bounded_lyrics(data.get("syncedLyrics")),
        "found": True,
    }


async def fetch_lyrics_ovh(artist: str, title: str):
    async with httpx.AsyncClient(timeout=httpx.Timeout(6.0, connect=2.0)) as client:
        artist_path = quote(artist, safe="")
        title_path = quote(title, safe="")
        response = await client.get(f"https://api.lyrics.ovh/v1/{artist_path}/{title_path}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        data = response.json()
    lyrics = _bounded_lyrics(data.get("lyrics"))
    return {"lyrics": lyrics, "synced": "", "found": True} if lyrics else None


async def fetch_genius_lyrics(artist: str, title: str):
    if not GENIUS_TOKEN:
        return None
    async with httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=2.0)) as client:
        search_res = await client.get(
            "https://api.genius.com/search",
            params={"q": f"{artist} {title}"},
            headers={"Authorization": f"Bearer {GENIUS_TOKEN}"},
        )
        search_res.raise_for_status()
        hits = search_res.json().get("response", {}).get("hits", [])
        if not hits:
            return None
        song_url = hits[0].get("result", {}).get("url", "")
        if not isinstance(song_url, str) or not song_url.startswith("https://genius.com/"):
            return None

        page_res = await client.get(song_url)
        page_res.raise_for_status()
        soup = BeautifulSoup(page_res.text, "html.parser")
        containers = soup.select("div[data-lyrics-container='true']")
        lyrics = _bounded_lyrics("\n".join(
            container.get_text(separator="\n") for container in containers
        ))
        return {"lyrics": lyrics, "synced": "", "found": True} if lyrics else None


async def _provider_result(name: str, coroutine, timeout: float):
    try:
        return await asyncio.wait_for(coroutine, timeout=timeout)
    except Exception as exc:
        log.debug("%s lyrics provider failed: %s", name, exc)
        return None


async def _resolve_lyrics(artist: str, title: str) -> dict:
    synced = await _provider_result(
        "syncedlyrics",
        fetch_synced_lyrics(artist, title),
        5.0,
    )
    if synced:
        return synced

    providers = await asyncio.gather(
        _provider_result("lrclib", fetch_lrclib_lyrics(artist, title), 7.0),
        _provider_result("lyrics.ovh", fetch_lyrics_ovh(artist, title), 7.0),
        _provider_result("genius", fetch_genius_lyrics(artist, title), 10.0),
    )
    return next(
        (result for result in providers if result),
        {"lyrics": None, "synced": "", "found": False},
    )


@app.get("/lyrics")
async def get_lyrics(
    request: Request,
    artist: str = Query(min_length=1, max_length=200),
    title: str = Query(min_length=1, max_length=200),
    current_user: str = Depends(get_current_user),
):
    _enforce_rate_limit(request, "lyrics", 30, 60, current_user)
    artist = " ".join(artist.split())
    title = " ".join(title.split())
    if not artist or not title:
        raise HTTPException(status_code=400, detail="Artist and title are required")

    key = f"{artist.casefold()}\0{title.casefold()}"
    now = time.monotonic()
    cached = _lyrics_cache.get(key)
    if cached and cached[0] > now:
        return cached[1]

    task = _lyrics_inflight.get(key)
    if task is None:
        task = asyncio.create_task(_resolve_lyrics(artist, title))
        _lyrics_inflight[key] = task
    try:
        result = await asyncio.shield(task)
    finally:
        if task.done() and _lyrics_inflight.get(key) is task:
            _lyrics_inflight.pop(key, None)

    ttl = _LYRICS_SUCCESS_TTL if result.get("found") else _LYRICS_MISS_TTL
    _lyrics_cache[key] = (now + ttl, result)
    expired = [cache_key for cache_key, value in _lyrics_cache.items() if value[0] <= now]
    for cache_key in expired:
        _lyrics_cache.pop(cache_key, None)
    while len(_lyrics_cache) > 500:
        oldest_key = min(_lyrics_cache, key=lambda cache_key: _lyrics_cache[cache_key][0])
        _lyrics_cache.pop(oldest_key, None)
    return result


class ListeningEvent(BaseModel):
    track_id: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    session_id: str = Field(min_length=8, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    event: Literal["start", "listen", "complete", "skip", "like"]
    listened_seconds: float = Field(ge=0, le=86400, allow_inf_nan=False)
    duration: float = Field(ge=0, le=86400, allow_inf_nan=False)
    source_type: Literal["hls", "preview", "youtube", "progressive"]


class RadioRequest(BaseModel):
    seed_id: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    exclude: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(default_factory=list, max_length=200)
    limit: int = Field(default=12, ge=1, le=30)


class RecommendationFeedback(BaseModel):
    track_id: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    scope: Literal["track", "artist", "style"]
    value: int = Field(strict=True, ge=-1, le=1)
    expected_revision: str | None = Field(default=None, min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


@app.get("/recommendation-feedback")
def get_recommendation_feedback(request: Request, track_id: str = Query(default="", max_length=80, pattern=r"^[A-Za-z0-9_-]*$"), current_user: str = Depends(get_current_user)):
    _enforce_rate_limit(request, "feedback-read", 120, 60, current_user)
    data = {"preferences": feedback_records(current_user)}
    if track_id:
        track = catalog_track_by_id(track_id)
        if not track: raise HTTPException(status_code=404, detail="This song is not indexed yet.")
        track = hosted_features(track)
        data.update({"available_scopes": available_scopes(track), "targets": {"track": track_id, "style": track_id, "artist": features_for(track)["artist_name"]}})
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@app.post("/recommendation-feedback")
def set_recommendation_feedback(body: RecommendationFeedback, request: Request, current_user: str = Depends(get_current_user)):
    _enforce_rate_limit(request, "feedback-write", 60, 60, current_user)
    track = catalog_track_by_id(body.track_id)
    if not track: raise HTTPException(status_code=404, detail="This song is not indexed yet.")
    track = hosted_features(track)
    if body.scope not in available_scopes(track): raise HTTPException(status_code=422, detail="Similar-style feedback is available when the song's style is known.")
    features = features_for(track)
    target = features["artist_name"] if body.scope == "artist" else body.track_id
    try:
        preference = record_feedback(current_user, body.scope, target, body.track_id, body.value, features, expected_revision=body.expected_revision)
    except FeedbackConflict as exc: raise HTTPException(status_code=409, detail=str(exc)) from exc
    return JSONResponse({"preference": preference}, headers={"Cache-Control": "no-store"})


@app.get("/discovery/charts")
async def regional_charts(request: Request, country: str = Query(default="GLOBAL", max_length=6), genre: str = Query(default="All", max_length=30), refresh: bool = False):
    _enforce_rate_limit(request, "regional-charts", 90, 60)
    try: return await charts_for(country, genre, refresh)
    except ValueError as exc: raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/discovery/browse")
async def browse_collections(request: Request, country: str = Query(default="GLOBAL", max_length=6), refresh: bool = False):
    _enforce_rate_limit(request, "browse-collections", 90, 60)
    try: return await browse_for(country, refresh=refresh)
    except ValueError as exc: raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/discovery/albums/{album_id}")
async def chart_album(album_id: str, request: Request, country: str = Query(default="GLOBAL", max_length=6), refresh: bool = False):
    _enforce_rate_limit(request, "chart-album", 90, 60)
    if len(album_id) > 80: raise HTTPException(status_code=400, detail="Choose an album from Charts.")
    try: return await album_for(album_id, country, refresh=refresh)
    except ValueError as exc: raise HTTPException(status_code=404, detail=str(exc)) from exc
    except httpx.HTTPError as exc: raise HTTPException(status_code=503, detail="Album tracks are temporarily unavailable. Try again.") from exc


@app.get("/discovery/collections/{kind}/{slug}")
async def browse_collection(kind: str, slug: str, request: Request, country: str = Query(default="GLOBAL", max_length=6), refresh: bool = False):
    _enforce_rate_limit(request, "browse-collection", 90, 60)
    try: return await collection_for(kind, slug, country, refresh=refresh)
    except ValueError as exc: raise HTTPException(status_code=404, detail=str(exc)) from exc
    except httpx.HTTPError as exc: raise HTTPException(status_code=503, detail="This collection is temporarily unavailable. Try again.") from exc


@app.post("/listening-events")
def listening_event(body: ListeningEvent, request: Request, current_user: str = Depends(get_current_user)):
    _enforce_rate_limit(request, "listening-events", 120, 60, current_user)
    if not catalog_track_by_id(body.track_id):
        raise HTTPException(status_code=404, detail="Track is not indexed")
    try:
        accepted = record_event(current_user, body.track_id, body.session_id, body.event, body.listened_seconds, body.duration, body.source_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"accepted": accepted}


@app.post("/radio")
async def smart_radio(body: RadioRequest, request: Request, current_user: str = Depends(get_current_user)):
    _enforce_rate_limit(request, "radio", 20, 60, current_user)
    return await recommendations_for(current_user, seed_id=body.seed_id, exclude=body.exclude, limit=body.limit, record_served=False)


@app.get("/recommendations")
async def personalized_recommendations(request: Request, limit: int = Query(default=12, ge=1, le=30), current_user: str = Depends(get_current_user)):
    _enforce_rate_limit(request, "recommendations", 20, 60, current_user)
    return await recommendations_for(current_user, limit=limit)


FRONTEND_DIST = Path(__file__).with_name("frontend") / "dist"
FRONTEND_ASSETS = FRONTEND_DIST / "assets"
if FRONTEND_DIST.is_dir():
    if FRONTEND_ASSETS.is_dir():
        app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS), name="frontend-assets")

    @app.get("/{frontend_path:path}", include_in_schema=False)
    async def frontend_app(frontend_path: str):
        index_path = FRONTEND_DIST / "index.html"
        requested_path = (FRONTEND_DIST / frontend_path).resolve()
        try:
            requested_path.relative_to(FRONTEND_DIST.resolve())
        except ValueError:
            requested_path = index_path
        return FileResponse(requested_path if requested_path.is_file() else index_path)
