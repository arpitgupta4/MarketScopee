#!/usr/bin/env bash
set -euo pipefail

# One-time setup script to run on an Oracle Cloud Ubuntu VM (ARM Ampere or AMD Micro).
# Usage:
#   sudo bash /opt/marketscope/deploy/bootstrap-oracle.sh [--with-tailscale] [--with-caddy]

DEPLOY_USER="${SUDO_USER:-ubuntu}"
APP_DIR="/opt/marketscope"
WITH_TAILSCALE=false
WITH_CADDY=false

for arg in "$@"; do
  case "$arg" in
    --with-tailscale) WITH_TAILSCALE=true ;;
    --with-caddy) WITH_CADDY=true ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

if [[ "$EUID" -ne 0 ]]; then
  echo "Please run with sudo: sudo bash $0 $*" >&2
  exit 1
fi

echo "==> Updating apt packages and installing utilities..."
apt-get update -y
apt-get install -y curl ca-certificates gnupg rsync sqlite3

echo "==> Setting timezone to Asia/Kolkata..."
timedatectl set-timezone Asia/Kolkata || true

TOTAL_RAM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [[ "$TOTAL_RAM_MB" -lt 2048 ]] && ! swapon --show | grep -q '/swapfile'; then
  echo "==> Low RAM detected (${TOTAL_RAM_MB} MB); adding 2 GB /swapfile..."
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

NEED_NODE=true
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
  if [[ "$NODE_MAJOR" -ge 22 ]]; then
    NEED_NODE=false
    echo "==> Node.js $(node -v) already satisfies >=22."
  fi
fi

if [[ "$NEED_NODE" == true ]]; then
  echo "==> Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  echo "==> Installed Node.js $(node -v)"
fi

echo "==> Preparing ${APP_DIR} directories owned by ${DEPLOY_USER}..."
mkdir -p "${APP_DIR}/backend" "${APP_DIR}/data" "${APP_DIR}/dist" "${APP_DIR}/deploy"
chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "${APP_DIR}"

if [[ -f "${APP_DIR}/backend/package.json" ]]; then
  echo "==> Installing production npm dependencies..."
  sudo -u "${DEPLOY_USER}" bash -c "cd '${APP_DIR}/backend' && npm ci --omit=dev"
fi

if [[ ! -f "${APP_DIR}/backend/.env" && -f "${APP_DIR}/backend/.env.example" ]]; then
  cp "${APP_DIR}/backend/.env.example" "${APP_DIR}/backend/.env"
  chown "${DEPLOY_USER}:${DEPLOY_USER}" "${APP_DIR}/backend/.env"
  chmod 600 "${APP_DIR}/backend/.env"
  echo "==> Created ${APP_DIR}/backend/.env from template (fill UPSTOX_ANALYTICS_TOKEN before starting)."
fi

echo "==> Installing systemd unit (/etc/systemd/system/marketscope.service)..."
sed -e "s/^User=.*/User=${DEPLOY_USER}/" -e "s/^Group=.*/Group=${DEPLOY_USER}/" \
  "${APP_DIR}/deploy/marketscope.service" > /etc/systemd/system/marketscope.service

cat > /etc/sudoers.d/marketscope <<EOF
${DEPLOY_USER} ALL=(ALL) NOPASSWD: /bin/systemctl restart marketscope, /bin/systemctl start marketscope, /bin/systemctl stop marketscope, /bin/systemctl status marketscope, /bin/systemctl is-active marketscope, /bin/systemctl daemon-reload
EOF
chmod 440 /etc/sudoers.d/marketscope

systemctl daemon-reload
systemctl enable marketscope

if [[ "$WITH_TAILSCALE" == true ]]; then
  echo "==> Installing Tailscale (private zero-open-ports HTTPS access)..."
  curl -fsSL https://tailscale.com/install.sh | sh
  echo "    After bootstrap, run: sudo tailscale up && sudo tailscale serve --bg 8787"
fi

if [[ "$WITH_CADDY" == true ]]; then
  echo "==> Installing Caddy (HTTPS reverse proxy)..."
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.asc' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y && apt-get install -y caddy
fi

echo ""
echo "Bootstrap complete."
echo "Next steps:"
echo "  1. Edit ${APP_DIR}/backend/.env (set UPSTOX_ANALYTICS_TOKEN, and MARKETSCOPE_AUTH_PASS if exposed publicly)"
echo "  2. Start the service: sudo systemctl restart marketscope"
echo "  3. Check logs:        journalctl -u marketscope -f"
