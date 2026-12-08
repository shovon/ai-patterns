#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCH_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STATE_FILE="$BENCH_DIR/.do-droplet.json"

NAME="${DO_DROPLET_NAME:-sdk-bench-runner}"
REGION="${DO_REGION:-sfo3}"
SIZE="${DO_SIZE:-s-4vcpu-8gb}"
IMAGE="${DO_IMAGE:-ubuntu-24-04-x64}"
SSH_KEYS="${DO_SSH_KEYS:-}"

if [[ -z "$SSH_KEYS" ]]; then
  echo "Set DO_SSH_KEYS to a comma-separated list of DigitalOcean SSH key IDs or fingerprints." >&2
  echo "Run 'doctl compute ssh-key list' to inspect available keys." >&2
  exit 1
fi

if [[ -f "$STATE_FILE" ]]; then
  EXISTING_IP=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$STATE_FILE','utf8')).ip || '')")
  EXISTING_ID=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$STATE_FILE','utf8')).id || '')")
  if [[ -n "$EXISTING_ID" ]] && doctl compute droplet get "$EXISTING_ID" >/dev/null 2>&1; then
    echo "Droplet already exists: id=$EXISTING_ID ip=$EXISTING_IP"
    exit 0
  fi
fi

echo "Creating DigitalOcean droplet '$NAME' ($SIZE, $REGION, $IMAGE)..."
JSON_OUT=$(doctl compute droplet create "$NAME" \
  --region "$REGION" \
  --size "$SIZE" \
  --image "$IMAGE" \
  --ssh-keys "$SSH_KEYS" \
  --tag-names "sdk-bench" \
  --wait \
  --output json)

DROPLET_ID=$(echo "$JSON_OUT" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d[0].id)")
DROPLET_IP=$(echo "$JSON_OUT" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); const v4 = d[0].networks.v4.find(n => n.type === 'public'); console.log(v4.ip_address)")

node -e "require('fs').writeFileSync('$STATE_FILE', JSON.stringify({ id: '$DROPLET_ID', ip: '$DROPLET_IP', name: '$NAME', region: '$REGION', size: '$SIZE', createdAt: new Date().toISOString() }, null, 2))"
echo "Created droplet id=$DROPLET_ID ip=$DROPLET_IP"

echo "Waiting for SSH on $DROPLET_IP..."
for i in $(seq 1 40); do
  if ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 -o BatchMode=yes "root@$DROPLET_IP" "echo ready" >/dev/null 2>&1; then
    break
  fi
  sleep 3
done

echo "Installing Docker, Node 26.3.0, and uv/harbor on $DROPLET_IP..."
ssh -o StrictHostKeyChecking=accept-new "root@$DROPLET_IP" bash -s <<'REMOTE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq ca-certificates curl git jq rsync xz-utils python3 python3-pip

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

if ! node -v 2>/dev/null | grep -q '^v26\.'; then
  curl -fsSL https://nodejs.org/dist/v26.3.0/node-v26.3.0-linux-x64.tar.xz -o /tmp/node26.tar.xz
  tar -xJf /tmp/node26.tar.xz -C /usr/local --strip-components=1
  rm -f /tmp/node26.tar.xz
fi

# Install uv + harbor CLI (best-effort so Terminal-Bench runs are also ready)
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh || true
fi
export PATH="$HOME/.local/bin:$PATH"
if command -v uv >/dev/null 2>&1 && ! command -v harbor >/dev/null 2>&1; then
  uv tool install harbor || true
fi

mkdir -p /opt/sdk-bench/packages /opt/sdk-bench/benchmarks/freehand-vs-vercel
echo "Provisioned successfully: node=$(node -v) docker=$(docker --version)"
REMOTE

echo ""
echo "Droplet ready! IP: $DROPLET_IP (ID: $DROPLET_ID)"
echo "Next: run deploy-do.sh to upload the benchmark suite and build the Docker environment."
