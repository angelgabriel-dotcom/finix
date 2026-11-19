# HLS audio delivery

For a fresh checkout, copy `.env.example` to `.env` and set a private `JWT_SECRET`. Generate one with `python3 -c 'import secrets; print(secrets.token_urlsafe(48))'`. Leave the R2 variables empty for local HLS playback.

The player uses pre-packaged, authorized audio assets as HLS VOD. Catalog tracks without a package can use an official YouTube embed for full playback, then fall back to a clearly labeled Deezer preview when embedding is unavailable. YouTube streams directly to its own visible player; Finix does not download, convert, proxy, or upload that media. The experimental YouTube-derived progressive path remains disabled by default.

## Official full-song embeds

Enable YouTube Data API v3 in a Google Cloud project, create an API key restricted to that API, and set it as `YOUTUBE_DATA_API_KEY`. For Fly.io, store it as a secret rather than committing it:

```sh
flyctl secrets set YOUTUBE_DATA_API_KEY=<your-key> -a finix-player
```

YouTube search consumes API quota, so successful track-to-video matches are cached in the persistent Finix search database for 30 days. Missing matches are cached for six hours. The visible YouTube player, branding, ads, regional restrictions, and mobile tap-to-play behavior remain controlled by YouTube.

## Package an authorized master

Install FFmpeg on the ingest machine. Then package a local audio file with a license or ownership reference:

```sh
python3 media_ingest.py DEEZER_TRACK_ID /srv/licensed-audio/track.m4a \
  --rights-reference "catalog-license-2026-042"
```

The tool writes versioned AAC/fMP4 HLS files under `media/hls/<track-id>/<version>/`, validates the generated manifest and segments, and atomically updates `current.json` only after packaging succeeds. Four-second segments are the initial setting; tune this with measured startup and rebuffering data.

For local playback, leave `FINIX_HLS_PUBLIC_BASE_URL` unset and the API serves package files from `/hls-media/`. For Cloudflare R2 uploads, put these settings in the project `.env` file on the ingest machine, or export them in the process environment. The ingest command loads `.env` automatically; process environment values take precedence.

```text
FINIX_R2_BUCKET=finix-audio
FINIX_R2_ENDPOINT_URL=https://<account-id>.r2.cloudflarestorage.com
AWS_ACCESS_KEY_ID=<R2 access key>
AWS_SECRET_ACCESS_KEY=<R2 secret>
```

Install `boto3` before using R2. The bucket needs a custom domain and a CORS policy allowing `GET` and `HEAD` from the Finix web origins. Direct CDN URLs are public unless access controls or signed URLs are added; only package assets intended for public playback. Put the media domain in the API `.env` file or process environment; the API loads `.env` automatically and process environment values take precedence. The packager records whether each version is local or uploaded, so local packages continue to use the API route even when an R2 domain is configured:

```text
FINIX_HLS_PUBLIC_BASE_URL=https://media.example.com
```

The package version is part of every URL, so manifests, init segments, and media segments can be cached immutably. Do not place audio in this pipeline unless Finix has the rights and provider permission to store and deliver it.

## Playback and prefetch

The player asks `/resolve-track` with a catalog track ID. If a packaged asset exists, the API returns its HLS manifest. Otherwise it looks up an embeddable full song through the official YouTube Data API and returns a YouTube player source. A Deezer preview is the final fallback. Hls.js plays manifests in browsers using Media Source Extensions, with native HLS as the browser fallback.

After starting a track from an artist list, the client resolves only the next displayed track. For an HLS result it fetches the manifest, init segment, and first media segment into the browser cache. It does not download the rest of the song. The cache is capped at three source records per artist page. A future playlist queue should replace the displayed-list heuristic when queue controls are added.

## Operations

- Keep `FINIX_HLS_DIR` on persistent storage shared by the API process and the ingest process when serving locally.
- If using R2, upload completes before the package pointer is updated. The API still needs the pointer metadata and the public media domain must serve the same track/version path.
- Track `click_to_first_audio`, `manifest_ms`, `first_segment_ms`, and rebuffer ratio at p50/p95. Compare 3, 4, and 6 second segments on real mobile networks before changing the default.
- HLS does not remove source lookup latency for tracks without a packaged asset. It only makes delivery fast after a manifest is available.

## Audio features for radio

Packaging an authorized local master measures loudness and estimates tempo only when the onset envelope is clearly periodic. Steady tones, silence, and uncertain estimates have no BPM. Loudness is an energy proxy; it is not an inferred emotional mood.

Supply verified catalog features where available:

```sh
python3 media_ingest.py DEEZER_TRACK_ID /srv/licensed-audio/track.m4a \
  --rights-reference "catalog-license-2026-042" \
  --bpm 120 --energy 0.55 --mood upbeat --genre Pop
```

`--bpm` overrides the measured tempo, `--energy` overrides measured loudness energy, and `--genre` can be repeated. Mood is a catalog tag supplied by the owner. `--no-analysis` disables measurement. Features are saved with the atomic `current.json` pointer and used by radio; they do not change the immutable audio version.

Fly sets `FINIX_HLS_DIR=/data/hls` so packages and their pointers survive image replacement. Keep this directory on the same persistent volume for both ingestion and serving. R2 delivery also needs the pointer metadata on the API's persistent storage. The built-in `hls-demo-001` remains an image asset for diagnostics; it is separate from newly ingested persistent packages.
