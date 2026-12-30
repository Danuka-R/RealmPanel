#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# RealmPanel updater (run as root):
#
#   sudo bash update.sh
#
# Rebuilds the program from the source files next to this script (or from a git
# repository you pass in), replaces /opt/realmpanel, restarts the service and
# waits until the panel answers again.
#
# Your data in /var/lib/realmpanel (database, servers, worlds, backups, Google
# Drive connection and panel settings) is NEVER touched by this script.
#
# Optional arguments / environment variables:
#   --repo <git url>     REALMPANEL_REPO     Download the new version from this git repository.
#   --branch <name>      REALMPANEL_BRANCH   Branch to download (default: main).
#
# Run it from a RealmPanel checkout after downloading a new version:
#   cd realmpanel && sudo bash update.sh
# Or point it at the installed copy:
#   sudo REALMPANEL_REPO=https://example.com/your/realmpanel.git bash /opt/realmpanel/update.sh
# ---------------------------------------------------------------------------
set -euo pipefail

APP_DIR="/opt/realmpanel"
DATA_DIR="/var/lib/realmpanel"
SERVICE_NAME="realmpanel"
SERVICE_GROUP="realmpanel"
REPO_URL="${REALMPANEL_REPO:-}"
BRANCH="${REALMPANEL_BRANCH:-main}"

c_reset=$'\033[0m'; c_bold=$'\033[1m'; c_green=$'\033[32m'; c_teal=$'\033[36m'; c_yellow=$'\033[33m'; c_red=$'\033[31m'
step() { printf '\n%s==> %s%s\n' "$c_teal$c_bold" "$*" "$c_reset"; }
ok()   { printf '    %s✓%s %s\n' "$c_green" "$c_reset" "$*"; }
warn() { printf '    %s!%s %s\n' "$c_yellow" "$c_reset" "$*"; }
die()  { printf '\n%sERROR:%s %s\n' "$c_red$c_bold" "$c_reset" "$*" >&2; exit 1; }

usage() {
  sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    --repo=*) REPO_URL="${1#*=}"; shift ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --branch=*) BRANCH="${1#*=}"; shift ;;
    -h|--help) usage ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  die "Please run the updater as root:  sudo bash update.sh"
fi

command -v node >/dev/null 2>&1 || die "Node.js is not installed. Run install.sh first."
command -v npm >/dev/null 2>&1 || die "npm is not installed. Run install.sh first."
[ -f "/etc/systemd/system/${SERVICE_NAME}.service" ] || die "RealmPanel is not installed yet (service ${SERVICE_NAME}.service was not found). Run install.sh first."
NODE_BIN="$(command -v node)"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP_CLONE=""
cleanup() { [ -n "$TMP_CLONE" ] && rm -rf "$TMP_CLONE"; }
trap cleanup EXIT

# If this script lives in the installed copy and a repository was given, download the new version.
FORCE_CLONE=0
if [ -n "$REPO_URL" ] && [ "$SCRIPT_DIR" = "$APP_DIR" ]; then FORCE_CLONE=1; fi

step "Locating the new RealmPanel source files"
SRC=""
if [ "$FORCE_CLONE" = "0" ] && [ -f "$SCRIPT_DIR/backend/package.json" ] && [ -f "$SCRIPT_DIR/web/package.json" ]; then
  SRC="$SCRIPT_DIR"
  ok "Using the files in $SRC"
elif [ -n "$REPO_URL" ]; then
  command -v git >/dev/null 2>&1 || die "git is required to download updates (sudo apt-get install -y git)."
  ok "Downloading $REPO_URL (branch: $BRANCH)"
  TMP_CLONE="$(mktemp -d /tmp/realmpanel-update.XXXXXX)"
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$TMP_CLONE" || die "Could not download $REPO_URL (branch $BRANCH)."
  [ -f "$TMP_CLONE/backend/package.json" ] && [ -f "$TMP_CLONE/web/package.json" ] || die "The downloaded repository does not look like RealmPanel."
  SRC="$TMP_CLONE"
  ok "Downloaded to $TMP_CLONE"
else
  die "No RealmPanel source files found next to this script.
Run the updater from a checkout of the new version:  cd realmpanel && sudo bash update.sh
Or pass a git repository:  sudo REALMPANEL_REPO=https://example.com/your/realmpanel.git bash /opt/realmpanel/update.sh"
fi

step "Stopping the panel while files are replaced"
systemctl stop "$SERVICE_NAME" || true

step "Copying the new files to $APP_DIR"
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
ok "Files copied (data in $DATA_DIR was not touched)"

# --------------------------------------------------------------------------- privileged helper
# Keep the helper for HTTPS certificates, firewall rules and panel updates installed.
step "Updating the RealmPanel system helper"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
SUDOERS_FILE="/etc/sudoers.d/realmpanel-net"
if [ -f "$APP_DIR/scripts/realmpanel-net.sh" ]; then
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
    warn "The sudoers rule could not be validated, so system operations stay disabled."
  fi
  # Older units were installed with hardened sandboxing that blocks sudo; relax it once.
  if [ -f "$UNIT_FILE" ] && ! grep -q '^Environment=REALMPANEL_SYSTEM_OPS=' "$UNIT_FILE"; then
    sed -i -e '/^NoNewPrivileges=/d' -e '/^ProtectSystem=/d' -e '/^ProtectHome=/d' -e '/^RestrictSUIDSGID=/d' "$UNIT_FILE"
    sed -i '/^ExecStart=/i Environment=REALMPANEL_SYSTEM_OPS=1' "$UNIT_FILE"
  fi
  ok "System helper ready"
else
  warn "scripts/realmpanel-net.sh was not found in the new version; system operations stay unavailable"
fi

step "Installing backend dependencies and building the server"
(
  cd "$APP_DIR/backend"
  if ! npm ci --no-audit --no-fund; then
    echo "    First attempt failed. Installing compiler tools in case a native module has to be built..."
    apt-get install -y --no-install-recommends build-essential python3 || true
    npm ci --no-audit --no-fund
  fi
  rm -rf dist
  npm run build
  npm prune --omit=dev --no-audit --no-fund >/dev/null 2>&1 || true
)
[ -f "$APP_DIR/backend/dist/index.js" ] || die "The backend build did not produce dist/index.js"
ok "Backend built"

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
[ -f "$APP_DIR/scripts/realmpanel-net.sh" ] && chown root:root "$APP_DIR/scripts/realmpanel-net.sh" && chmod 0755 "$APP_DIR/scripts/realmpanel-net.sh"
[ -d "$APP_DIR/web/dist" ] && chmod -R a+rX "$APP_DIR/web/dist"
[ -d "$APP_DIR/backend/dist" ] && chmod -R a+rX "$APP_DIR/backend/dist"

# The panel port may have been changed in the panel settings; the saved port wins.
PANEL_PORT="$("$NODE_BIN" -e "try{const D=require('$APP_DIR/backend/node_modules/better-sqlite3');const db=new D('${DATA_DIR}/realmpanel.db',{readonly:true});const r=db.prepare(\"SELECT value FROM settings WHERE key='panel_port'\").get();if(r&&r.value)process.stdout.write(String(r.value));}catch(e){}" 2>/dev/null || true)"
[ -n "$PANEL_PORT" ] || PANEL_PORT="3001"

step "Starting the panel again"
systemctl daemon-reload
systemctl start "$SERVICE_NAME"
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
  die "The update did not start correctly. Your data is safe in ${DATA_DIR}. See the log above."
fi

VERSION="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null | sed -E 's/.*"version":"([^"]+)".*/\1/' || true)"
ok "RealmPanel ${VERSION:-} is running again on port ${PANEL_PORT}"
printf '\n%sUpdate finished.%s Your servers, worlds, backups and settings were kept.\n\n' "$c_green$c_bold" "$c_reset"
