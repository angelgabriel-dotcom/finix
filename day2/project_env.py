"""Load this project's optional .env without overriding process settings."""

from __future__ import annotations

import os
from pathlib import Path


def load_project_env() -> None:
    env_file = Path(__file__).resolve().with_name(".env")
    if not env_file.is_file():
        return

    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if key:
            os.environ.setdefault(key, value.strip("\"'"))
