"""Conservative tempo and loudness features from an authorized local audio master."""
from array import array
import math
import os
from pathlib import Path
import subprocess
import sys


def analyze_audio(source: Path) -> dict:
    command = [os.environ.get("FFMPEG_BINARY", "ffmpeg"), "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", str(source), "-t", "90", "-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "pipe:1"]
    try:
        result = subprocess.run(command, check=True, capture_output=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return {}
    samples = array("f")
    samples.frombytes(result.stdout[:len(result.stdout) - len(result.stdout) % 4])
    if sys.byteorder != "little": samples.byteswap()
    if len(samples) < 8000 or any(not math.isfinite(value) for value in samples): return {}
    rms = math.sqrt(sum(value * value for value in samples) / len(samples))
    if rms < .00001: return {}
    rms_db = 20 * math.log10(rms)
    features = {"energy": round(max(0, min(1, (rms_db + 45) / 35)), 3), "rms_db": round(rms_db, 2), "feature_source": "local-master"}
    # Positive changes in the short-window amplitude envelope reveal periodic onsets.
    size = 160
    envelope = [math.sqrt(sum(value * value for value in samples[start:start + size]) / size) for start in range(0, len(samples) - size, size)]
    envelope_mean = sum(envelope) / max(1, len(envelope))
    envelope_variation = math.sqrt(sum((value - envelope_mean) ** 2 for value in envelope) / max(1, len(envelope)))
    if envelope_mean <= 0 or envelope_variation / envelope_mean < .05:
        return features
    onsets = [max(0, current - previous) for previous, current in zip(envelope, envelope[1:])]
    if len(onsets) < 250: return features
    mean = sum(onsets) / len(onsets)
    centered = [value - mean for value in onsets]
    variance = sum(value * value for value in centered)
    if variance < 1e-8: return features
    scores = [(sum(centered[index] * centered[index - lag] for index in range(lag, len(centered))) / variance, lag) for lag in range(17, 51)]
    confidence, lag = max(scores)
    # Abstain for speech, steady tones, ambient audio, and uncertain beat estimates.
    if confidence >= .35:
        features.update(bpm=round(3000 / lag, 1), tempo_confidence=round(confidence, 3))
    return features
