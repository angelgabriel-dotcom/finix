"""Radio using known audio features, related artists, and balanced listening signals."""
from __future__ import annotations
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import time
import httpx
from listening_store import profile, record_exposure
from search_index import catalog_track_by_id, catalog_tracks, upsert_tracks
from recommendation_feedback import feedback_index, feedback_effect, features_for, similarity as feature_similarity

_pool_cache = {}
_pool_inflight = {}

def _mapping(value):
    return value if isinstance(value, dict) else {}


def _items(value):
    return value if isinstance(value, list) else []


def _text(value):
    return value.strip()[:500] if isinstance(value, str) else ""


def _identifier(value):
    return str(value)[:80] if isinstance(value, (str, int)) and not isinstance(value, bool) else ""


def provider_track(song, *, related=False):
    song = _mapping(song)
    artist = _mapping(song.get("artist"))
    album = _mapping(song.get("album"))
    genres = [_mapping(genre) for genre in _items(_mapping(album.get("genres")).get("data"))]
    duration = _number(song.get("duration"))
    bpm = _number(song.get("bpm"))
    return {"id": _identifier(song.get("id")), "title": _text(song.get("title")),
        "duration": duration if duration is not None and 0 <= duration <= 86400 else 0,
        "preview": _text(song.get("preview")),
        "image": _text(album.get("cover_xl")) or _text(album.get("cover_big")) or _text(album.get("cover_medium")),
        "artist": {"id": _identifier(artist.get("id")), "name": _text(artist.get("name")), "image": _text(artist.get("picture_xl")) or _text(artist.get("picture_medium"))},
        "bpm": bpm if bpm is not None and 0 < bpm <= 300 else None,
        "genres": [_text(genre.get("name")) for genre in genres if _text(genre.get("name"))][:20],
        "genre_ids": [_identifier(genre.get("id")) for genre in genres if _identifier(genre.get("id"))][:20],
        "release_date": _text(song.get("release_date")) or _text(album.get("release_date")), "album_title": _text(album.get("title")),
        "related_artist": bool(related),
    }

def hosted_features(track):
    root = Path(os.environ.get("FINIX_HLS_DIR", Path(__file__).with_name("media") / "hls"))
    track_id = str(track.get("id", ""))
    if not track_id or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in track_id): return track
    try:
        pointer = json.loads((root / track_id / "current.json").read_text())
        features = _mapping(pointer).get("features", {})
        if isinstance(features, dict): return {**track, **{key: features[key] for key in ("bpm", "energy", "mood", "genres", "genre_ids") if key in features}}
    except (OSError, ValueError, TypeError): pass
    return track

def _number(value):
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError): return None

def tempo_distance(left, right):
    a, b = _number(left), _number(right)
    if not a or not b or a <= 0 or b <= 0: return None
    return min(abs(a - b * factor) / a for factor in (.5, 1, 2))

def genre_set(track):
    return {_text(value).casefold() for value in [*_items(track.get("genres")), *_items(track.get("genre_ids"))] if _text(value)}

def choose_tracks(seed, candidates, user_profile, account, limit=12, exclude=(), *, now=None):
    """Keep known mood/tempo incompatible songs out; use relationship fallback for missing features."""
    timestamp = int(time.time() if now is None else now)
    signals = user_profile.get("tracks", {})
    exposure = user_profile.get("exposure", {})
    preferences = feedback_index(user_profile.get("feedback", []))
    excluded = {str(value) for value in exclude}
    if seed: excluded.add(str(seed.get("id", "")))
    artist_affinity = {}
    recent_songs = set()
    for track_id, signal in signals.items():
        if signal.get("plays", 0) or signal.get("likes", 0) or signal.get("last_played", 0) >= timestamp - 7 * 86400:
            known = catalog_track_by_id(track_id)
            if known:
                if signal.get("last_played", 0) >= timestamp - 7 * 86400: recent_songs.add((known["artist"]["name"].casefold(), known["title"].casefold()))
                if signal.get("plays", 0) or signal.get("likes", 0): artist_affinity[known["artist"]["name"].casefold()] = artist_affinity.get(known["artist"]["name"].casefold(), 0) + signal.get("plays", 0) + signal.get("likes", 0) * 3
    unique = {}
    for track in candidates:
        if not isinstance(track, dict): continue
        key = str(track.get("id", ""))
        if key and _text(track.get("title")) and _text(_mapping(track.get("artist")).get("name")):
            previous = unique.get(key, {})
            merged = {**previous, **{name: value for name, value in track.items() if value is not None and value != "" and value != []}}
            merged["artist"] = {**previous.get("artist", {}), **{name: value for name, value in track["artist"].items() if value}}
            unique[key] = {**merged, "related_artist": previous.get("related_artist") or track.get("related_artist", False)}
    familiar, fresh = [], []
    seed = hosted_features(seed) if seed else None
    if seed and any(value < 0 and feature_similarity(features_for(seed), features) >= .6 for value, features in preferences["styles"]): seed = None
    for track_id, raw in unique.items():
        if track_id in excluded: continue
        signal = signals.get(track_id, {})
        if signal.get("last_played", 0) >= timestamp - 7 * 86400: continue
        if exposure.get(track_id, 0) >= timestamp - 7 * 86400 and preferences["tracks"].get(track_id) != 1: continue
        if signal.get("skips", 0) >= max(2, signal.get("plays", 0) * 2 + signal.get("likes", 0) * 3): continue
        track = hosted_features(raw)
        if (track["artist"]["name"].casefold(), track["title"].casefold()) in recent_songs: continue
        feedback = feedback_effect(track, preferences)
        if feedback["hidden"]: continue
        artist = track["artist"]["name"].casefold()
        similarity = 0.0
        reasons = []
        if seed:
            same_artist = artist == (seed.get("artist") or {}).get("name", "").casefold()
            if same_artist and track["title"].casefold() == seed.get("title", "").casefold(): continue
            genre_match = genre_set(seed) & genre_set(track)
            bpm_distance = tempo_distance(seed.get("bpm"), track.get("bpm"))
            if bpm_distance is not None:
                if bpm_distance > .18: continue
                similarity += 3 * (1 - bpm_distance / .18)
                reasons.append("similar tempo")
            seed_energy, energy = _number(seed.get("energy")), _number(track.get("energy"))
            if seed_energy is not None and energy is not None:
                if abs(seed_energy - energy) > .25: continue
                similarity += 2 * (1 - abs(seed_energy - energy) / .25)
                reasons.append("similar energy")
            if seed.get("mood") and track.get("mood"):
                if str(seed["mood"]).casefold() != str(track["mood"]).casefold(): continue
                similarity += 3
                reasons.append("same mood")
            if genre_set(seed) and genre_set(track) and not genre_match: continue
            if genre_match: similarity += 2; reasons.append("similar genre")
            related = same_artist or track.get("related_artist")
            if not related and not genre_match and not reasons: continue
            if related: similarity += 1.5; reasons.append("related artist")
        affinity = min(3, artist_affinity.get(artist, 0) * .3)
        positive = feedback["positive"] or signal.get("likes", 0) > 0 or signal.get("plays", 0) > 0 or artist in artist_affinity
        rotation = int(hashlib.sha256(f"{account}:{timestamp // 86400}:{track_id}".encode()).hexdigest()[:8], 16) / 0xffffffff
        score = similarity + affinity + min(2, signal.get("likes", 0)) + rotation * .8 - signal.get("skips", 0) + feedback["score"]
        track = {**track, "recommendation_kind": "familiar" if positive else "fresh", "recommendation_reason": ", ".join(reasons[:2]) if reasons else ("An artist you enjoy" if positive else "Something new to try")}
        (familiar if positive else fresh).append((score, track))
    familiar.sort(key=lambda item: (-item[0], item[1]["id"]))
    fresh.sort(key=lambda item: (-item[0], item[1]["id"]))
    selected, artist_counts, titles = [], {}, set()
    def take(pool):
        for index, (_, track) in enumerate(pool):
            artist = track["artist"]["name"].casefold()
            title_key = (artist, track["title"].casefold())
            artist_limit = 1 if preferences["artists"].get(artist, 0) < 0 else max(2, math.ceil(limit / 6))
            if artist_counts.get(artist, 0) >= artist_limit or title_key in titles: continue
            pool.pop(index)
            selected.append(track)
            artist_counts[artist] = artist_counts.get(artist, 0) + 1
            titles.add(title_key)
            return True
        return False
    for index in range(max(0, min(limit, 30))):
        preferred = familiar if index % 5 in (1, 4) else fresh
        other = fresh if preferred is familiar else familiar
        if not take(preferred) and not take(other): break
    return selected

async def fetch_pool(seed):
    artist_id = str((seed.get("artist") or {}).get("id") or "")
    key = artist_id or (seed.get("artist") or {}).get("name", "")
    cached = _pool_cache.get(key)
    if cached and cached[0] > time.monotonic(): return cached[1]
    if key in _pool_inflight: return await asyncio.shield(_pool_inflight[key])
    async def collect():
        tracks = []
        async with httpx.AsyncClient(timeout=httpx.Timeout(4, connect=2)) as client:
            async def get(path, params=None):
                try:
                    response = await client.get(f"https://api.deezer.com/{path}", params=params)
                    response.raise_for_status()
                    data = response.json()
                    return data if isinstance(data, dict) and not data.get("error") else {}
                except (httpx.HTTPError, ValueError, TypeError): return {}
            resolved_id = artist_id
            if not resolved_id.isdigit():
                lookup = await get("search/artist", {"q": (seed.get("artist") or {}).get("name", ""), "limit": 5})
                exact = next((item for item in _items(lookup.get("data")) if isinstance(item, dict) and _text(item.get("name")).casefold() == (seed.get("artist") or {}).get("name", "").casefold()), None)
                resolved_id = str(exact.get("id", "")) if exact else ""
            if resolved_id.isdigit():
                top, related = await asyncio.gather(get(f"artist/{resolved_id}/top", {"limit": 50}), get(f"artist/{resolved_id}/related", {"limit": 8}))
                tracks.extend(provider_track(song, related=True) for song in _items(top.get("data")) if isinstance(song, dict))
                batches = await asyncio.gather(*(get(f"artist/{item['id']}/top", {"limit": 20}) for item in _items(related.get("data"))[:8] if isinstance(item, dict) and str(item.get("id", "")).isdigit()))
                for batch in batches: tracks.extend(provider_track(song, related=True) for song in _items(batch.get("data")) if isinstance(song, dict))
            # Detail responses supply provider BPM and album genres when available.
            needs = [seed, *(track for track in tracks if not track.get("bpm") or not genre_set(track))]
            need_details = list({str(track.get("id", "")): track for track in needs if str(track.get("id", "")).isdigit()}.values())[:24]
            details = await asyncio.gather(*(get(f"track/{track['id']}") for track in need_details if str(track.get("id", "")).isdigit()))
            tracks.extend(provider_track(song, related=True) for song in details if song.get("id"))
        valid = [track for track in tracks if track.get("id") and track.get("title") and track["artist"].get("name")]
        if valid: upsert_tracks(valid)
        _pool_cache[key] = (time.monotonic() + (3600 if valid else 60), valid)
        while len(_pool_cache) > 100: _pool_cache.pop(next(iter(_pool_cache)))
        return valid
    task = asyncio.create_task(collect())
    _pool_inflight[key] = task
    task.add_done_callback(lambda completed: _pool_inflight.pop(key, None) if _pool_inflight.get(key) is completed else None)
    try: return await asyncio.shield(task)
    finally:
        if task.done() and _pool_inflight.get(key) is task: _pool_inflight.pop(key, None)

async def recommendations_for(account, *, seed_id="", exclude=(), limit=12, record_served=True):
    user_profile = profile(account)
    if not record_served:
        # Radio is prefetched and its queue can be replaced after an artist search.
        # Unheard suggestions must stay playable; queue exclusions and listening
        # signals still prevent repeats, including across older radio sessions.
        user_profile = {**user_profile, "exposure": {}}
    seed = catalog_track_by_id(seed_id) if seed_id else None
    if seed_id and seed is None: return {"tracks": [], "matching": {}, "message": "This track is not indexed yet."}
    if not seed:
        preferred_feedback = [preference for preference in user_profile.get("feedback", []) if preference.get("value", 0) > 0]
        seed = next((known for preference in preferred_feedback if (known := catalog_track_by_id(preference["track_id"]))), None)
    if not seed:
        preferred = sorted(user_profile["tracks"].items(), key=lambda item: (bool(item[1]["likes"] or item[1]["plays"]), item[1]["last_played"]), reverse=True)
        seed = next((catalog_track_by_id(track_id) for track_id, signal in preferred if (signal["likes"] or signal["plays"]) and catalog_track_by_id(track_id)), None)
    candidates = catalog_tracks(500)
    if seed:
        try: candidates.extend(await asyncio.wait_for(fetch_pool(seed), timeout=7))
        except (asyncio.TimeoutError, ValueError, TypeError): pass
        seed = catalog_track_by_id(seed["id"]) or seed
    for track_id, signal in user_profile["tracks"].items():
        if signal.get("likes") or signal.get("plays"):
            known = catalog_track_by_id(track_id)
            if known: candidates.append(known)
    # Indexed tracks from the seed artist are useful even when the provider is down.
    if seed:
        for track in candidates:
            if track["artist"]["name"].casefold() == seed["artist"]["name"].casefold(): track["related_artist"] = True
    selected = choose_tracks(seed, candidates, user_profile, account, limit, exclude)
    if record_served:
        record_exposure(account, [track["id"] for track in selected])
    features = hosted_features(seed) if seed else {}
    return {"tracks": selected, "matching": {"tempo": bool(features.get("bpm")), "energy": features.get("energy") is not None, "mood": bool(features.get("mood")), "genre": bool(genre_set(features))}, "message": "" if selected else "No more matching songs right now."}
