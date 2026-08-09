# The container for Cloud Run. Built by `gcloud run deploy --source .`, which
# uses this file rather than buildpacks whenever it is present — which is the
# whole reason it exists: buildpacks cannot install ffmpeg.
FROM python:3.14-slim

# ffmpeg encodes the assembled episode to MP3 (45 MB of WAV becomes 8 MB).
# It is a binary, not a Python dependency, and this is the one line that
# installs it. See CLAUDE.md: pydub stays forbidden regardless.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# Copied from the official image rather than fetched by a shell installer, so
# the build has no network dependency beyond the two registries.
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app

# Dependencies before source, so editing code does not re-resolve them.
# --locked fails loudly if uv.lock disagrees with pyproject.toml, which is the
# point: the deployed dependency set is the one the tests passed against.
# --no-dev leaves pytest and httpx out of the image.
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

COPY backend/ ./backend/
COPY frontend/ ./frontend/

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONPATH="/app" \
    PYTHONUNBUFFERED=1

# One worker, deliberately: job state lives in this process's memory, so a
# second worker would answer /status for jobs it has never heard of.
# Cloud Run supplies PORT; 8080 is its default.
CMD exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1
