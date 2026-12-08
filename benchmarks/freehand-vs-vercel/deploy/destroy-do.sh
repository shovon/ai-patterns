#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCH_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_FILE="$BENCH_DIR/.do-droplet.json"

if [[ ! -f "$STATE_FILE" ]]; then
  echo "No .do-droplet.json found."
  exit 0
fi

DROPLET_ID=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$STATE_FILE','utf8')).id)")
DROPLET_IP=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$STATE_FILE','utf8')).ip)")
echo "Deleting DigitalOcean droplet id=$DROPLET_ID ip=$DROPLET_IP..."
doctl compute droplet delete -f "$DROPLET_ID"
rm -f "$STATE_FILE"
echo "Destroyed cleanly."
