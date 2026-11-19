"""Package an explicitly licensed local audio file as immutable HLS VOD assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from project_env import load_project_env
from audio_features import analyze_audio

load_project_env()

TRACK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
PACKAGER_VERSION = "aac-fmp4-v1"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def content_type(path: Path) -> str:
    if path.suffix == ".m3u8":
        return "application/vnd.apple.mpegurl"
    if path.name == "init.mp4":
        return "video/mp4"
    if path.suffix == ".m4s":
        return "video/iso.segment"
    return "application/octet-stream"


def validate_package(directory: Path) -> None:
    manifest = directory / "index.m3u8"
    if not manifest.is_file():
        raise RuntimeError("Generated HLS package has no manifest")
    segments = [
        line.strip()
        for line in manifest.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    if not segments or any(
        Path(segment).name != segment or "/" in segment or "\\" in segment
        for segment in segments
    ):
        raise RuntimeError("Generated manifest contains no segments or unsafe paths")
    if any(not (directory / segment).is_file() for segment in segments):
        raise RuntimeError("Generated manifest references a missing media segment")
    init_segment = directory / "init.mp4"
    if not init_segment.is_file() or init_segment.stat().st_size == 0:
        raise RuntimeError("Generated HLS package has no fMP4 initialization segment")


def upload_version(directory: Path, track_id: str, version: str) -> str:
    bucket = os.environ.get("FINIX_R2_BUCKET", "").strip()
    if not bucket:
        if os.environ.get("FINIX_HLS_PUBLIC_BASE_URL", "").strip():
            raise RuntimeError("FINIX_HLS_PUBLIC_BASE_URL requires an R2 upload bucket")
        return "local"

    endpoint = os.environ.get("FINIX_R2_ENDPOINT_URL", "").strip()
    access_key = os.environ.get("AWS_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("AWS_SECRET_ACCESS_KEY", "").strip()
    if not all((endpoint, access_key, secret_key)):
        raise RuntimeError(
            "FINIX_R2_BUCKET requires FINIX_R2_ENDPOINT_URL, "
            "AWS_ACCESS_KEY_ID, and AWS_SECRET_ACCESS_KEY"
        )
    try:
        import boto3
    except ImportError as exc:
        raise RuntimeError("Install boto3 to upload HLS output to R2") from exc

    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
    )
    for asset in sorted(directory.iterdir()):
        if not asset.is_file():
            continue
        client.upload_file(
            str(asset),
            bucket,
            f"{track_id}/{version}/{asset.name}",
            ExtraArgs={
                "ContentType": content_type(asset),
                "CacheControl": "public, max-age=31536000, immutable",
            },
        )
    return "r2"


def package_track(
    source: Path,
    track_id: str,
    rights_reference: str,
    root: Path,
    segment_seconds: float = 4.0,
    *,
    bpm: float | None = None,
    energy: float | None = None,
    mood: str = "",
    genres: list[str] | None = None,
    analyze: bool = True,
) -> dict:
    source = source.expanduser().resolve(strict=True)
    if not source.is_file():
        raise ValueError("Source must be a local audio file")
    if not TRACK_ID_RE.fullmatch(track_id):
        raise ValueError("Track ID must contain only letters, digits, '_' or '-' (max 80)")
    if track_id.casefold() in {"your_deezer_track_id", "deezer_track_id"}:
        raise ValueError("Replace the example track ID with the actual catalog track ID")
    if len(rights_reference.strip()) < 4:
        raise ValueError("Provide a license or ownership reference for this asset")
    if rights_reference.strip().casefold() in {
        "your_license_or_ownership_reference",
        "license_or_ownership_reference",
    }:
        raise ValueError("Replace the example with a real license or ownership reference")
    if not 2.0 <= segment_seconds <= 10.0:
        raise ValueError("Segment duration must be between 2 and 10 seconds")
    if bpm is not None and not 30 <= bpm <= 300:
        raise ValueError("BPM must be between 30 and 300")
    if energy is not None and not 0 <= energy <= 1:
        raise ValueError("Energy must be between 0 and 1")
    if len(mood) > 80 or any(len(genre) > 100 for genre in (genres or [])):
        raise ValueError("Mood or genre tag is too long")

    root = root.expanduser().resolve()
    track_root = root / track_id
    track_root.mkdir(parents=True, exist_ok=True)
    source_digest = sha256_file(source)
    settings = f"{PACKAGER_VERSION}|aac|128k|48000|{segment_seconds:.6g}|fmp4"
    settings_digest = hashlib.sha256(settings.encode()).hexdigest()[:8]
    version = f"{PACKAGER_VERSION}-{source_digest[:12]}-{settings_digest}"
    version_dir = track_root / version
    manifest = version_dir / "index.m3u8"

    if not manifest.is_file():
        temporary = Path(tempfile.mkdtemp(prefix=f".{version}-", dir=track_root))
        try:
            command = [
                os.environ.get("FFMPEG_BINARY", "ffmpeg"),
                "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(source), "-map", "0:a:0", "-vn",
                "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
                "-f", "hls", "-hls_time", str(segment_seconds),
                "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
                "-hls_fmp4_init_filename", "init.mp4",
                "-hls_segment_filename", str(temporary / "segment_%05d.m4s"),
                str(temporary / "index.m3u8"),
            ]
            subprocess.run(command, check=True, timeout=900)
            validate_package(temporary)

            os.replace(temporary, version_dir)
        except Exception:
            shutil.rmtree(temporary, ignore_errors=True)
            raise

    validate_package(version_dir)
    storage = upload_version(version_dir, track_id, version)
    features = analyze_audio(source) if analyze else {}
    if bpm is not None: features.update(bpm=bpm, tempo_confidence=1, tempo_source="catalog")
    if energy is not None: features["energy"] = energy
    if mood.strip(): features["mood"] = mood.strip().casefold()
    if genres: features["genres"] = [genre.strip() for genre in genres if genre.strip()][:20]
    pointer = {
        "track_id": track_id,
        "version": version,
        "source_sha256": source_digest,
        "rights_reference": rights_reference.strip(),
        "packager": PACKAGER_VERSION,
        "storage": storage,
        "segment_seconds": segment_seconds,
        "packaged_at": datetime.now(timezone.utc).isoformat(),
        "features": features,
    }
    pointer_path = track_root / "current.json"
    fd, temporary_pointer = tempfile.mkstemp(prefix=".current-", dir=track_root)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as target:
            json.dump(pointer, target, indent=2)
            target.write("\n")
        os.replace(temporary_pointer, pointer_path)
    except Exception:
        try:
            os.unlink(temporary_pointer)
        except FileNotFoundError:
            pass
        raise
    return pointer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("track_id", help="Catalog track ID used by the player")
    parser.add_argument("source", type=Path, help="Local, authorized audio master")
    parser.add_argument("--rights-reference", required=True, help="License ID, contract, or ownership record")
    parser.add_argument("--segment-seconds", type=float, default=4.0)
    parser.add_argument("--bpm", type=float, help="Verified catalog tempo; overrides the measured estimate")
    parser.add_argument("--energy", type=float, help="Catalog energy from 0 to 1; otherwise uses measured loudness")
    parser.add_argument("--mood", default="", help="Catalog mood tag, such as calm or upbeat")
    parser.add_argument("--genre", action="append", default=[], help="Catalog genre; repeat for multiple genres")
    parser.add_argument("--no-analysis", action="store_true", help="Skip local audio feature analysis")
    default_root = os.environ.get("FINIX_HLS_DIR", str(Path(__file__).with_name("media") / "hls"))
    parser.add_argument("--root", type=Path, default=Path(default_root))
    args = parser.parse_args()
    result = package_track(
        args.source, args.track_id, args.rights_reference, args.root, args.segment_seconds,
        bpm=args.bpm, energy=args.energy, mood=args.mood, genres=args.genre, analyze=not args.no_analysis,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
