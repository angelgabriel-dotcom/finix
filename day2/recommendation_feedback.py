"""Explicit listener feedback, with bounded effects on generated recommendations."""
import math

def _number(value):
    if isinstance(value, bool): return None
    try:
        result = float(value)
        return result if math.isfinite(result) else None
    except (TypeError, ValueError): return None

def _text(value):
    return value.strip()[:300] if isinstance(value, str) else ""

def genres(track):
    values = track.get("genres", [])
    return {_text(value).casefold() for value in values if _text(value).casefold() not in {"", "music"}} if isinstance(values, list) else set()

def features_for(track):
    artist = track.get("artist") if isinstance(track.get("artist"), dict) else {}
    result = {"artist_name": _text(artist.get("name")).casefold(), "title": _text(track.get("title")).casefold(), "genres": sorted(genres(track)), "mood": _text(track.get("mood")).casefold()}
    for key in ("bpm", "energy"):
        value = _number(track.get(key))
        if value is not None and (0 < value <= 300 if key == "bpm" else 0 <= value <= 1): result[key] = value
    return result

def available_scopes(track):
    features = features_for(track)
    return ["track", "artist"] + (["style"] if features["genres"] or features["mood"] or "bpm" in features or "energy" in features else [])

def similarity(left, right):
    scores = []
    a, b = genres(left), genres(right)
    if a and b: scores.append(len(a & b) / min(len(a), len(b)))
    if left.get("mood") and right.get("mood"): scores.append(float(left["mood"] == right["mood"]))
    a, b = _number(left.get("bpm")), _number(right.get("bpm"))
    if a and b and a > 0 and b > 0:
        distance = min(abs(a - b * factor) / a for factor in (.5, 1, 2))
        scores.append(max(0, 1 - distance / .25))
    a, b = _number(left.get("energy")), _number(right.get("energy"))
    if a is not None and b is not None: scores.append(max(0, 1 - abs(a - b) / .35))
    return sum(scores) / len(scores) if scores else 0

def feedback_index(preferences):
    result = {"tracks": {}, "artists": {}, "styles": [], "liked_tracks": [], "hidden_songs": set()}
    for preference in preferences if isinstance(preferences, list) else []:
        if not isinstance(preference, dict) or type(preference.get("value")) is not int or preference["value"] not in {-1, 1}: continue
        features = preference.get("features") if isinstance(preference.get("features"), dict) else {}
        if preference.get("scope") == "track":
            result["tracks"][str(preference.get("target", ""))] = preference["value"]
            if preference["value"] < 0 and features.get("artist_name") and features.get("title"): result["hidden_songs"].add((features["artist_name"], features["title"]))
            if preference["value"] > 0: result["liked_tracks"].append(features)
        elif preference.get("scope") == "artist": result["artists"][str(preference.get("target", ""))] = preference["value"]
        elif preference.get("scope") == "style": result["styles"].append((preference["value"], features))
    return result

def feedback_effect(track, preferences):
    features = features_for(track)
    song = preferences["tracks"].get(str(track.get("id", "")), 0)
    artist = preferences["artists"].get(features["artist_name"], 0)
    score = song * 3 + (3 if artist > 0 else -5 if artist < 0 else 0)
    positive = song > 0 or artist > 0
    for liked in preferences["liked_tracks"]:
        if liked.get("artist_name") == features["artist_name"]: score += .5
    for value, style in preferences["styles"]:
        match = similarity(features, style)
        score += (2.5 if value > 0 else -4) * match
        positive = positive or value > 0 and match >= .5
    return {"score": max(-8, min(8, score)), "hidden": song < 0 or (features["artist_name"], features["title"]) in preferences["hidden_songs"], "positive": positive, "limit_artist": artist < 0}
