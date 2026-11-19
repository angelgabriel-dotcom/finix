import asyncio
import unittest
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
import test_core as core
from test_core import main, search_index, song
import discovery

def feed(country="NG", kind="songs", ids=("101", "102")):
    return {"feed": {"id": {"label": f"https://itunes.apple.com/{country.lower()}/rss/top{kind}/limit=50/json"},
        "updated": {"label": "2026-11-19T10:00:00Z"}, "entry": [
            {"id": {"label": "https://music.apple.com/album/test/" + key, "attributes": {"im:id": key}},
             "im:name": {"label": "Song " + key}, "im:artist": {"label": "Artist " + key},
             "im:duration": {"label": "30000"}, "im:image": [{"label": "https://example.test/100x100bb.jpg"}],
             "link": [{"attributes": {"im:assetType": "preview", "href": "https://audio-ssl.itunes.apple.com/test.m4a"}}]}
            for key in ids]}}

class DiscoveryTests(unittest.TestCase):
    tearDown = core.CoreTests.tearDown

    def setUp(self):
        core.CoreTests.setUp(self)
        discovery._cache.clear()
        discovery._inflight.clear()

    def test_country_mismatch_rejected_and_preview_is_not_song_duration(self):
        with self.assertRaises(ValueError): discovery.parse_apple_feed(feed("US"), "NG", "songs")
        result = discovery.parse_apple_feed(feed(), "NG", "songs")
        self.assertEqual(result["entries"][0]["duration"], 0)
        self.assertEqual(result["entries"][0]["rank"], 1)
        self.assertEqual(result["source"], "iTunes top songs")
        self.assertEqual(main._preview_source(result["entries"][0])["type"], "preview")

    def test_all_countries_selectable_and_unknown_country_rejected(self):
        self.assertEqual(len(discovery.COUNTRY_NAMES), 250)
        self.assertEqual(discovery.country_code("ng"), "NG")
        with self.assertRaises(ValueError): discovery.country_code("ZZ")

    def test_country_genre_feeds_are_used_for_both_charts(self):
        mocked = AsyncMock(side_effect=[feed(kind="songs"), feed(kind="albums")])
        with patch.object(discovery, "_json", mocked):
            result = asyncio.run(discovery.charts_for("NG", "Pop"))
        urls = [call.args[1] for call in mocked.await_args_list]
        self.assertEqual(set(urls), {"https://itunes.apple.com/ng/rss/topsongs/limit=50/genre=14/json", "https://itunes.apple.com/ng/rss/topalbums/limit=50/genre=14/json"})
        self.assertEqual(result["genre"], "Pop")
        self.assertEqual(result["albums"]["entries"][0]["id"], "apple_album_101")

    def test_country_album_fallback_keeps_accurate_source(self):
        with patch.object(discovery, "_json", AsyncMock(side_effect=[ValueError("offline"), feed(kind="albums")])):
            result = asyncio.run(discovery._chart("NG", "albums", "All"))
        self.assertEqual(result["source"], "iTunes top albums")

    def test_cached_rankings_survive_provider_failure_and_empty_feed(self):
        original = discovery.parse_apple_feed(feed(), "NG", "songs")
        search_index.discovery_cache_set("chart:NG:songs:All", original)
        for response in (ValueError("offline"), feed(ids=())):
            with patch.object(discovery, "_json", AsyncMock(side_effect=[response])):
                result = asyncio.run(discovery._chart("NG", "songs", "All", refresh=True))
            self.assertTrue(result["stale"])
            self.assertEqual(result["entries"], original["entries"])

    def test_unavailable_country_does_not_receive_another_country_chart(self):
        with patch.object(discovery, "_json", AsyncMock(return_value=feed("US"))):
            result = asyncio.run(discovery._chart("NG", "songs", "All"))
        self.assertEqual(result["entries"], [])
        self.assertTrue(result["error"])

    def test_movement_requires_a_comparable_source(self):
        original = discovery.parse_apple_feed(feed(ids=("102", "101")), "NG", "songs")
        search_index.discovery_cache_set("chart:NG:songs:All", original)
        with patch.object(discovery, "_json", AsyncMock(return_value=feed())):
            result = asyncio.run(discovery._chart("NG", "songs", "All", refresh=True))
        self.assertEqual(result["entries"][0]["movement"], 1)
        original["source"] = "Different provider"
        search_index.discovery_cache_set("chart:NG:songs:All", original)
        with patch.object(discovery, "_json", AsyncMock(return_value=feed())):
            result = asyncio.run(discovery._chart("NG", "songs", "All", refresh=True))
        self.assertIsNone(result["entries"][0]["movement"])

    def test_global_album_ignores_malformed_provider_ids(self):
        raw = {"title": "Album", "artist": {"id": 1, "name": "Artist"}}
        with patch.object(discovery, "_json", AsyncMock(return_value={"data": [{**raw, "id": None}, {**raw, "id": "../bad"}, {**raw, "id": 12}]})):
            result = asyncio.run(discovery._chart("GLOBAL", "albums", "All"))
        self.assertEqual([entry["id"] for entry in result["entries"]], ["12"])

    def test_album_keeps_compilation_artists_and_full_track_duration(self):
        payload = {"results": [{"wrapperType": "collection", "collectionName": "Compilation", "artistName": "Various Artists", "artistId": 1},
            {"kind": "song", "trackId": 2, "trackName": "First", "artistName": "Faouzia", "artistId": 3, "trackTimeMillis": 218000}]}
        with patch.object(discovery, "_json", AsyncMock(return_value=payload)) as mocked:
            result = asyncio.run(discovery.album_for("apple_album_1", "NG"))
        self.assertEqual(mocked.await_args.args[2]["country"], "ng")
        self.assertEqual(result["tracks"][0]["artist"]["name"], "Faouzia")
        self.assertEqual(result["tracks"][0]["duration"], 218)
        self.assertEqual(search_index.catalog_track_by_id("apple_track_2")["title"], "First")

    def test_collection_is_playable_and_retry_bypasses_cache(self):
        payloads = [{"data": [{"id": 123}]}, {"title": "Focus mix", "tracks": {"data": [song(1, "Artist")]}}]
        with patch.object(discovery, "_json", AsyncMock(side_effect=payloads)):
            result = asyncio.run(discovery.collection_for("mood", "focus", "NG"))
        self.assertEqual(result["collection"]["title"], "Focus")
        self.assertEqual(result["tracks"][0]["id"], "1")
        with patch.object(discovery, "_json", AsyncMock(side_effect=payloads)) as mocked:
            asyncio.run(discovery.collection_for("mood", "focus", "NG", refresh=True))
        self.assertEqual(mocked.await_count, 2)

    def test_browse_collections_work_when_regional_artists_are_unavailable(self):
        empty = {"entries": [], "error": "Unavailable"}
        with patch.object(discovery, "charts_for", AsyncMock(return_value={"country": "NG", "country_name": "Nigeria", "songs": empty, "albums": empty})):
            result = asyncio.run(discovery.browse_for("NG", refresh=True))
        self.assertTrue(result["collections"])
        self.assertEqual(result["artists"], [])

    def test_api_and_spa_paths_do_not_collide(self):
        client = TestClient(main.app)
        for path in ("/charts", "/browse", "/albums/apple_album_1", "/browse/mood/focus"):
            response = client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertIn("text/html", response.headers["content-type"])
        self.assertEqual(client.get("/discovery/charts?country=ZZ").status_code, 400)
        with patch.object(main, "charts_for", AsyncMock(return_value={"country": "NG"})):
            response = client.get("/discovery/charts?country=NG&refresh=1")
        self.assertEqual(response.json(), {"country": "NG"})

if __name__ == "__main__": unittest.main()
