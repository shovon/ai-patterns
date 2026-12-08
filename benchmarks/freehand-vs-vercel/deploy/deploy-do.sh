#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCH_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$BENCH_DIR/../.." && pwd)"
STATE_FILE="$BENCH_DIR/.do-droplet.json"

if [[ ! -f "$STATE_FILE" ]]; then
  echo "No .do-droplet.json found. Run deploy/provision-do.sh first." >&2
  exit 1
fi

DROPLET_IP=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$STATE_FILE','utf8')).ip)")
echo "Deploying sdk-bench to root@$DROPLET_IP:/opt/sdk-bench ..."

echo "1. Building @ai-patterns packages locally..."
(cd "$REPO_ROOT" && npm run build)

echo "2. Syncing packages/ and benchmarks/freehand-vs-vercel/ to droplet..."
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude '.git' \
  "$REPO_ROOT/packages/" "root@$DROPLET_IP:/opt/sdk-bench/packages/"

rsync -az --delete \
  --exclude 'node_modules' \
  --exclude 'runs' \
  --exclude '.do-droplet.json' \
  "$BENCH_DIR/" "root@$DROPLET_IP:/opt/sdk-bench/benchmarks/freehand-vs-vercel/"

if [[ -f "$REPO_ROOT/.env" ]]; then
  echo "3. Copying .env securely (chmod 600)..."
  scp -q "$REPO_ROOT/.env" "root@$DROPLET_IP:/opt/sdk-bench/.env"
  ssh "root@$DROPLET_IP" "chmod 600 /opt/sdk-bench/.env"
fi

echo "4. Installing dependencies and building Docker desktop+terminal image on droplet..."
ssh "root@$DROPLET_IP" bash -s <<'REMOTE'
set -euo pipefail
cd /opt/sdk-bench/benchmarks/freehand-vs-vercel
npm install --no-audit --no-fund
ln -sfn /opt/sdk-bench/benchmarks/freehand-vs-vercel/node_modules /opt/sdk-bench/node_modules
npm run typecheck
docker build -t sdk-bench-env:latest ./docker
echo "Deploy complete!"
REMOTE

echo ""
echo "=== Deployed to $DROPLET_IP ==="
echo "SSH:      ssh root@$DROPLET_IP"
echo "noVNC:    ssh -L 6080:127.0.0.1:6080 root@$DROPLET_IP  (then open http://localhost:6080/vnc.html when running with --vnc)"
echo "Run all:  ssh root@$DROPLET_IP 'cd /opt/sdk-bench/benchmarks/freehand-vs-vercel && npm run bench -- --provider openai --model gpt-6-astra --suite all'"
