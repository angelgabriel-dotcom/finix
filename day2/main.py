from fastapi import FastAPI
from pydantic import BaseModel
import yt_dlp
from fastapi.middleware.cors import CORSMiddleware
import httpx
from send_verifications import send_verification
from bs4 import BeautifulSoup
import os
import syncedlyrics
import asyncio
import random
import time
import re
import shutil
import tempfile
import uuid
from difflib import SequenceMatcher
from fastapi.responses import FileResponse
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi import Request
from pathlib import Path
import json
import httpx
import jwt
import os
from project_env import load_project_env

load_project_env()

from datetime import datetime, timedelta
from fastapi import Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from auth_routes import router as auth_router
from search_index import artist_catalog_tracks, catalog_tracks, search_catalog, upsert_tracks




app = FastAPI()
app.include_router(auth_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    # Vite may fall back to another 517x port, and browsers treat 127.0.0.1
    # and localhost as distinct origins even when they reach the same machine.
    allow_origin_regex=r"^http://(localhost|127\.0\.0\.1):517[0-9]$",
    allow_methods=["*"],
    allow_headers=["*"],

)



JWT_SECRET = os.environ.get("JWT_SECRET", "").strip()
if not JWT_SECRET:
    raise RuntimeError("Set JWT_SECRET in the environment or project .env before starting the API")
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_HOURS = 24 * 7  # 1 week

# YouTube audio URLs are signed and expire, so keep them only briefly.
_stream_url_cache: dict[str, tuple[float, str, str]] = {}
_STREAM_URL_TTL = 240
HLS_ROOT = Path(os.environ.get("FINIX_HLS_DIR", Path(__file__).with_name("media") / "hls")).expanduser()
HLS_PUBLIC_BASE_URL = os.environ.get("FINIX_HLS_PUBLIC_BASE_URL", "").rstrip("/")


def _youtube_runtime_options() -> dict:
    deno = os.environ.get("DENO_BINARY") or shutil.which("deno")
    return {"js_runtimes": {"deno": {"path": deno}}} if deno else {}


def _youtube_audio_url(video_id: str):
    cached = _stream_url_cache.get(video_id)
    now = time.monotonic()
    if cached and cached[0] > now:
        return cached[1], cached[2]

    ydl_opts = {
        "format": "bestaudio/best",
        "quiet": True,
        "no_warnings": True,
        **_youtube_runtime_options(),
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    result = (info["url"], info.get("ext", "webm"))
    _stream_url_cache[video_id] = (now + _STREAM_URL_TTL, *result)
    # Bound memory if the service has been running for a long time.
    if len(_stream_url_cache) > 500:
        for key, value in list(_stream_url_cache.items()):
            if value[0] <= now:
                _stream_url_cache.pop(key, None)
    return result

def create_token(email: str):
    payload = {
        "sub": email,
        "exp": datetime.utcnow() + timedelta(hours=JWT_EXPIRE_HOURS)
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


@app.get("/search")
def search(song: str):
    download_root = Path(tempfile.gettempdir()) / "finix-downloads"
    download_root.mkdir(parents=True, exist_ok=True)
    ydl_opts = {
        'format': 'bestaudio/best',
        'outtmpl': str(download_root / f'{uuid.uuid4().hex}.%(ext)s'),
        'quiet': True,
        **_youtube_runtime_options(),
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(f"ytsearch1:{song}", download=True)
        filename = ydl.prepare_filename(info['entries'][0])
    return {"message": f"Downloaded {song}", "filename": filename}

@app.get("/stream")
async def stream(video_id: str, request: Request):
    if not video_id or not re.fullmatch(r"[A-Za-z0-9_-]{1,20}", video_id):
        raise HTTPException(status_code=400, detail="Invalid video id")
    try:
        audio_url, ext = await run_in_threadpool(_youtube_audio_url, video_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Could not resolve audio source") from exc

    media_type = {
        "webm": "audio/webm",
        "m4a": "audio/mp4",
        "mp4": "audio/mp4",
        "mp3": "audio/mpeg",
        "opus": "audio/ogg",
        "ogg": "audio/ogg",
        "aac": "audio/aac",
        "wav": "audio/wav",
    }.get(ext, "application/octet-stream")
    range_header = request.headers.get("range")

    client = httpx.AsyncClient(timeout=httpx.Timeout(None))

    upstream_headers = {"Accept-Encoding": "identity"}
    if range_header:
        upstream_headers["Range"] = range_header

    upstream_req = client.build_request("GET", audio_url, headers=upstream_headers)
    try:
        upstream_resp = await client.send(upstream_req, stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        raise HTTPException(status_code=502, detail="Audio source is unavailable") from exc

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
        media_type=media_type,
        headers=headers,
    )
@app.get("/artists")
async def get_artists():
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            res = await client.get("https://groupietrackers.herokuapp.com/api/artists")
            return res.json()
    except Exception:
        return []

@app.get("/songs")
async def get_songs(artist: str):
    ydl_opts = {
        'quiet': True,
        'extract_flat': True,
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
        songs = await run_in_threadpool(search_youtube)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Track search is temporarily unavailable") from exc
    return {"songs": songs}


@app.get("/resolve-track")
async def resolve_track(request: Request, query: str, track_id: str = "", duration: float = 0):
    """Prefer pre-packaged HLS for authorized assets, then use progressive fallback."""
    term = query.strip()[:200]
    if len(term) < 2:
        raise HTTPException(status_code=400, detail="A track query is required")

    if track_id and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", track_id):
        pointer_path = HLS_ROOT / track_id / "current.json"
        try:
            pointer = json.loads(pointer_path.read_text(encoding="utf-8"))
            version = pointer.get("version", "")
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", version):
                raise ValueError("Invalid HLS package version")
            manifest = HLS_ROOT / track_id / version / "index.m3u8"
            storage = pointer.get("storage", "local")
            if storage not in {"local", "r2"}:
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
            # No complete local package means the progressive source remains available.
            pass

    def search_and_resolve():
        opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,
            **_youtube_runtime_options(),
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            result = ydl.extract_info(f"ytsearch5:{term}", download=False)
        entries = [entry for entry in (result.get("entries", []) if result else []) if entry and entry.get("id")]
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
        return {
            "id": match["id"], "title": match.get("title", ""),
            "duration": match.get("duration", 0), "type": "progressive",
            # Keep the signed upstream URL on the server. The frontend streams
            # through our range-aware proxy so seeking works and URLs stay private.
            "url": f"{str(request.base_url).rstrip('/')}/stream?video_id={match['id']}",
        }

    try:
        track = await run_in_threadpool(search_and_resolve)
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
    asset_path = (HLS_ROOT / track_id / version / asset_name).resolve()
    try:
        asset_path.relative_to(HLS_ROOT.resolve())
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


_discover_tracks_cache = []
_discover_tracks_cached_at = 0.0


@app.get("/discover-tracks")
async def discover_tracks():
    """Return cached chart tracks without running a YouTube search per artist."""
    global _discover_tracks_cache, _discover_tracks_cached_at
    if _discover_tracks_cache and time.monotonic() - _discover_tracks_cached_at < 300:
        return _discover_tracks_cache

    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            response = await client.get("https://api.deezer.com/chart/0/tracks", params={"limit": 100})
            response.raise_for_status()
            rows = response.json().get("data", [])

        tracks = [
            {
                "id": str(song.get("id", "")),
                "title": song.get("title", "Untitled track"),
                "duration": song.get("duration", 0),
                "preview": song.get("preview", ""),
                "artist": {
                    "id": str((song.get("artist") or {}).get("id", "")),
                    "name": (song.get("artist") or {}).get("name", "Unknown artist"),
                    "image": (song.get("artist") or {}).get("picture_xl")
                        or (song.get("artist") or {}).get("picture_big")
                        or (song.get("artist") or {}).get("picture_medium", ""),
                },
                "image": (song.get("album") or {}).get("cover_xl")
                    or (song.get("album") or {}).get("cover_big")
                    or (song.get("album") or {}).get("cover_medium", ""),
            }
            for song in rows
            if song.get("title")
        ]
        if not tracks:
            tracks = catalog_tracks(100)
        _discover_tracks_cache = tracks
        _discover_tracks_cached_at = time.monotonic()
        upsert_tracks(tracks)
        return tracks
    except Exception:
        if not _discover_tracks_cache:
            _discover_tracks_cache = catalog_tracks(100)
        _discover_tracks_cached_at = time.monotonic()
        return _discover_tracks_cache


@app.get("/music-search")
async def music_search(query: str):
    term = query.strip()
    if len(term) < 2:
        return {"tracks": [], "artists": []}
    return search_catalog(term)

@app.get("/artist-search")
async def artist_search(name: str):
    async with httpx.AsyncClient() as client:
        res = await client.get(f"https://api.deezer.com/search/artist?q={name}")
        data = res.json()
    
    artists = data.get("data", [])
    if not artists:
        return {"name": name, "image": "", "bio": "", "fans": 0}
    
    artist = artists[0]
    return {
        "name": artist.get("name", name),
        "image": artist.get("picture_xl", ""),
        "fans": artist.get("nb_fan", 0),
    }

@app.get("/artist-search-live")
async def artist_search_live(name: str):
    term = name.strip()[:100]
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
    except httpx.HTTPError:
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
    except (httpx.HTTPError, ValueError, KeyError):
        return "", ""


def _profile_picks(candidates, limit: int, excluded: set[str]):
    """Choose a varied subset, avoiding the previous page load when possible."""
    unique = {}
    for track in candidates:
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
async def artist_profile(name: str, artist_id: str = "", artist_image: str = "", trending_exclude: str = "", recent_exclude: str = ""):
    artist_name = name.strip()[:100]
    trending_excluded = set(trending_exclude.split(",")[:300])
    recent_excluded = set(recent_exclude.split(",")[:300])
    if len(artist_name) < 1 and not artist_id.isdigit():
        return {"artist": {}, "bio": "", "trending": [], "recent": []}

    def chart_fallback():
        catalog = artist_catalog_tracks(artist_name, 200)
        artist_image = catalog[0].get("artist", {}).get("image", "") if catalog else ""
        trending = _profile_picks(catalog, 5, trending_excluded)
        trending_ids = {str(track["id"]) for track in trending}
        recent = _profile_picks(
            [track for track in catalog if str(track["id"]) not in trending_ids],
            10, recent_excluded,
        )
        return {
            "artist": {"id": artist_id, "name": artist_name, "image": artist_image},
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
                "image": album.get("cover_medium") or album.get("cover_big") or track.get("image", ""),
                "release_date": album.get("release_date") or track.get("release_date", ""),
                "artist": {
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
    except (httpx.HTTPError, ValueError):
        return chart_fallback()


@app.get("/artist-bio")
async def artist_bio(name: str):
    term = name.strip()[:100]
    if not term:
        return {"bio": "", "bio_source": ""}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(2.5, connect=1.0)) as client:
            bio, source = await asyncio.wait_for(fetch_artist_bio(client, term), timeout=3.0)
        return {"bio": bio, "bio_source": source}
    except (httpx.HTTPError, asyncio.TimeoutError, ValueError):
        return {"bio": "", "bio_source": ""}


GENIUS_TOKEN = os.environ.get("GENIUS_TOKEN", "").strip()

async def fetch_synced_lyrics(artist: str, title: str):
    def _search():
        return syncedlyrics.search(f"{artist} {title}")

    lrc = await asyncio.to_thread(_search)
    if lrc:
        plain_lines = [
            line.split("]", 1)[1].strip()
            for line in lrc.split("\n")
            if "]" in line
        ]
        plain = "\n".join(plain_lines).strip()
        return {"lyrics": plain, "synced": lrc}
    return None

async def fetch_genius_lyrics(artist: str, title: str):
    if not GENIUS_TOKEN:
        return None
    async with httpx.AsyncClient(timeout=8.0) as client:
        search_res = await client.get(
            "https://api.genius.com/search",
            params={"q": f"{artist} {title}"},
            headers={"Authorization": f"Bearer {GENIUS_TOKEN}"}
        )
        search_data = search_res.json()
        hits = search_data.get("response", {}).get("hits", [])
        if not hits:
            return None

        song_url = hits[0]["result"]["url"]

        page_res = await client.get(song_url)
        soup = BeautifulSoup(page_res.text, "html.parser")

        containers = soup.select("div[data-lyrics-container='true']")
        if not containers:
            return None

        lyrics_lines = []
        for container in containers:
            lyrics_lines.append(container.get_text(separator="\n"))

        lyrics = "\n".join(lyrics_lines).strip()
        return lyrics if lyrics else None

@app.get("/lyrics")
async def get_lyrics(artist: str, title: str):
    try:
        result = await fetch_synced_lyrics(artist, title)
        if result:
            return result
    except Exception as e:
        print(f"syncedlyrics failed: {e}")

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            res = await client.get(
                "https://lrclib.net/api/get",
                params={"artist_name": artist, "track_name": title}
            )
            if res.status_code == 200:
                data = res.json()
                plain = data.get("plainLyrics")
                if plain:
                    return {"lyrics": plain, "synced": data.get("syncedLyrics", "")}
    except Exception as e:
        print(f"lrclib failed: {e}")

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            res = await client.get(f"https://api.lyrics.ovh/v1/{artist}/{title}")
            data = res.json()
            if "lyrics" in data and data["lyrics"].strip():
                return {"lyrics": data["lyrics"], "synced": ""}
    except Exception as e:
        print(f"lyrics.ovh failed: {e}")

    try:
        genius_lyrics = await fetch_genius_lyrics(artist, title)
        if genius_lyrics:
            return {"lyrics": genius_lyrics, "synced": ""}
    except Exception as e:
        print(f"genius failed: {e}")

    return {"lyrics": None, "synced": "", "found": False}

def get_current_user(authorization: str = Header(None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Not authenticated")
    token = authorization.split(" ")[1]
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        return payload["sub"]
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")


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
