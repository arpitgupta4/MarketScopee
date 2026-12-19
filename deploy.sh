#!/usr/bin/env bash
set -euo pipefail

# Sync MarketScope code from your Mac to an Oracle Cloud Ubuntu VM and restart systemd.
# Usage:
#   ./deploy.sh --host ubuntu@<VM_IP> [--key ~/.ssh/oracle.key] [--with-db] [--with-env] [--skip-tests]
# Or create a gitignored .deploy.env file with:
#   DEPLOY_HOST=ubuntu@<VM_IP>
#   DEPLOY_SSH_KEY=~/.ssh/oracle.key

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_DIR="${DEPLOY_REMOTE_DIR:-/opt/marketscope}"

if [[ -f "${ROOT_DIR}/.deploy.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.deploy.env"
  set +a
fi

HOST="${DEPLOY_HOST:-}"
SSH_KEY="${DEPLOY_SSH_KEY:-}"
WITH_DB=false
WITH_ENV=false
SKIP_TESTS=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --key) SSH_KEY="${2:-}"; shift 2 ;;
    --with-db) WITH_DB=true; shift ;;
    --with-env) WITH_ENV=true; shift ;;
    --skip-tests) SKIP_TESTS=true; shift ;;
    -h|--help)
      sed -n '3,11p' "$0"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$HOST" ]]; then
  echo "Error: target SSH host missing. Pass --host ubuntu@<VM_IP> or set DEPLOY_HOST in .deploy.env." >&2
  exit 1
fi

NODE_BIN="/usr/local/bin/node"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node || true)"
fi

if [[ "$SKIP_TESTS" == false ]]; then
  if [[ -z "$NODE_BIN" ]]; then
    echo "Node.js not found locally; skipping local tests (use --skip-tests to silence)." >&2
  else
    echo "==> Running local backend tests before deploy..."
    (cd "${ROOT_DIR}/backend" && "$NODE_BIN" --test test/*.test.mjs)
  fi
fi

SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15)
if [[ -n "$SSH_KEY" ]]; then
  SSH_KEY_EXPANDED="${SSH_KEY/#\~/$HOME}"
  SSH_OPTS+=(-i "$SSH_KEY_EXPANDED")
fi

RSYNC_RSH="ssh"
for opt in "${SSH_OPTS[@]}"; do
  RSYNC_RSH+=" $(printf '%q' "$opt")"
done

run_ssh() {
  ssh "${SSH_OPTS[@]}" "$HOST" "$@"
}

echo "==> Ensuring ${REMOTE_DIR} directory layout on ${HOST}..."
run_ssh "sudo mkdir -p '${REMOTE_DIR}/backend' '${REMOTE_DIR}/data' '${REMOTE_DIR}/dist' '${REMOTE_DIR}/deploy' && sudo chown -R \$(id -un):\$(id -gn) '${REMOTE_DIR}'"

echo "==> Syncing backend, frontend, and deploy files (preserving .env, node_modules, and live SQLite DB)..."
rsync -az --delete -e "$RSYNC_RSH" \
  --include='/src/***' \
  --include='/scripts/***' \
  --include='/package.json' \
  --include='/package-lock.json' \
  --include='/.env.example' \
  --exclude='*' \
  "${ROOT_DIR}/backend/" "${HOST}:${REMOTE_DIR}/backend/"

rsync -az --delete -e "$RSYNC_RSH" \
  "${ROOT_DIR}/dist/" "${HOST}:${REMOTE_DIR}/dist/"

rsync -az --delete -e "$RSYNC_RSH" \
  "${ROOT_DIR}/deploy/" "${HOST}:${REMOTE_DIR}/deploy/"

if [[ "$WITH_ENV" == true ]]; then
  if [[ ! -f "${ROOT_DIR}/backend/.env" ]]; then
    echo "Error: ${ROOT_DIR}/backend/.env not found." >&2
    exit 1
  fi
  echo "==> Uploading backend/.env (chmod 600)..."
  rsync -az -e "$RSYNC_RSH" "${ROOT_DIR}/backend/.env" "${HOST}:${REMOTE_DIR}/backend/.env"
  run_ssh "chmod 600 '${REMOTE_DIR}/backend/.env'"
fi

if [[ "$WITH_DB" == true ]]; then
  DB_SRC="${ROOT_DIR}/data/marketscope.sqlite"
  if [[ ! -f "$DB_SRC" ]]; then
    echo "Error: ${DB_SRC} not found." >&2
    exit 1
  fi
  TMP_DB="$(mktemp -t marketscope-upload.XXXXXX.sqlite)"
  trap 'rm -f "$TMP_DB"' EXIT
  if command -v sqlite3 >/dev/null 2>&1; then
    echo "==> Creating consistent local SQLite backup before upload..."
    sqlite3 "$DB_SRC" ".backup '${TMP_DB}'"
  else
    cp "$DB_SRC" "$TMP_DB"
  fi
  echo "==> Stopping remote service (if installed) and uploading SQLite DB..."
  run_ssh "if systemctl list-unit-files marketscope.service >/dev/null 2>&1; then sudo systemctl stop marketscope || true; fi; if [[ -f '${REMOTE_DIR}/data/marketscope.sqlite' ]]; then cp '${REMOTE_DIR}/data/marketscope.sqlite' '${REMOTE_DIR}/data/marketscope.sqlite.bak'; fi; rm -f '${REMOTE_DIR}/data/marketscope.sqlite-wal' '${REMOTE_DIR}/data/marketscope.sqlite-shm'"
  rsync -az --progress -e "$RSYNC_RSH" "$TMP_DB" "${HOST}:${REMOTE_DIR}/data/marketscope.sqlite"
fi

echo "==> Updating dependencies and restarting systemd service on ${HOST}..."
run_ssh "bash -s" <<EOF
set -euo pipefail
cd '${REMOTE_DIR}/backend'
if command -v npm >/dev/null 2>&1; then
  LOCK_HASH=\$(sha256sum package-lock.json | awk '{print \$1}')
  PREV_HASH=\$(cat .pkg-lock.sha256 2>/dev/null || true)
  if [[ ! -d node_modules || "\$LOCK_HASH" != "\$PREV_HASH" ]]; then
    npm ci --omit=dev
    printf '%s\n' "\$LOCK_HASH" > .pkg-lock.sha256
  fi
fi
if [[ -f /etc/systemd/system/marketscope.service ]]; then
  sudo systemctl restart marketscope
  sleep 2
  sudo systemctl is-active --quiet marketscope
  echo "MarketScope service is active on \$(hostname -f)."
else
  echo "Code synced! Run one-time VM setup next:"
  echo "  sudo bash ${REMOTE_DIR}/deploy/bootstrap-oracle.sh --with-tailscale"
fi
EOF
