# Finix

Finix is a React music player with a FastAPI backend. It provides artist discovery, email-verified accounts, lyrics, hosted HLS playback, official YouTube embeds, and Deezer previews.

## Run locally

Use Python 3.12+, Node 22.12+, and FFmpeg. From a fresh checkout:

```sh
python3 -m venv .venv
.venv/bin/pip install -r day2/requirements.txt
cp day2/.env.example day2/.env
```

Set a private `JWT_SECRET` in `day2/.env`. Configure `SENDER_EMAIL` and `SENDER_APP_PASSWORD` for email verification; configure `YOUTUBE_DATA_API_KEY` for official embeds. Process environment settings take precedence over `.env`.

Start the API:

```sh
cd day2
../.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000
```

In another terminal:

```sh
cd day2/frontend
npm ci
npm run dev
```

Open the Vite URL. Development requests use `http://localhost:8000`; `VITE_API_BASE_URL` can override it. Production builds use the same origin by default. The API serves `frontend/dist` when that directory exists.

## Playback and device controls

One audio element stays mounted across navigation. YouTube mounts inside a stable React-owned wrapper, so its iframe replacement cannot remove the application during song transitions. A shared controller owns source resolution, queue changes, pause intent, seek position, and retries. An older request cannot replace a newer song selection. The next source is prepared before queue advancement, unavailable sources can be skipped, and the queue continues into radio when Autoplay is enabled.

The Media Session API supplies title/artwork, playback state, seek position, and play/pause/previous/next/seek handlers to supported browser lock screens, notifications, and headset controls. Playback does not pause when Finix changes pages or when another browser tab becomes active. Pausing intentionally remains paused when media finishes buffering. Network recovery preserves the playback position and uses bounded retries.

Browser and OS restrictions still apply. Closing or force-stopping the browser, OS suspension, audio focus interruptions, and provider restrictions can stop a web player. YouTube embeds control their own playback and may pause in the background. This implementation does not provide native Android Auto or CarPlay applications; guaranteed background services and native car integrations require a native client and full audio sources that Finix is authorized to deliver. Deezer fallback remains a labeled 30-second preview.

Playback position, queue, and Autoplay preference are saved separately for each account in browser storage. Reloading offers a resume action instead of starting audio unexpectedly. Signed playback URLs are resolved again rather than persisted. Saved tracks and provider responses are validated before they enter the player. Source and radio lookups have bounded timeouts; browser metadata support and optional listening telemetry cannot interrupt queue advancement. Unexpected render failures offer a return-to-music action without a page refresh.

## Radio and recommendations

`POST /radio` accepts a seed track, excluded IDs, and a result limit. `GET /recommendations` returns personal picks. Both require authentication. Listening events distinguish starts, meaningful listening, short skips, completions, and saved favorites; seeking alone does not count as listening. Events are idempotent per playback session and account. Previews do not count as full-song listens.

Ranking uses known tempo, energy, mood, and genre metadata, with related artists as a fallback when features are unavailable. Known tempo differences above 18%, energy differences above 0.25, mismatched mood tags, and disjoint known genres are excluded. Half- and double-time tempos can match. Finix does not invent audio features for provider tracks.

When enough candidates exist, a batch contains roughly 40% familiar sounds and 60% fresh picks, with at most two tracks per artist in a twelve-track batch. Tracks played or recommended in the last seven days and repeatedly skipped songs are excluded. Related-artist catalogs expand the candidate pool. A limited or unavailable catalog can produce fewer results; Finix does not silently loop the original queue.

Listening signals and recommendation exposure use `FINIX_LISTENING_DB`. Events are retained for 180 days and exposure for 90 days. Accounts have separate signals. Hosted masters can supply measured tempo/loudness and verified mood/genre tags; see [HLS setup](day2/HLS.md).

## Checks

```sh
.venv/bin/python -m unittest discover -s day2/tests -v
cd day2/frontend
npm test
npm run lint
npm run build
```

Python tests copy source modules to temporary directories and use isolated databases and synthetic audio. JavaScript tests cover request races, queue/radio behavior, pause intent, session restoration, and listening measurement.

Browser checks in CI start an isolated, muted Chrome instance and run `day2/scripts/review_playback.cjs`. The script generates synthetic WAV/HLS fixtures and serves the build with byte-range support; API calls use deterministic fixtures. For local checks, build into `/tmp/finix-playback-review-dist` and start Chrome with remote debugging on port 9252, then run the script. `FINIX_REVIEW_DIST`, `FINIX_REVIEW_URL`, and `FINIX_REVIEW_PORT` configure the build directory, local server, and debugger. It tests navigation continuity, Media Session handlers, HLS playback, queue-to-radio advancement, background tab playback, genre selection, mobile overflow, and lyrics focus behavior. Additional modes `--youtube`, `--metadata`, and `--recover` cover consecutive YouTube endings and fallback, unsupported browser metadata, and UI recovery. Physical phone, headset, and car testing remains necessary for platform behavior.

## Deployment

Build from `day2/Dockerfile` and `day2/fly.toml`. The Fly volume stores accounts, search, listening signals, and local HLS packages under `/data`. The bundled synthetic HLS demo remains available from the image. Secrets and account databases are excluded from the Docker build context. No deployment is performed by the test commands.

The original command-line player is optional; install `day2/requirements-cli.txt` for its extra dependency.
