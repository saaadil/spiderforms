#!/usr/bin/env bash
set -euo pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

cd "$(dirname "$0")/.."
docker compose down -v
docker compose up -d --wait
docker compose exec -T backend python -m app.seed_demo
