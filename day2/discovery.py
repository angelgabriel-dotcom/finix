"""Regional chart feeds and playable browse collections; rankings keep their source."""
import asyncio
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import re
import math
import time
from urllib.parse import urlparse
import httpx
from country_data import COUNTRY_NAMES
from recommendations import provider_track
from search_index import discovery_cache_get, discovery_cache_set, upsert_tracks

GENRES = {
    "All": None, "Afrosounds": "100051", "Hip-Hop/Rap": "18", "Pop": "14",
    "R&B": "15", "Gospel": "22", "Latin": "12", "Jazz": "11", "Reggae": "24",
    "Electronic": "7", "Rock": "21",
}
COLLECTIONS = [
    {"kind": "genre", "slug": "afrosounds", "title": "Afrosounds", "subtitle": "Rhythm without borders", "query": "Afrobeats", "color": "#899c19"},
    {"kind": "genre", "slug": "gospel", "title": "Gospel", "subtitle": "Faith, hope & harmony", "query": "Gospel", "color": "#866076"},
    {"kind": "genre", "slug": "hip-hop", "title": "Hip-Hop", "subtitle": "Bars & big energy", "query": "Hip hop", "color": "#9d293a"},
    {"kind": "genre", "slug": "rnb", "title": "R&B", "subtitle": "Feel every note", "query": "R&B soul", "color": "#6e42a0"},
    {"kind": "genre", "slug": "pop", "title": "Pop", "subtitle": "Hooks you keep singing", "query": "Pop hits", "color": "#247548"},
    {"kind": "genre", "slug": "jazz-blues", "title": "Jazz & Blues", "subtitle": "Soul in every phrase", "query": "Jazz blues", "color": "#34687c"},
    {"kind": "genre", "slug": "latin", "title": "Latin", "subtitle": "Turn up the rhythm", "query": "Latin hits", "color": "#ba6724"},
    {"kind": "genre", "slug": "caribbean", "title": "Caribbean", "subtitle": "Island grooves", "query": "Reggae dancehall", "color": "#97852c"},
    {"kind": "genre", "slug": "electronic", "title": "Electronic", "subtitle": "Follow the pulse", "query": "Electronic dance", "color": "#3d489f"},
    {"kind": "genre", "slug": "rock", "title": "Rock", "subtitle": "Guitars & release", "query": "Rock classics", "color": "#78402f"},
    {"kind": "mood", "slug": "focus", "title": "Focus", "subtitle": "Find your flow", "query": "Focus instrumental", "color": "#596951"},
    {"kind": "mood", "slug": "chill", "title": "Chill", "subtitle": "Take it slow", "query": "Chill vibes", "color": "#356b73"},
    {"kind": "mood", "slug": "love", "title": "Love", "subtitle": "For the heart", "query": "Love songs", "color": "#a64b78"},
    {"kind": "mood", "slug": "sad", "title": "Sad", "subtitle": "A little company", "query": "Sad songs", "color": "#53618f"},
    {"kind": "mood", "slug": "energy", "title": "Energy", "subtitle": "Raise the volume", "query": "Energy hits", "color": "#986324"},
    {"kind": "mood", "slug": "inspiration", "title": "Inspiration", "subtitle": "Keep moving forward", "query": "Motivation songs", "color": "#50832b"},
    {"kind": "event", "slug": "workout", "title": "Workout", "subtitle": "One more rep", "query": "Workout", "color": "#b33d36"},
    {"kind": "event", "slug": "party", "title": "Party", "subtitle": "Bring everyone together", "query": "Party hits", "color": "#763ca6"},
    {"kind": "event", "slug": "road-trip", "title": "Road Trip", "subtitle": "Music for the miles", "query": "Road trip", "color": "#96743f"},
    {"kind": "event", "slug": "wind-down", "title": "Wind Down", "subtitle": "Let the day go", "query": "Relaxing evening", "color": "#494d79"},
]
_cache = {}
_inflight = {}

def country_code(value):
    code = str(value).upper()
    if code != "GLOBAL" and code not in COUNTRY_NAMES: raise ValueError("Choose a country from the list.")
    return code

def _dict(value): return value if isinstance(value, dict) else {}
def _list(value): return value if isinstance(value, list) else []
def _text(value): return value.strip()[:500] if isinstance(value, str) else ""
def _number(value):
    try:
        number = float(value)
        return max(0, min(86400, number)) if not isinstance(value, bool) and math.isfinite(number) else 0
    except (TypeError, ValueError): return 0
def _url(value):
    value = _text(value)
    try:
        parsed = urlparse(value)
        return value if parsed.scheme in {"http", "https"} and parsed.hostname and not parsed.username and not parsed.password else ""
    except ValueError: return ""
def _art(value): return re.sub(r"/\d+x\d+bb(?:-\d+)?\.(jpg|png)$", r"/400x400bb.\1", _url(value))
def _label(value): return _text(_dict(value).get("label"))

def parse_apple_feed(payload, country, kind):
    feed = _dict(_dict(payload).get("feed"))
    old = "entry" in feed
    if old:
        feed_url = _label(feed.get("id"))
        if f"/{country.lower()}/rss/" not in feed_url: raise ValueError("Chart country did not match the request")
    elif _text(feed.get("country")).upper() != country: raise ValueError("Chart country did not match the request")
    source = "iTunes top songs" if old and kind == "songs" else "iTunes top albums" if old else "Apple Music most-played " + kind
    entries = []
    for raw in _list(feed.get("entry" if old else "results"))[:100]:
        item = _dict(raw)
        raw_id = _text(_dict(_dict(item.get("id")).get("attributes")).get("im:id")) if old else _text(item.get("id"))
        title = _label(item.get("im:name")) if old else _text(item.get("name"))
        artist_name = _label(item.get("im:artist")) if old else _text(item.get("artistName"))
        if not raw_id.isdigit() or not title or not artist_name: continue
        if old:
            artist_url = _text(_dict(_dict(item.get("im:artist")).get("attributes")).get("href"))
            artist_id = re.search(r"/(\d+)(?:\?|$)", artist_url)
            artist_id = artist_id.group(1) if artist_id else ""
            images = _list(item.get("im:image"))
            image = _label(images[-1]) if images else ""
            genre = _text(_dict(_dict(item.get("category")).get("attributes")).get("term"))
            genres = [genre] if genre and genre != "Music" else []
            url = _label(item.get("id"))
            links = [_dict(link).get("attributes", {}) for link in _list(item.get("link"))]
            preview = next((_url(link.get("href")) for link in links if isinstance(link, dict) and link.get("im:assetType") == "preview"), "")
            album_title = _label(_dict(item.get("im:collection")).get("im:name"))
        else:
            artist_id = _text(item.get("artistId"))
            image = _text(item.get("artworkUrl100"))
            genres = [_text(_dict(genre).get("name")) for genre in _list(item.get("genres")) if _text(_dict(genre).get("name")) not in {"", "Music"}]
            url = _text(item.get("url")); preview = ""; album_title = ""
        entries.append({"id": ("apple_track_" if kind == "songs" else "apple_album_") + raw_id,
            "title": title, "artist": {"id": "apple_artist_" + artist_id if artist_id else "", "name": artist_name, "image": ""},
            "image": _art(image), "genres": genres, "duration": 0, "preview": preview, "album_title": album_title,
            "release_date": _label(item.get("im:releaseDate")) if old else _text(item.get("releaseDate")), "external_url": _url(url), "kind": kind,
            "rank": len(entries) + 1, "explicit": bool(item.get("contentAdvisoryRating")), "country": country})
    updated = _label(feed.get("updated")) if old else _text(feed.get("updated"))
    try: updated = parsedate_to_datetime(updated).isoformat()
    except (TypeError, ValueError): pass
    return {"entries": entries, "source": source, "updated_at": updated, "stale": False, "error": ""}

async def _json(client, url, params=None):
    response = await client.get(url, params=params)
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or payload.get("error"): raise ValueError("The music provider returned no data")
    return payload

async def _chart(country, kind, genre, refresh=False):
    key = f"chart:{country}:{kind}:{genre}"
    now = time.time()
    cached = _cache.get(key)
    if cached and cached[0] > now and not refresh: return cached[1]
    previous = discovery_cache_get(key)
    if previous and previous["updated_at"] > now - 900 and not refresh:
        _cache[key] = (previous["updated_at"] + 900, previous["data"]); return previous["data"]
    if key in _inflight: return await asyncio.shield(_inflight[key])
    async def fetch():
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(7, connect=3), follow_redirects=True) as client:
                if country == "GLOBAL":
                    genre_id = "0"
                    if genre != "All":
                        payload = await _json(client, "https://api.deezer.com/genre")
                        aliases = {"Afrosounds": ["africanmusic", "afro", "afrobeats"], "Hip-Hop/Rap": ["raphiphop", "hiphoprap", "hiphop"], "R&B": ["rb", "rnb", "rbsoul"], "Gospel": ["christian", "gospel", "christiangospel"], "Electronic": ["electro", "electronic", "dance"]}.get(genre, [genre.casefold()])
                        match = next((item for item in _list(payload.get("data")) if isinstance(item, dict) and re.sub(r"[^a-z]", "", _text(item.get("name")).casefold()) in aliases), None)
                        if not match: raise ValueError("This genre chart is unavailable")
                        genre_id = str(match["id"])
                    endpoint = "tracks" if kind == "songs" else "albums"
                    payload = await _json(client, f"https://api.deezer.com/chart/{genre_id}/{endpoint}", {"limit": 50})
                    entries = []
                    for raw in _list(payload.get("data")):
                        raw = _dict(raw)
                        if kind == "songs": entry = provider_track(raw)
                        else:
                            album_id = str(raw.get("id", ""))
                            if not album_id.isdigit(): continue
                            entry = {"id": album_id, "title": _text(raw.get("title")), "image": _url(raw.get("cover_big") or raw.get("cover_medium")), "artist": {"id": str(_dict(raw.get("artist")).get("id", "")), "name": _text(_dict(raw.get("artist")).get("name")), "image": ""}, "genres": []}
                        if entry.get("id") and entry.get("title") and _dict(entry.get("artist")).get("name"):
                            entries.append({**entry, "kind": kind, "rank": len(entries) + 1, "country": country})
                    result = {"entries": entries, "source": "Deezer global " + (genre + " " if genre != "All" else "") + kind + " chart", "updated_at": datetime.now(timezone.utc).isoformat(), "stale": False, "error": ""}
                else:
                    genre_id = GENRES[genre]
                    if kind == "albums" and not genre_id:
                        try: result = parse_apple_feed(await _json(client, f"https://rss.applemarketingtools.com/api/v2/{country.lower()}/music/most-played/50/albums.json"), country, kind)
                        except (httpx.HTTPError, ValueError): result = parse_apple_feed(await _json(client, f"https://itunes.apple.com/{country.lower()}/rss/topalbums/limit=50/json"), country, kind)
                    else:
                        chart_type = "topsongs" if kind == "songs" else "topalbums"
                        suffix = f"/genre={genre_id}" if genre_id else ""
                        result = parse_apple_feed(await _json(client, f"https://itunes.apple.com/{country.lower()}/rss/{chart_type}/limit=50{suffix}/json"), country, kind)
                if not result["entries"]: raise ValueError("The chart returned no rankings")
                old = previous["data"] if previous else {}
                old_ranks = {entry.get("id"): entry.get("rank") for entry in _list(old.get("entries")) if isinstance(entry, dict)} if old.get("source") == result["source"] else {}
                for entry in result["entries"]:
                    old_rank = old_ranks.get(entry["id"])
                    entry["movement"] = old_rank - entry["rank"] if isinstance(old_rank, int) else None
                if kind == "songs": upsert_tracks(result["entries"])
                discovery_cache_set(key, result)
                _cache[key] = (now + 900, result)
                while len(_cache) > 120: _cache.pop(next(iter(_cache)))
                return result
        except (httpx.HTTPError, ValueError, TypeError):
            result = {**previous["data"], "stale": True, "error": "Live rankings are temporarily unavailable."} if previous else {"entries": [], "source": "", "updated_at": "", "stale": False, "error": "This chart is not available right now. Try another country or retry."}
            _cache[key] = (now + 60, result)
            return result
        finally: _inflight.pop(key, None)
    task = asyncio.create_task(fetch()); _inflight[key] = task
    return await asyncio.shield(task)

async def charts_for(country, genre="All", refresh=False):
    country = country_code(country)
    if genre not in GENRES: raise ValueError("Choose a genre from the list.")
    songs, albums = await asyncio.gather(_chart(country, "songs", genre, refresh), _chart(country, "albums", genre, refresh))
    return {"country": country, "country_name": COUNTRY_NAMES.get(country, "Worldwide"), "genre": genre,
        "genres": list(GENRES), "songs": songs, "albums": albums}

async def browse_for(country, refresh=False):
    charts = await charts_for(country, refresh=refresh)
    images = [entry.get("image") for entry in charts["songs"]["entries"] if entry.get("image")]
    artists = []; seen = set()
    for entry in [*charts["songs"]["entries"], *charts["albums"]["entries"]]:
        artist = entry["artist"]
        if artist["name"].casefold() in seen: continue
        seen.add(artist["name"].casefold())
        artists.append({"kind": "artist", "slug": artist["name"], "title": artist["name"], "subtitle": "Explore the artist", "image": entry.get("image", ""), "artist": artist, "color": ["#384479", "#4c2859", "#27665a"][len(artists) % 3]})
        if len(artists) >= 12: break
    return {"country": charts["country"], "country_name": charts["country_name"], "collections": COLLECTIONS, "artists": artists, "images": images[:6]}

async def album_for(album_id, country, refresh=False):
    country = country_code(country)
    key = f"album:{country}:{album_id}"
    cached = discovery_cache_get(key)
    if cached and cached["updated_at"] > time.time() - 3600 and not refresh: return cached["data"]
    async with httpx.AsyncClient(timeout=httpx.Timeout(7, connect=3), follow_redirects=True) as client:
        if album_id.startswith("apple_album_") and album_id.removeprefix("apple_album_").isdigit():
            payload = await _json(client, "https://itunes.apple.com/lookup", {"id": album_id.removeprefix("apple_album_"), "entity": "song", "country": "us" if country == "GLOBAL" else country.lower()})
            results = [_dict(item) for item in _list(payload.get("results"))]
            header = next((item for item in results if item.get("wrapperType") == "collection"), {})
            if not header: raise ValueError("This album is unavailable in this country.")
            artist = {"id": "apple_artist_" + str(header.get("artistId", "")), "name": _text(header.get("artistName")), "image": ""}
            album = {"id": album_id, "title": _text(header.get("collectionName")), "artist": artist, "image": _art(header.get("artworkUrl100")), "release_date": _text(header.get("releaseDate")), "kind": "album"}
            tracks = []
            for item in results:
                if item.get("kind") != "song" or not item.get("trackId"): continue
                duration = item.get("trackTimeMillis")
                track_artist = {"id": "apple_artist_" + str(item.get("artistId") or header.get("artistId", "")), "name": _text(item.get("artistName")) or artist["name"], "image": ""}
                tracks.append({"id": "apple_track_" + str(item["trackId"]), "title": _text(item.get("trackName")), "artist": track_artist,
                    "image": _art(item.get("artworkUrl100")) or album["image"], "duration": _number(duration / 1000) if type(duration) in (int, float) else 0,
                    "preview": _url(item.get("previewUrl")), "genres": [_text(item.get("primaryGenreName"))] if item.get("primaryGenreName") else [], "album_title": album["title"]})
        elif album_id.isdigit():
            payload = await _json(client, "https://api.deezer.com/album/" + album_id)
            artist = provider_track({"artist": payload.get("artist")})["artist"]
            album = {"id": album_id, "title": _text(payload.get("title")), "artist": artist, "image": _url(payload.get("cover_big")), "release_date": _text(payload.get("release_date")), "kind": "album"}
            tracks = [provider_track({**_dict(item), "album": payload}) for item in _list(_dict(payload.get("tracks")).get("data"))]
        else: raise ValueError("Choose an album from the chart.")
    tracks = [track for track in tracks if track.get("title") and _dict(track.get("artist")).get("name")]
    upsert_tracks(tracks)
    result = {"collection": album, "tracks": tracks, "source": "Apple Music catalog" if album_id.startswith("apple_") else "Deezer catalog"}
    if tracks: discovery_cache_set(key, result)
    return result

async def collection_for(kind, slug, country, refresh=False):
    country = country_code(country)
    definition = next((item for item in COLLECTIONS if item["kind"] == kind and item["slug"] == slug), None)
    if not definition: raise ValueError("Choose a collection from Browse.")
    key = f"collection:{country}:{kind}:{slug}"
    cached = discovery_cache_get(key)
    if cached and cached["updated_at"] > time.time() - 3600 and not refresh: return cached["data"]
    async with httpx.AsyncClient(timeout=httpx.Timeout(7, connect=3), follow_redirects=True) as client:
        payload = await _json(client, "https://api.deezer.com/search/playlist", {"q": definition["query"], "limit": 5})
        playlists = [item for item in _list(payload.get("data")) if isinstance(item, dict) and str(item.get("id", "")).isdigit()]
        if playlists:
            playlist = playlists[0]
            detail = await _json(client, f"https://api.deezer.com/playlist/{playlist['id']}")
            tracks = [provider_track(item) for item in _list(_dict(detail.get("tracks")).get("data"))[:60]]
            collection = {**definition, "image": _url(detail.get("picture_big")), "description": _text(detail.get("description")), "playlist_title": _text(detail.get("title")), "creator": _text(_dict(detail.get("creator")).get("name"))}
        else:
            payload = await _json(client, "https://api.deezer.com/search", {"q": definition["query"], "limit": 30})
            tracks = [provider_track(item) for item in _list(payload.get("data"))]
            collection = {**definition, "description": "Explore music around this theme.", "image": tracks[0].get("image", "") if tracks else ""}
    tracks = [track for track in tracks if track.get("id") and track.get("title") and track["artist"].get("name")]
    upsert_tracks(tracks)
    result = {"collection": collection, "tracks": tracks, "source": "Deezer playlists" if playlists else "Deezer search"}
    if tracks: discovery_cache_set(key, result)
    return result
