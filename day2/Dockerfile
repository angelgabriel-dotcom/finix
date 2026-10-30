FROM node:22-bookworm-slim AS frontend-build

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DENO_INSTALL=/usr/local \
    PATH="/usr/local/bin:${PATH}"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg unzip \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://deno.land/install.sh | sh

WORKDIR /app
COPY requirements-fly.txt ./
RUN pip install --no-cache-dir -r requirements-fly.txt

COPY *.py ./
COPY --from=frontend-build /build/frontend/dist ./frontend/dist

# Include a synthetic, rights-safe HLS stream for remote delivery checks.
RUN mkdir -p /app/media/hls \
    && ffmpeg -nostdin -hide_banner -loglevel error -y \
         -f lavfi -i sine=frequency=440:duration=20 -c:a pcm_s16le /tmp/hls-demo.wav \
    && FINIX_R2_BUCKET= FINIX_HLS_PUBLIC_BASE_URL= \
         python media_ingest.py hls-demo-001 /tmp/hls-demo.wav \
           --rights-reference "self-generated synthetic test tone" --root /app/media/hls \
    && rm /tmp/hls-demo.wav

EXPOSE 8080
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--forwarded-allow-ips=*"]
