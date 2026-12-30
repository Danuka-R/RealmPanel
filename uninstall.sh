#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# RealmPanel uninstaller (run as root):
#
#   sudo bash uninstall.sh
#
# Removes the RealmPanel service and program files (/opt/realmpanel).
# Before touching your data it ASKS whether to also delete /var/lib/realmpanel,
# which holds the panel database, every Minecraft server folder, worlds,
# backups and the saved Google Drive connection.
#
# By default your data is KEPT, so you can install RealmPanel again later and
# find everything where you left it.
#
# Options (for unattended use):
#   --keep-data      Keep /var/lib/realmpanel without asking (default when no terminal is attached).
#   --delete-data    Delete /var/lib/realmpanel and RealmPanel's Docker containers WITHOUT asking.
#   --help           Show this help.
#
# The firewall rules added by install.sh (3001/tcp, 25565/tcp, 25565/udp) are
# left untouched; remove them yourself with: sudo ufw delete allow 3001/tcp  (etc.)
# ---------------------------------------------------------------------------
set -euo pipefail

APP_DIR="/opt/realmpanel"
DATA_DIR="/var/lib/realmpanel"
SERVICE_NAME="realmpanel"
SERVICE_USER="realmpanel"
SERVICE_GROUP="realmpanel"
DELETE_DATA=""

c_reset=$'\033[0m'; c_bold=$'\033[1m'; c_green=$'\033[32m'; c_teal=$'\033[36m'; c_yellow=$'\033[33m'; c_red=$'\033[31m'
step() { printf '\n%s==> %s%s\n' "$c_teal$c_bold" "$*" "$c_reset"; }
ok()   { printf '    %s✓%s %s\n' "$c_green" "$c_reset" "$*"; }
warn() { printf '    %s!%s %s\n' "$c_yellow" "$c_reset" "$*"; }
die()  { printf '\n%sERROR:%s %s\n' "$c_red$c_bold" "$c_reset" "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --keep-data) DELETE_DATA="no"; shift ;;
    --delete-data) DELETE_DATA="yes"; shift ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  die "Please run the uninstaller as root:  sudo bash uninstall.sh"
fi

printf '%sRealmPanel uninstaller%s\n' "$c_bold" "$c_reset"
printf 'This will remove the RealmPanel service and the program folder %s.\n' "$APP_DIR"

# --------------------------------------------------------------------------- ask about data first
if [ -z "$DELETE_DATA" ]; then
  if [ -r /dev/tty ]; then
    printf '\n%sYour data lives in %s%s\n' "$c_bold" "$DATA_DIR" "$c_reset"
    printf 'It contains the panel database, every server folder, worlds, backups and the Google Drive connection.\n'
    printf 'Type %syes%s to DELETE all of it as well, or just press Enter to KEEP your data: ' "$c_bold" "$c_reset"
    reply=""
    read -r reply < /dev/tty || reply=""
    case "$reply" in
      yes|YES|Yes) DELETE_DATA="yes" ;;
      *) DELETE_DATA="no" ;;
    esac
  else
    DELETE_DATA="no"
    warn "No terminal is attached, so the question cannot be asked. Your data will be KEPT (use --delete-data to delete it)."
  fi
fi

# --------------------------------------------------------------------------- stop service
step "Stopping and removing the service"
if systemctl stop "$SERVICE_NAME" >/dev/null 2>&1; then
  ok "Service stopped"
else
  ok "Service was not running"
fi
systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
systemctl daemon-reload >/dev/null 2>&1 || true
rm -f /etc/sudoers.d/realmpanel-net /var/log/realmpanel-update.log
ok "Service file and helper permissions removed"

# --------------------------------------------------------------------------- program files
step "Removing program files"
if [ -d "$APP_DIR" ]; then
  rm -rf "$APP_DIR"
  ok "Removed $APP_DIR"
else
  ok "$APP_DIR was already gone"
fi

# --------------------------------------------------------------------------- data
step "Handling your data in $DATA_DIR"
if [ "$DELETE_DATA" = "yes" ]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    CONTAINERS="$(docker ps -aq --filter 'label=realmpanel.managed=true' 2>/dev/null || true)"
    if [ -n "$CONTAINERS" ]; then
      # shellcheck disable=SC2086
      docker rm -f $CONTAINERS >/dev/null 2>&1 || warn "Some RealmPanel Minecraft containers could not be removed"
      ok "Removed RealmPanel's Minecraft containers"
    else
      ok "No RealmPanel Minecraft containers were running"
    fi
  fi
  if [ -d "$DATA_DIR" ]; then
    rm -rf "$DATA_DIR"
    ok "Deleted $DATA_DIR (database, servers, worlds, backups)"
  else
    ok "$DATA_DIR was already gone"
  fi
  if id -u "$SERVICE_USER" >/dev/null 2>&1; then
    userdel "$SERVICE_USER" >/dev/null 2>&1 || true
    getent group "$SERVICE_GROUP" >/dev/null 2>&1 && groupdel "$SERVICE_GROUP" >/dev/null 2>&1 || true
    ok "Removed system user '$SERVICE_USER'"
  fi
  MESSAGE="RealmPanel and all of its data were removed."
else
  ok "Kept $DATA_DIR exactly as it is"
  if id -u "$SERVICE_USER" >/dev/null 2>&1; then
    ok "Kept system user '$SERVICE_USER' (needed to read your kept data if you reinstall)"
  fi
  MESSAGE="RealmPanel was removed. Your data is still in ${DATA_DIR}.
   - Reinstall with install.sh and your servers, backups and settings come back.
   - To delete the data later:  sudo rm -rf ${DATA_DIR}"
fi

# --------------------------------------------------------------------------- summary
printf '\n%s============================================================%s\n' "$c_green$c_bold" "$c_reset"
printf '  %s\n' "$MESSAGE"
printf '%s============================================================%s\n\n' "$c_green$c_bold" "$c_reset"
cat <<EOF
  Notes
  -----
  - Docker and Node.js were left installed for other programs.
  - Firewall rules added during install were left in place. Remove them with:
      sudo ufw delete allow 3001/tcp
      sudo ufw delete allow 25565/tcp
      sudo ufw delete allow 25565/udp
  - Docker images downloaded for Minecraft servers (e.g. eclipse-temurin, paper)
    are not removed automatically. See them with: docker images

EOF
