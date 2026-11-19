import asyncio
import json
import math
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
import wave

_root = tempfile.TemporaryDirectory(prefix="finix-regression-")
_isolated = Path(_root.name)
for _source in Path(__file__).resolve().parents[1].glob("*.py"):
    shutil.copy2(_source, _isolated / _source.name)
os.environ.update(JWT_SECRET="isolated-test-secret-for-regression-checks", FINIX_AUTH_DB=str(_isolated / "auth.sqlite3"), FINIX_SEARCH_DB=str(_isolated / "search.sqlite3"), FINIX_LISTENING_DB=str(_isolated / "listening.sqlite3"), FINIX_HLS_DIR=str(_isolated / "hls"), FINIX_R2_BUCKET="", FINIX_HLS_PUBLIC_BASE_URL="", YOUTUBE_DATA_API_KEY="", YOUTUBE_API_KEY="", GENIUS_TOKEN="")
sys.path.insert(0, str(_isolated))
(_isolated / "frontend" / "dist").mkdir(parents=True)
(_isolated / "frontend" / "dist" / "index.html").write_text("<!doctype html><title>Finix test app</title>")
import search_index
import listening_store
import recommendations
import audio_features
import media_ingest
import main

NOW = 1800000000

def song(key, artist, **features):
    return {"id": key, "title": f"Track {key}", "duration": 200, "artist": {"id": "1", "name": artist}, **features}

class CoreTests(unittest.TestCase):
    def setUp(self):
        if search_index._db is not None: search_index._db.close()
        if listening_store._db is not None: listening_store._db.close()
        search_index._db = None
        search_index._records = None
        listening_store._db = None
        recommendations._pool_cache.clear()
        recommendations._pool_inflight.clear()
        main._discover_tracks_cache.clear()
        main._discover_tracks_cached_at.clear()
        self.data = tempfile.TemporaryDirectory(dir=_isolated)
        search_index.DB_PATH = Path(self.data.name) / "search.sqlite3"
        listening_store.DB_PATH = Path(self.data.name) / "listening.sqlite3"

    def tearDown(self):
        if search_index._db is not None: search_index._db.close(); search_index._db = None
        if listening_store._db is not None: listening_store._db.close(); listening_store._db = None
        self.data.cleanup()

    def test_search_case_and_accents(self):
        search_index.upsert_tracks([song("abba", "ABBA", title="MAMMA MIA"), song("beyonce", "Beyoncé", title="Halo")])
        self.assertEqual(search_index.search_catalog("abba")["tracks"][0]["id"], "abba")
        self.assertEqual(search_index.search_catalog("mamma mia")["tracks"][0]["id"], "abba")
        self.assertEqual(search_index.search_catalog("beyonce")["tracks"][0]["id"], "beyonce")

    def test_catalog_refresh_preserves_audio_features(self):
        search_index.upsert_tracks([song("one", "Artist", bpm=120, energy=.4, mood="calm", genres=["Pop"])])
        search_index.upsert_tracks([song("one", "Artist", image="new-art")])
        saved = search_index.catalog_track_by_id("one")
        self.assertEqual(saved["bpm"], 120)
        self.assertEqual(saved["mood"], "calm")
        self.assertEqual(saved["artist"]["id"], "1")
        self.assertEqual(search_index.search_catalog("artist")["tracks"][0]["energy"], .4)

    def test_feedback_is_persistent_and_account_specific(self):
        preference = listening_store.record_feedback("a", "track", "one", "one", -1, {"artist_name": "artist"})
        self.assertEqual(listening_store.profile("a")["feedback"][0]["value"], -1)
        self.assertEqual(listening_store.profile("b")["feedback"], [])
        listening_store._db.close(); listening_store._db = None
        self.assertEqual(listening_store.feedback_records("a")[0]["revision"], preference["revision"])

    def test_feedback_undo_cannot_overwrite_a_newer_choice(self):
        first = listening_store.record_feedback("a", "track", "one", "one", 1, {})
        latest = listening_store.record_feedback("a", "track", "one", "one", -1, {})
        with self.assertRaises(listening_store.FeedbackConflict):
            listening_store.record_feedback("a", "track", "one", "one", 0, {}, expected_revision=first["revision"])
        restored = listening_store.record_feedback("a", "track", "one", "one", 1, {}, expected_revision=latest["revision"])
        self.assertEqual(restored["previous_value"], -1)
        self.assertEqual(listening_store.feedback_records("a")[0]["value"], 1)

    def test_less_song_overrides_an_old_favorite(self):
        seed = song("seed", "Artist")
        candidates = [song("one", "Artist"), song("two", "Artist")]
        feedback = {"scope": "track", "target": "one", "value": -1, "features": {}}
        result = recommendations.choose_tracks(seed, candidates, {"tracks": {"one": {"likes": 5}}, "feedback": [feedback]}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["two"])

    def test_less_song_excludes_the_same_song_from_other_providers(self):
        original = song("apple_track_1", "Faouzia", title="UNETHICAL")
        search_index.upsert_tracks([original])
        from recommendation_feedback import features_for
        feedback = {"scope": "track", "target": original["id"], "value": -1, "features": features_for(original)}
        candidates = [song("2", "Faouzia", title="Unethical"), song("3", "Other Artist")]
        result = recommendations.choose_tracks(None, candidates, {"feedback": [feedback]}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["3"])

    def test_recent_song_is_excluded_across_provider_ids(self):
        search_index.upsert_tracks([song("apple_track_1", "Faouzia", title="UNETHICAL")])
        candidates = [song("2", "Faouzia", title="Unethical"), song("3", "Other Artist")]
        result = recommendations.choose_tracks(None, candidates, {"tracks": {"apple_track_1": {"last_played": NOW - 60}}}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["3"])

    def test_artist_feedback_preserves_variety(self):
        candidates = [song(str(index), f"Artist {index}") for index in range(15)] + [song("fav1", "Preferred"), song("fav2", "Preferred")]
        feedback = {"scope": "artist", "target": "preferred", "value": 1, "features": {}}
        result = recommendations.choose_tracks(None, candidates, {"feedback": [feedback]}, "a", limit=12, now=NOW)
        self.assertEqual(sum(track["artist"]["name"] == "Preferred" for track in result), 2)
        self.assertGreater(len({track["artist"]["name"] for track in result}), 5)
        feedback["value"] = -1
        result = recommendations.choose_tracks(None, candidates, {"feedback": [feedback]}, "a", limit=12, now=NOW)
        self.assertLessEqual(sum(track["artist"]["name"] == "Preferred" for track in result), 1)

    def test_style_feedback_uses_real_features_and_can_change_radio_direction(self):
        seed = song("seed", "Seed", genres=["Pop"], mood="calm", bpm=100)
        feedback = {"scope": "style", "target": "seed", "value": -1, "features": {"genres": ["pop"], "mood": "calm", "bpm": 100}}
        other = song("other", "Other", genres=["Rock"], mood="energetic", bpm=160)
        result = recommendations.choose_tracks(seed, [other], {"feedback": [feedback]}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["other"])

    def test_feedback_api_validates_scopes_and_private_responses(self):
        from pydantic import ValidationError
        search_index.upsert_tracks([song("one", "Artist")])
        request = main.Request({"type": "http", "client": ("127.0.0.1", 1), "headers": []})
        response = main.get_recommendation_feedback(request, "one", "a")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(json.loads(response.body)["available_scopes"], ["track", "artist"])
        with self.assertRaises(ValidationError): main.RecommendationFeedback(track_id="one", scope="artist", value=True)
        with self.assertRaises(main.HTTPException) as error:
            main.set_recommendation_feedback(main.RecommendationFeedback(track_id="one", scope="style", value=1), request, "a")
        self.assertEqual(error.exception.status_code, 422)

    def test_events_are_idempotent_and_private(self):
        event = ("a@example.test", "one", "session-one", "listen", 40, 200, "hls")
        self.assertTrue(listening_store.record_event(*event, now=NOW))
        self.assertFalse(listening_store.record_event(*event, now=NOW))
        self.assertEqual(listening_store.profile("a@example.test", now=NOW)["tracks"]["one"]["plays"], 1)
        self.assertEqual(listening_store.profile("b@example.test", now=NOW)["tracks"], {})
        with self.assertRaises(ValueError): listening_store.record_event("a@example.test", "two", "session-one", "complete", 200, 200, "hls", now=NOW)

    def test_incomplete_and_preview_events_do_not_inflate_favorites(self):
        listening_store.record_event("a", "short", "session-short", "complete", 3, 200, "hls", now=NOW)
        listening_store.record_event("a", "preview", "session-preview", "complete", 30, 30, "preview", now=NOW)
        signals = listening_store.profile("a", now=NOW)["tracks"]
        self.assertEqual(signals["short"]["plays"], 0)
        self.assertEqual(signals["preview"]["plays"], 0)

    def test_radio_rejects_known_mood_energy_and_tempo_mismatches(self):
        seed = song("seed", "Seed", bpm=120, energy=.4, mood="calm", genres=["Pop"])
        candidates = [song("match", "Other", bpm=124, energy=.5, mood="calm", genres=["Pop"]), song("tempo", "Other", bpm=170, energy=.4, mood="calm", genres=["Pop"]), song("mood", "Other", bpm=120, energy=.4, mood="intense", genres=["Pop"]), song("energy", "Other", bpm=120, energy=.95, mood="calm", genres=["Pop"]), song("genre", "Other", bpm=120, energy=.4, mood="calm", genres=["Metal"])]
        selected = recommendations.choose_tracks(seed, candidates, {}, "a", now=NOW)
        self.assertEqual([track["id"] for track in selected], ["match"])
        self.assertAlmostEqual(recommendations.tempo_distance(120, 60), 0)

    def test_balanced_mix_and_artist_diversity(self):
        candidates = [song(str(index), f"Artist {index}") for index in range(24)]
        search_index.upsert_tracks(candidates)
        signals = {str(index): {"plays": 2, "likes": 0, "skips": 0, "last_played": NOW - 10 * 86400} for index in range(10)}
        result = recommendations.choose_tracks(None, candidates, {"tracks": signals}, "listener", limit=12, now=NOW)
        self.assertEqual(len(result), 12)
        self.assertEqual(sum(track["recommendation_kind"] == "familiar" for track in result), 5)
        repeated = [song(str(index), "Only Artist") for index in range(20)]
        self.assertEqual(len(recommendations.choose_tracks(None, repeated, {}, "listener", limit=12, now=NOW)), 2)

    def test_recent_plays_exposure_and_repeated_skips_are_excluded(self):
        candidates = [song(name, name) for name in ("played", "served", "skipped", "fresh")]
        signals = {"played": {"last_played": NOW - 1, "skips": 0}, "skipped": {"last_played": NOW - 10 * 86400, "skips": 2, "plays": 0, "likes": 0}}
        result = recommendations.choose_tracks(None, candidates, {"tracks": signals, "exposure": {"served": NOW - 10}}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["fresh"])

    def test_related_artist_fallback_does_not_claim_missing_tempo(self):
        seed = song("seed", "Seed")
        result = recommendations.choose_tracks(seed, [song("related", "Related", related_artist=True), song("random", "Unrelated")], {}, "a", now=NOW)
        self.assertEqual([track["id"] for track in result], ["related"])
        self.assertEqual(result[0]["recommendation_reason"], "related artist")

    def test_radio_endpoint_delegates_account_and_exclusions(self):
        body = main.RadioRequest(seed_id="seed", exclude=["old"], limit=8)
        request = main.Request({"type": "http", "client": ("127.0.0.1", 1), "headers": []})
        with patch.object(main, "recommendations_for", new=AsyncMock(return_value={"tracks": []})) as radio:
            result = asyncio.run(main.smart_radio(body, request, "a@example.test"))
        self.assertEqual(result, {"tracks": []})
        radio.assert_awaited_once_with("a@example.test", seed_id="seed", exclude=["old"], limit=8, record_served=False)

    def test_radio_prefetch_does_not_hide_unplayed_tracks_on_retry(self):
        search_index.upsert_tracks([song("seed", "Artist"), song("next1", "Artist"), song("next2", "Artist")])
        body = main.RadioRequest(seed_id="seed", exclude=["seed"], limit=12)
        request = main.Request({"type": "http", "client": ("127.0.0.1", 1), "headers": []})
        with patch.object(recommendations, "fetch_pool", new=AsyncMock(return_value=[])):
            first = asyncio.run(main.smart_radio(body, request, "prefetch@example.test"))
            self.assertFalse(listening_store.profile("prefetch@example.test")["exposure"])
            # Existing impressions from an abandoned prefetch must not starve radio.
            listening_store.record_exposure("prefetch@example.test", [track["id"] for track in first["tracks"]])
            retry = asyncio.run(main.smart_radio(body, request, "prefetch@example.test"))
            queued = first["tracks"][0]["id"]
            excluded = asyncio.run(main.smart_radio(main.RadioRequest(seed_id="seed", exclude=["seed", queued]), request, "prefetch@example.test"))
        self.assertTrue(first["tracks"])
        self.assertEqual([track["id"] for track in retry["tracks"]], [track["id"] for track in first["tracks"]])
        self.assertNotIn(queued, [track["id"] for track in excluded["tracks"]])
        self.assertEqual(set(listening_store.profile("prefetch@example.test")["exposure"]), {track["id"] for track in first["tracks"]})

    def test_recommendation_cards_still_record_exposure(self):
        search_index.upsert_tracks([song("one", "Artist"), song("two", "Artist")])
        result = asyncio.run(recommendations.recommendations_for("cards@example.test"))
        self.assertTrue(result["tracks"])
        self.assertEqual(set(listening_store.profile("cards@example.test")["exposure"]), {track["id"] for track in result["tracks"]})

    def test_radio_fetches_seed_tempo_before_ranking(self):
        search_index.upsert_tracks([song("100", "Seed")])
        requests = []
        class Client:
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
            async def get(self, url, params=None):
                import httpx
                requests.append(url)
                path = url.removeprefix("https://api.deezer.com/")
                def raw(key, artist, bpm=0):
                    return {"id": key, "title": f"Track {key}", "duration": 200, "bpm": bpm,
                        "artist": {"id": "1" if artist == "Seed" else "2", "name": artist},
                        "album": {"genres": {"data": [{"id": 132, "name": "Pop"}]}}}
                if path == "artist/1/top": payload = {"data": [raw("101", "Seed")]}
                elif path == "artist/1/related": payload = {"data": [{"id": "2", "name": "Other"}]}
                elif path == "artist/2/top": payload = {"data": [raw("201", "Other")]}
                elif path == "track/100": payload = raw("100", "Seed", 120)
                elif path == "track/101": payload = raw("101", "Seed", 124)
                elif path == "track/201": payload = raw("201", "Other", 170)
                else: payload = {"data": []}
                return httpx.Response(200, json=payload, request=httpx.Request("GET", url))
        with patch.object(recommendations.httpx, "AsyncClient", return_value=Client()):
            result = asyncio.run(recommendations.recommendations_for("listener", seed_id="100"))
        self.assertIn("https://api.deezer.com/track/100", requests)
        self.assertTrue(result["matching"]["tempo"])
        self.assertEqual([track["id"] for track in result["tracks"]], ["101"])
        self.assertEqual(recommendations._pool_inflight, {})

    def test_genre_chart_uses_provider_genre_and_offline_fallback(self):
        request = main.Request({"type": "http", "client": ("127.0.0.1", 1), "headers": []})
        main._genre_cache = (0, [])
        requests = []
        class Client:
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
            async def get(self, url, params=None):
                import httpx
                requests.append(url)
                payload = {"data": [{"id": 87, "name": "Christian"}]} if url.endswith("/genre") else {"data": [{"id": "gospel", "title": "Gospel track", "duration": 200, "artist": {"id": 1, "name": "Artist"}}]}
                return httpx.Response(200, json=payload, request=httpx.Request("GET", url))
        with patch.object(main.httpx, "AsyncClient", return_value=Client()):
            tracks = asyncio.run(main.discover_tracks(request, "Gospel"))
        self.assertIn("https://api.deezer.com/chart/87/tracks", requests)
        self.assertEqual(tracks[0]["genre_ids"], ["87"])
        main._discover_tracks_cache.clear()
        import httpx
        class Offline(Client):
            async def get(self, url, params=None): raise httpx.ConnectError("offline")
        with patch.object(main.httpx, "AsyncClient", return_value=Offline()):
            offline = asyncio.run(main.discover_tracks(request, "Gospel"))
        self.assertEqual([track["id"] for track in offline], ["gospel"])

    def test_malformed_provider_data_is_safe(self):
        for payload in [None, [], {"title": {}, "artist": [], "album": True}, {"id": "bad", "title": "Title", "artist": {"name": {}}, "album": {"genres": {"data": [None, 1, {"name": [], "id": {}}]}}}]:
            track = recommendations.provider_track(payload)
            self.assertIsInstance(track["title"], str)
            self.assertIsInstance(track["artist"]["name"], str)
            self.assertIsInstance(track["genres"], list)
        self.assertEqual(recommendations.choose_tracks(None, [None, {"id": "bad", "title": {}, "artist": []}], {}, "audit"), [])

    def test_malformed_hls_pointer_uses_provider_fallback(self):
        root = Path(self.data.name) / "media"
        track_root = root / "owned"
        track_root.mkdir(parents=True)
        request = main.Request({"type": "http", "scheme": "https", "server": ("finix.example", 443), "path": "/resolve-track", "client": ("127.0.0.1", 1), "headers": []})
        for pointer in [[], {"version": 123}, {"version": "v1", "storage": {}}]:
            (track_root / "current.json").write_text(json.dumps(pointer))
            with patch.object(main, "HLS_ROOT", root), patch.object(main, "_youtube_embed_source", new=AsyncMock(return_value=None)), patch.object(main, "_deezer_preview_source", new=AsyncMock(return_value={"type": "preview", "url": "https://example.test/audio.mp3"})):
                result = asyncio.run(main.resolve_track(request, query="Artist Title", track_id="owned", duration=200, preview_only=False, current_user="pointer-audit"))
            self.assertEqual(result["type"], "preview")

    def test_radio_exclusions_are_bounded(self):
        from pydantic import ValidationError
        with self.assertRaises(ValidationError): main.RadioRequest(seed_id="seed", exclude=["x" * 1000])

    def test_catalog_drops_malformed_records_and_invalid_durations(self):
        count = search_index.upsert_tracks([None, {"id": "bad", "title": {}, "artist": []}, song("valid", "Artist", duration=float("inf"))])
        self.assertEqual(count, 1)
        self.assertEqual(search_index.catalog_track_by_id("valid")["duration"], 0)

    def test_event_model_rejects_invalid_values(self):
        from pydantic import ValidationError
        with self.assertRaises(ValidationError): main.ListeningEvent(track_id="one", session_id="session-one", event="listen", listened_seconds=float("nan"), duration=200, source_type="hls")
        with self.assertRaises(ValidationError): main.RadioRequest(seed_id="../private")

    def test_steady_audio_has_no_fake_tempo_and_packaging_preserves_tags(self):
        source = Path(self.data.name) / "tone.wav"
        rate = 8000
        data = bytearray()
        for index in range(rate * 6): data.extend(int(5000 * math.sin(2 * math.pi * 440 * index / rate)).to_bytes(2, "little", signed=True))
        with wave.open(str(source), "wb") as output:
            output.setnchannels(1); output.setsampwidth(2); output.setframerate(rate); output.writeframes(data)
        measured = audio_features.analyze_audio(source)
        self.assertNotIn("bpm", measured)
        self.assertTrue(0 <= measured["energy"] <= 1)
        package = media_ingest.package_track(source, "owned-tone", "self-generated test master", Path(self.data.name) / "hls", bpm=120, energy=.4, mood="calm", genres=["Pop"], analyze=False)
        self.assertEqual(package["features"]["bpm"], 120)
        self.assertEqual(package["features"]["mood"], "calm")
        self.assertTrue((Path(self.data.name) / "hls" / "owned-tone" / package["version"] / "index.m3u8").is_file())

    def test_obvious_beat_estimate_is_close_to_120(self):
        source = Path(self.data.name) / "beats.wav"
        rate = 8000
        data = bytearray()
        for index in range(rate * 12):
            phase = index % (rate // 2)
            amplitude = math.exp(-phase / 160) if phase < 800 else 0
            value = int(16000 * amplitude * math.sin(2 * math.pi * 100 * index / rate))
            data.extend(value.to_bytes(2, "little", signed=True))
        with wave.open(str(source), "wb") as output:
            output.setnchannels(1); output.setsampwidth(2); output.setframerate(rate); output.writeframes(data)
        measured = audio_features.analyze_audio(source)
        self.assertAlmostEqual(measured["bpm"], 120, delta=3)

if __name__ == "__main__": unittest.main()
