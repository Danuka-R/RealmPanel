#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# RealmPanel one-command installer for Ubuntu 24.04 (run as root):
#
#   sudo bash install.sh
#
# What it does:
#   1. Installs Docker (if missing) and Node.js 22 (if missing).
#   2. Creates a dedicated system user "realmpanel".
#   3. Copies the app to /opt/realmpanel and builds the backend + web panel.
#   4. Stores all data (database, servers, worlds, backups) in /var/lib/realmpanel.
#   5. Installs and starts the systemd service "realmpanel".
#   6. Opens the panel port (3001/tcp) and the default Minecraft port (25565)
#      in ufw when ufw is installed.
#   7. Prints the panel URL and the next steps.
#
# Optional arguments / environment variables:
#   --repo <git url>     REALMPANEL_REPO     Download the source from this git repository when the
#                                            script is not run from a checkout.
#   --branch <name>      REALMPANEL_BRANCH   Branch to download (default: main).
#   --port <number>      REALMPANEL_PORT     Panel port for a fresh install (default: 3001).
#   REALMPANEL_SYSTEM_OPS=0                  Set to 0 to disable the privileged helper (HTTPS,
#                                            firewall and one-click panel updates stay off).
#
# Safe to run again: it rebuilds the app and keeps your data and settings.
# ---------------------------------------------------------------------------
set -euo pipefail

APP_DIR="/opt/realmpanel"
DATA_DIR="/var/lib/realmpanel"
SERVICE_NAME="realmpanel"
SERVICE_USER="realmpanel"
SERVICE_GROUP="realmpanel"
PANEL_PORT="${REALMPANEL_PORT:-3001}"
REPO_URL="${REALMPANEL_REPO:-}"
BRANCH="${REALMPANEL_BRANCH:-main}"
# Privileged helper for HTTPS certificates, firewall rules and one-click panel updates.
SYSTEM_OPS="${REALMPANEL_SYSTEM_OPS:-1}"
[ "$SYSTEM_OPS" = "0" ] && SYSTEM_OPS="0" || SYSTEM_OPS="1"
SUDOERS_FILE="/etc/sudoers.d/realmpanel-net"

# --------------------------------------------------------------------------- helpers
c_reset=$'\033[0m'; c_bold=$'\033[1m'; c_green=$'\033[32m'; c_teal=$'\033[36m'; c_yellow=$'\033[33m'; c_red=$'\033[31m'
step() { printf '\n%s==> %s%s\n' "$c_teal$c_bold" "$*" "$c_reset"; }
ok()   { printf '    %s✓%s %s\n' "$c_green" "$c_reset" "$*"; }
warn() { printf '    %s!%s %s\n' "$c_yellow" "$c_reset" "$*"; }
die()  { printf '\n%sERROR:%s %s\n' "$c_red$c_bold" "$c_reset" "$*" >&2; exit 1; }

usage() {
  sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    --repo=*) REPO_URL="${1#*=}"; shift ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --branch=*) BRANCH="${1#*=}"; shift ;;
    --port) PANEL_PORT="${2:-}"; shift 2 ;;
    --port=*) PANEL_PORT="${1#*=}"; shift ;;
    -h|--help) usage ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

case "$PANEL_PORT" in
  ''|*[!0-9]*) die "The panel port must be a number between 1 and 65535 (got: $PANEL_PORT)" ;;
esac
if [ "$PANEL_PORT" -lt 1 ] || [ "$PANEL_PORT" -gt 65535 ]; then
  die "The panel port must be between 1 and 65535 (got: $PANEL_PORT)"
fi

if [ "$(id -u)" -ne 0 ]; then
  die "Please run the installer as root:  sudo bash install.sh"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP_CLONE=""
cleanup() { [ -n "$TMP_CLONE" ] && rm -rf "$TMP_CLONE"; }
trap cleanup EXIT

# --------------------------------------------------------------------------- 1. find the source
step "Locating the RealmPanel source files"
SRC=""
if [ -f "$SCRIPT_DIR/backend/package.json" ] && [ -f "$SCRIPT_DIR/web/package.json" ]; then
  SRC="$SCRIPT_DIR"
  ok "Using the files in $SRC"
elif [ -f "$APP_DIR/backend/package.json" ] && [ -f "$APP_DIR/web/package.json" ]; then
  SRC="$APP_DIR"
  ok "Using the files already installed in $SRC"
elif [ -n "$REPO_URL" ]; then
  ok "Will download the source from $REPO_URL (branch: $BRANCH)"
else
  die "No RealmPanel source files found next to this script.
Download or clone the RealmPanel project first, then run:  sudo bash install.sh
Or pass a git repository:  sudo REALMPANEL_REPO=https://example.com/your/realmpanel.git bash install.sh"
fi

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" != "ubuntu" ]; then
    warn "This installer was written for Ubuntu 24.04 (detected: ${PRETTY_NAME:-unknown}). Continuing anyway."
  elif [ "${VERSION_ID:-}" != "24.04" ]; then
    warn "This installer was tested on Ubuntu 24.04 (detected: ${PRETTY_NAME:-unknown}). Continuing anyway."
  fi
fi

# --------------------------------------------------------------------------- 2. base packages
step "Installing basic tools"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl gnupg git rsync
ok "Basic tools are ready"

# --------------------------------------------------------------------------- 3. Docker
step "Checking Docker"
if command -v docker >/dev/null 2>&1; then
  ok "Docker is already installed ($(docker --version))"
else
  echo "    Docker is not installed yet. Installing it with Docker's official install script..."
  curl -fsSL https://get.docker.com -o /tmp/realmpanel-get-docker.sh
  sh /tmp/realmpanel-get-docker.sh
  rm -f /tmp/realmpanel-get-docker.sh
  ok "Docker installed ($(docker --version))"
fi
systemctl enable --now docker >/dev/null 2>&1 || true
if docker info >/dev/null 2>&1; then
  ok "Docker is running"
else
  warn "Docker does not answer yet. Minecraft servers will not start until Docker is running (check: sudo systemctl status docker)."
fi

# --------------------------------------------------------------------------- 4. Node.js 22
step "Checking Node.js 22"
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || true; }
if [ "$(node_major)" = "22" ]; then
  ok "Node.js $(node -v) is already installed"
else
  current="$(node -v 2>/dev/null || echo 'not installed')"
  echo "    Node.js 22 is required (found: $current). Installing it from NodeSource..."
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/realmpanel-nodesource.sh
  bash /tmp/realmpanel-nodesource.sh
  apt-get install -y nodejs
  rm -f /tmp/realmpanel-nodesource.sh
  if [ "$(node_major)" != "22" ]; then
    die "Node.js 22 could not be installed (found: $(node -v 2>/dev/null || echo 'none'))."
  fi
  ok "Node.js $(node -v) installed"
fi
NODE_BIN="$(command -v node)"
[ -x "$NODE_BIN" ] || die "Could not find the node program"
ok "Using Node.js $("$NODE_BIN" -v) at $NODE_BIN"

# --------------------------------------------------------------------------- 5. download source if needed
if [ -z "$SRC" ]; then
  step "Downloading RealmPanel from $REPO_URL"
  TMP_CLONE="$(mktemp -d /tmp/realmpanel-src.XXXXXX)"
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$TMP_CLONE" || die "Could not download $REPO_URL (branch $BRANCH). Check the address and that the repository is public, or clone it yourself and run install.sh from that folder."
  [ -f "$TMP_CLONE/backend/package.json" ] && [ -f "$TMP_CLONE/web/package.json" ] || die "The downloaded repository does not look like RealmPanel (backend/web folders are missing)."
  SRC="$TMP_CLONE"
  ok "Downloaded to $TMP_CLONE"
fi

# --------------------------------------------------------------------------- 6. system user
step "Creating the dedicated system user"
if id -u "$SERVICE_USER" >/dev/null 2>&1; then
  ok "User '$SERVICE_USER' already exists"
else
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin --user-group "$SERVICE_USER"
  ok "Created user '$SERVICE_USER' (no login shell)"
fi
if getent group docker >/dev/null 2>&1; then
  usermod -aG docker "$SERVICE_USER"
  ok "User '$SERVICE_USER' may control Docker"
fi

# --------------------------------------------------------------------------- 7. copy files
step "Installing RealmPanel into $APP_DIR"
install -d -m 0755 "$APP_DIR"
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$DATA_DIR"

if [ "$SRC" != "$APP_DIR" ]; then
  rsync -a --delete \
    --exclude 'node_modules' --exclude 'data' --exclude 'dist' --exclude 'test' --exclude '*.log' \
    "$SRC/backend/" "$APP_DIR/backend/"
  rsync -a --delete --exclude 'node_modules' "$SRC/web/" "$APP_DIR/web/"
  if [ -d "$SRC/scripts" ]; then
    install -d -m 0755 "$APP_DIR/scripts"
    rsync -a --delete "$SRC/scripts/" "$APP_DIR/scripts/"
  fi
  for f in install.sh update.sh uninstall.sh README.md; do
    if [ -f "$SRC/$f" ]; then cp "$SRC/$f" "$APP_DIR/$f"; fi
  done
  chmod +x "$APP_DIR/install.sh" "$APP_DIR/update.sh" "$APP_DIR/uninstall.sh" 2>/dev/null || true
fi
ok "Files copied (your data in $DATA_DIR was not touched)"

# --------------------------------------------------------------------------- 8. build backend
step "Installing backend dependencies and building the server"
(
  cd "$APP_DIR/backend"
  if ! npm ci --no-audit --no-fund; then
    echo "    First attempt failed. Installing compiler tools in case a native module has to be built..."
    apt-get install -y --no-install-recommends build-essential python3
    npm ci --no-audit --no-fund
  fi
  rm -rf dist
  npm run build
  npm prune --omit=dev --no-audit --no-fund >/dev/null 2>&1 || true
)
[ -f "$APP_DIR/backend/dist/index.js" ] || die "The backend build did not produce dist/index.js"
ok "Backend built"

# --------------------------------------------------------------------------- 9. build web panel
step "Building the web panel"
if [ -f "$APP_DIR/web/dist/index.html" ]; then
  ok "Using the prebuilt web panel found in web/dist"
else
  (
    cd "$APP_DIR/web"
    npm ci --no-audit --no-fund
    npm run build
  )
  [ -f "$APP_DIR/web/dist/index.html" ] || die "The web panel build did not produce web/dist/index.html"
  ok "Web panel built"
fi
rm -rf "$APP_DIR/web/node_modules"
chown -R root:"$SERVICE_GROUP" "$APP_DIR"
chmod 0755 "$APP_DIR" "$APP_DIR/backend" "$APP_DIR/web"
[ -d "$APP_DIR/web/dist" ] && chmod -R a+rX "$APP_DIR/web/dist"
[ -d "$APP_DIR/backend/dist" ] && chmod -R a+rX "$APP_DIR/backend/dist"
ok "Permissions set"

# If the panel port was changed inside the panel settings earlier, that saved port wins.
SAVED_PORT="$(cd "$APP_DIR/backend" && "$NODE_BIN" -e "try{const D=require('better-sqlite3');const db=new D('${DATA_DIR}/realmpanel.db',{readonly:true});const r=db.prepare(\"SELECT value FROM settings WHERE key='panel_port'\").get();if(r&&r.value)process.stdout.write(String(r.value));}catch(e){}" 2>/dev/null || true)"
if [ -n "$SAVED_PORT" ]; then
  PANEL_PORT="$SAVED_PORT"
  ok "Found a saved panel port in your settings: $PANEL_PORT"
fi

# --------------------------------------------------------------------------- 10. privileged helper
step "Installing the RealmPanel system helper (HTTPS, firewall, panel updates)"
if [ "$SYSTEM_OPS" = "1" ] && [ -f "$APP_DIR/scripts/realmpanel-net.sh" ]; then
  chown root:root "$APP_DIR/scripts/realmpanel-net.sh"
  chmod 0755 "$APP_DIR/scripts/realmpanel-net.sh"
  cat > "$SUDOERS_FILE" <<'EOF'
# RealmPanel helper: lets the panel service manage HTTPS, firewall rules and panel updates.
Defaults:realmpanel !requiretty
realmpanel ALL=(root) NOPASSWD: /opt/realmpanel/scripts/realmpanel-net.sh
EOF
  chmod 0440 "$SUDOERS_FILE"
  if command -v visudo >/dev/null 2>&1 && ! visudo -cf "$SUDOERS_FILE" >/dev/null 2>&1; then
    rm -f "$SUDOERS_FILE"
    SYSTEM_OPS="0"
    warn "The sudoers rule could not be validated, so system operations stay disabled."
  else
    ok "Helper installed and allowed through sudo (no password needed)"
  fi
else
  rm -f "$SUDOERS_FILE"
  ok "System helper disabled (REALMPANEL_SYSTEM_OPS=0)"
fi

# --------------------------------------------------------------------------- 11. systemd service
step "Creating the systemd service"
if [ "$SYSTEM_OPS" = "1" ]; then
  # The helper runs as root through sudo, so the service keeps only the sandboxing that does not block it.
  SANDBOX_LINES="# The privileged helper (sudo) needs to write /etc and talk to systemd, so suid is allowed here.
PrivateTmp=true
ProtectKernelTunables=true
ProtectControlGroups=true
LockPersonality=true"
else
  SANDBOX_LINES="# Safety hardening: the panel may only write inside its data directory.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true"
fi
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=RealmPanel - Minecraft server control panel
Documentation=file://${APP_DIR}/README.md
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_GROUP}
SupplementaryGroups=docker
WorkingDirectory=${APP_DIR}/backend
Environment=NODE_ENV=production
Environment=REALMPANEL_DATA_DIR=${DATA_DIR}
Environment=REALMPANEL_WEB_DIST=${APP_DIR}/web/dist
Environment=REALMPANEL_PORT=${PANEL_PORT}
Environment=REALMPANEL_HOST=0.0.0.0
Environment=REALMPANEL_ALLOW_RESTART=1
Environment=REALMPANEL_SYSTEM_OPS=${SYSTEM_OPS}
Environment=REALMPANEL_REPO=${REPO_URL}
Environment=REALMPANEL_BRANCH=${BRANCH}
ExecStart=${NODE_BIN} ${APP_DIR}/backend/dist/index.js
Restart=always
RestartSec=3
TimeoutStopSec=25
KillSignal=SIGTERM
${SANDBOX_LINES}
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"
ok "Service '${SERVICE_NAME}' enabled and started"

# --------------------------------------------------------------------------- 12. wait for health
step "Waiting for RealmPanel to answer on port ${PANEL_PORT}"
HEALTH_URL="http://127.0.0.1:${PANEL_PORT}/api/health"
HEALTHY=0
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null | grep -q '"ok":true'; then
    HEALTHY=1
    break
  fi
  sleep 1
done
if [ "$HEALTHY" != "1" ]; then
  warn "RealmPanel did not answer at $HEALTH_URL within 40 seconds."
  journalctl -u "$SERVICE_NAME" -n 30 --no-pager || true
  die "The service did not start correctly. See the log above (full log: journalctl -u ${SERVICE_NAME} -f)."
fi
ok "RealmPanel is running (${HEALTH_URL})"

# --------------------------------------------------------------------------- 13. firewall (ufw)
step "Configuring the firewall (ufw)"
if command -v ufw >/dev/null 2>&1; then
  ufw allow "${PANEL_PORT}/tcp" comment 'RealmPanel web panel' >/dev/null 2>&1 || warn "Could not add the ufw rule for ${PANEL_PORT}/tcp"
  ufw allow 25565/tcp comment 'Minecraft (default port)' >/dev/null 2>&1 || warn "Could not add the ufw rule for 25565/tcp"
  ufw allow 25565/udp comment 'Minecraft (default port)' >/dev/null 2>&1 || warn "Could not add the ufw rule for 25565/udp"
  ok "ufw rules added: ${PANEL_PORT}/tcp, 25565/tcp, 25565/udp"
  warn "Extra Minecraft ports you choose later must also be opened: sudo ufw allow <port>/tcp && sudo ufw allow <port>/udp"
else
  ok "ufw is not installed, so no firewall rules were changed"
fi

# --------------------------------------------------------------------------- 14. summary
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "$IP" ] || IP="<your-server-ip>"
PUBLIC_IP="$(curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || true)"
printf '\n%s============================================================%s\n' "$c_green$c_bold" "$c_reset"
printf '%s  RealmPanel is installed and running!%s\n' "$c_green$c_bold" "$c_reset"
printf '%s============================================================%s\n\n' "$c_green$c_bold" "$c_reset"
printf '  Open the panel in your browser:\n\n'
printf '      %shttp://%s:%s%s\n' "$c_bold" "$IP" "$PANEL_PORT" "$c_reset"
if [ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" != "$IP" ]; then
  printf '      %shttp://%s:%s%s   (if this is a VPS with a public IP)\n' "$c_bold" "$PUBLIC_IP" "$PANEL_PORT" "$c_reset"
fi
cat <<EOF

  Next steps
  ----------
  1. Open the address above. On first start the panel asks you to create the
     administrator account - there is no default password.
  2. Create your first Minecraft server with "Create server" in the panel.
  3. Make sure your cloud provider's firewall (security group) also allows
     TCP ${PANEL_PORT} and the Minecraft port (TCP + UDP, default 25565).
  4. Install the Android app with the Expo/EAS steps in README.md. In the app,
     type this panel's address as the server address.

  Useful commands
  ---------------
  Service status   : sudo systemctl status ${SERVICE_NAME}
  Live log         : sudo journalctl -u ${SERVICE_NAME} -f
  Restart          : sudo systemctl restart ${SERVICE_NAME}
  Update (keeps data): sudo bash ${APP_DIR}/update.sh
  Uninstall        : sudo bash ${APP_DIR}/uninstall.sh

  Data folder      : ${DATA_DIR}   (database, worlds, backups)
  Program folder   : ${APP_DIR}

EOF
