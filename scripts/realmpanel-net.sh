#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# RealmPanel privileged helper (runs as root through a narrow sudoers rule):
#
#   sudo -n /opt/realmpanel/scripts/realmpanel-net.sh <subcommand> ...
#
# Subcommands used by the panel backend (backend/src/services/security.ts):
#
#   https-apply <caddy|nginx> <domain> <port> <email>
#       Installs Caddy or nginx + Certbot when missing, writes a reverse proxy
#       config for <domain> -> 127.0.0.1:<port> (WebSocket-capable) and obtains
#       a Let's Encrypt certificate.
#   https-remove <caddy|nginx> <domain>
#       Removes the RealmPanel-managed reverse proxy config again.
#   firewall-apply <specPath>
#       Applies the firewall rules described by a JSON FirewallSpec written by
#       the panel (<DATA_DIR>/proxy/firewall.json). Every value is validated
#       here; the rule notes written by the panel are never executed.
#   panel-update <repo> <branch>
#       Saves a rollback copy of /opt/realmpanel and starts update.sh in a
#       detached transient systemd unit (so the restart does not kill it).
#   panel-rollback
#       Restores the saved rollback copy and restarts the panel.
#
# Internal subcommands (only started by this script in a detached unit):
#   __do-update <repo> <branch>   __do-rollback
#
# Security rules for this script:
#   - every argument is validated before it is used; nothing is passed to eval
#   - fixed absolute paths, fixed systemd unit names / service names
#   - the sudoers rule only allows this exact file: /etc/sudoers.d/realmpanel-net
# ---------------------------------------------------------------------------
set -euo pipefail

PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
APP_DIR="/opt/realmpanel"
DATA_DIR="/var/lib/realmpanel"
HELPER="/opt/realmpanel/scripts/realmpanel-net.sh"
LOG_FILE="/var/log/realmpanel-update.log"
SNAPSHOT_DIR="${DATA_DIR}/.rollback/opt-realmpanel"
SERVICE_NAME="realmpanel"

log() { printf '[realmpanel-net] %s\n' "$*"; }
die() { printf '[realmpanel-net] ERROR: %s\n' "$*" >&2; exit 1; }

valid_domain() {
  local d="$1"
  [ -n "$d" ] && [ "${#d}" -le 253 ] || return 1
  [[ "$d" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]]
}
valid_port() {
  local p="$1"
  [[ "$p" =~ ^[0-9]{1,5}$ ]] || return 1
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ]
}
valid_email() {
  local e="$1"
  [ -z "$e" ] && return 0
  [ "${#e}" -le 254 ] || return 1
  [[ "$e" =~ ^[^[:space:]@]{1,64}@[^[:space:]@]{1,190}\.[A-Za-z]{2,20}$ ]]
}
valid_repo() {
  local r="$1"
  local re='^(https://|http://|git@|ssh://)[A-Za-z0-9._~:/?#@!%&()*+,;=-]+$'
  [ -n "$r" ] && [ "${#r}" -le 300 ] || return 1
  [[ "$r" != -* ]] || return 1
  [[ "$r" =~ $re ]]
}
valid_branch() {
  local b="$1"
  local re='^[A-Za-z0-9._/-]+$'
  [ -n "$b" ] && [ "${#b}" -le 100 ] || return 1
  [[ "$b" != -* ]] || return 1
  [[ "$b" != *..* ]] || return 1
  [[ "$b" =~ $re ]]
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "this helper must be run as root (through sudo)"
}

apt_install() {
  command -v apt-get >/dev/null 2>&1 || die "apt-get is required to install $1 (Ubuntu/Debian)"
  log "Installing $1 ..."
  DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || die "apt-get update failed"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null 2>&1 || die "could not install $1"
}

# --------------------------------------------------------------------------- HTTPS (Caddy / nginx + Let's Encrypt)

https_apply_caddy() {
  local domain="$1" port="$2" email="$3"
  command -v caddy >/dev/null 2>&1 || apt_install caddy
  install -d -m 0755 /etc/caddy
  local caddyfile="/etc/caddy/Caddyfile"
  if [ -f "$caddyfile" ] && ! grep -q '^# Managed by RealmPanel' "$caddyfile" 2>/dev/null; then
    cp -a "$caddyfile" "${caddyfile}.realmpanel-orig" 2>/dev/null || true
  fi
  {
    echo "# Managed by RealmPanel - changes are made in the RealmPanel panel"
    if [ -n "$email" ]; then
      echo "{"
      echo "	email $email"
      echo "}"
      echo
    fi
    echo "$domain {"
    echo "	reverse_proxy 127.0.0.1:$port"
    echo "}"
  } > "${caddyfile}.tmp"
  chmod 0644 "${caddyfile}.tmp"
  mv -f "${caddyfile}.tmp" "$caddyfile"
  systemctl enable caddy >/dev/null 2>&1 || true
  if systemctl is-active --quiet caddy; then
    systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy || die "could not reload Caddy"
  else
    systemctl start caddy || die "could not start Caddy"
  fi
  log "Caddy is serving https://$domain and forwards to 127.0.0.1:$port"
}

https_apply_nginx() {
  local domain="$1" port="$2" email="$3"
  command -v nginx >/dev/null 2>&1 || apt_install nginx
  install -d -m 0755 /etc/nginx/sites-available /etc/nginx/sites-enabled
  local conf="/etc/nginx/sites-available/realmpanel.conf"
  cat > "${conf}.tmp" <<EOF
# Managed by RealmPanel - changes are made in the RealmPanel panel
map \$http_upgrade \$realmpanel_connection_upgrade {
    default upgrade;
    ''      close;
}
server {
    listen 80;
    listen [::]:80;
    server_name $domain;
    client_max_body_size 512m;

    location / {
        proxy_pass http://127.0.0.1:$port;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$realmpanel_connection_upgrade;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
EOF
  chmod 0644 "${conf}.tmp"
  mv -f "${conf}.tmp" "$conf"
  ln -sfn "$conf" /etc/nginx/sites-enabled/realmpanel.conf
  nginx -t >/dev/null 2>&1 || die "nginx rejected the generated configuration (nginx -t)"
  systemctl enable nginx >/dev/null 2>&1 || true
  if systemctl is-active --quiet nginx; then
    systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx || die "could not reload nginx"
  else
    systemctl start nginx || die "could not start nginx"
  fi
  if ! command -v certbot >/dev/null 2>&1; then
    apt_install certbot python3-certbot-nginx
  fi
  local certbot_args=(--nginx -d "$domain" --non-interactive --agree-tos --redirect --keep-until-expiring)
  if [ -n "$email" ]; then
    certbot_args+=(-m "$email")
  else
    certbot_args+=(--register-unsafely-without-email)
  fi
  if ! certbot "${certbot_args[@]}" >/dev/null 2>&1; then
    die "certbot could not obtain a certificate for $domain (check that DNS points to this server and ports 80/443 are open)"
  fi
  nginx -t >/dev/null 2>&1 || die "nginx rejected the configuration after certbot changed it"
  systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx || true
  log "nginx with a Let's Encrypt certificate is serving https://$domain and forwards to 127.0.0.1:$port"
}

cmd_https_apply() {
  [ "$#" -eq 4 ] || die "usage: https-apply <caddy|nginx> <domain> <port> <email>"
  local kind="$1" domain="$2" port="$3" email="${4:-}"
  case "$kind" in caddy|nginx) ;; *) die "proxy kind must be caddy or nginx" ;; esac
  valid_domain "$domain" || die "invalid domain name"
  valid_port "$port" || die "invalid panel port"
  valid_email "$email" || die "invalid email address"
  if [ "$kind" = "caddy" ]; then
    https_apply_caddy "$domain" "$port" "$email"
  else
    https_apply_nginx "$domain" "$port" "$email"
  fi
}

cmd_https_remove() {
  [ "$#" -eq 2 ] || die "usage: https-remove <caddy|nginx> <domain>"
  local kind="$1" domain="$2"
  case "$kind" in caddy|nginx) ;; *) die "proxy kind must be caddy or nginx" ;; esac
  valid_domain "$domain" || die "invalid domain name"
  if [ "$kind" = "caddy" ]; then
    if [ -f /etc/caddy/Caddyfile ] && grep -q '^# Managed by RealmPanel' /etc/caddy/Caddyfile 2>/dev/null; then
      if [ -f /etc/caddy/Caddyfile.realmpanel-orig ]; then
        mv -f /etc/caddy/Caddyfile.realmpanel-orig /etc/caddy/Caddyfile
      else
        rm -f /etc/caddy/Caddyfile
      fi
    fi
    if systemctl is-active --quiet caddy 2>/dev/null; then
      systemctl reload caddy >/dev/null 2>&1 || systemctl stop caddy >/dev/null 2>&1 || true
    fi
  else
    rm -f /etc/nginx/sites-enabled/realmpanel.conf /etc/nginx/sites-available/realmpanel.conf
    if command -v nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1; then
      systemctl reload nginx >/dev/null 2>&1 || true
    fi
    if command -v certbot >/dev/null 2>&1 && [ -d "/etc/letsencrypt/live/$domain" ]; then
      certbot delete --non-interactive --cert-name "$domain" >/dev/null 2>&1 || true
    fi
  fi
  log "Removed the RealmPanel reverse proxy configuration for $domain"
}

# --------------------------------------------------------------------------- firewall

cmd_firewall_apply() {
  [ "$#" -eq 1 ] || die "usage: firewall-apply <specPath>"
  local spec="$1"
  case "$spec" in
    "${DATA_DIR}"/proxy/*.json) ;;
    *) die "the firewall spec must be a .json file inside ${DATA_DIR}/proxy" ;;
  esac
  case "$spec" in *..*) die "invalid firewall spec path" ;; esac
  [ -f "$spec" ] && [ ! -L "$spec" ] || die "firewall spec not found: $spec"
  command -v node >/dev/null 2>&1 || die "node is not installed"

  local rules_file
  rules_file="$(mktemp /run/realmpanel-firewall.XXXXXX)" || die "cannot create a temporary rules file"
  # shellcheck disable=SC2064
  trap "rm -f '$rules_file'" EXIT

  # Validate the JSON spec with Node and print: first line = backend, then "<protocol> <port>" lines.
  # Notes from the panel are ignored on purpose - only numbers and tcp/udp leave this step.
  if ! node - "$spec" > "$rules_file" <<'NODE'
const fs = require('fs');
const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const backend = String(spec.backend);
if (!['ufw', 'iptables', 'nftables'].includes(backend)) throw new Error('unsupported firewall backend');
const seen = new Set();
const lines = [];
function add(rawPort, rawProto) {
  const port = Number(rawPort);
  const proto = String(rawProto).toLowerCase();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid port in firewall spec');
  if (proto !== 'tcp' && proto !== 'udp') throw new Error('invalid protocol in firewall spec');
  const key = proto + ' ' + port;
  if (seen.has(key)) return;
  seen.add(key);
  lines.push(key);
}
add(spec.sshPort, 'tcp');
if (spec.https === true) {
  add(80, 'tcp');
  add(443, 'tcp');
} else {
  add(spec.panelPort, 'tcp');
}
for (const g of Array.isArray(spec.gamePorts) ? spec.gamePorts : []) add(g.port, g.protocol);
for (const e of Array.isArray(spec.extraPorts) ? spec.extraPorts : []) add(e.port, e.protocol);
process.stdout.write(backend + '\n' + lines.join('\n') + '\n');
NODE
  then
    die "the firewall spec is not valid"
  fi

  local backend
  backend="$(head -n 1 "$rules_file")"
  [ -n "$backend" ] || die "the firewall spec is empty"

  case "$backend" in
    ufw)
      command -v ufw >/dev/null 2>&1 || die "ufw is not installed (choose iptables or nftables instead)"
      while read -r proto port; do
        [ -n "${proto:-}" ] || continue
        ufw allow "$port/$proto" comment 'RealmPanel' >/dev/null || die "ufw allow $port/$proto failed"
      done < <(tail -n +2 "$rules_file")
      ufw --force enable >/dev/null || die "ufw --force enable failed"
      ;;
    iptables)
      command -v iptables >/dev/null 2>&1 || die "iptables is not installed"
      iptables -F INPUT || die "iptables -F INPUT failed"
      iptables -A INPUT -i lo -j ACCEPT || die "iptables rule failed"
      iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT || die "iptables rule failed"
      iptables -A INPUT -p icmp -j ACCEPT || die "iptables rule failed"
      while read -r proto port; do
        [ -n "${proto:-}" ] || continue
        iptables -A INPUT -p "$proto" --dport "$port" -j ACCEPT || die "iptables rule failed for $port/$proto"
      done < <(tail -n +2 "$rules_file")
      iptables -P INPUT DROP || die "iptables -P INPUT DROP failed"
      if command -v netfilter-persistent >/dev/null 2>&1; then
        netfilter-persistent save >/dev/null 2>&1 || true
      elif [ -d /etc/iptables ]; then
        iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
      fi
      ;;
    nftables)
      command -v nft >/dev/null 2>&1 || die "nft is not installed"
      local nft_file
      nft_file="$(mktemp /run/realmpanel-nft.XXXXXX)" || die "cannot create a temporary nft file"
      {
        echo "table inet realmpanel {"
        echo "  chain input {"
        echo "    type filter hook input priority 0; policy drop;"
        echo '    iif "lo" accept'
        echo "    ct state established,related accept"
        echo "    ip protocol icmp accept"
        echo "    ip6 nexthdr icmpv6 accept"
        while read -r proto port; do
          [ -n "${proto:-}" ] || continue
          echo "    $proto dport $port accept"
        done < <(tail -n +2 "$rules_file")
        echo "  }"
        echo "}"
      } > "$nft_file"
      nft delete table inet realmpanel >/dev/null 2>&1 || true
      if ! nft -f "$nft_file"; then
        rm -f "$nft_file"
        die "nft could not apply the firewall ruleset"
      fi
      rm -f "$nft_file"
      ;;
    *)
      die "unsupported firewall backend: $backend"
      ;;
  esac
  log "Firewall rules applied with $backend"
}

# --------------------------------------------------------------------------- panel update / rollback

launch_detached() {
  # Runs an internal subcommand in its own transient systemd unit so the panel restart does not kill it.
  if command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    local unit="realmpanel-job-$(date +%s)-${RANDOM}"
    if systemd-run --quiet --collect --unit="$unit" --property=Type=exec \
      --property="StandardOutput=append:${LOG_FILE}" --property="StandardError=append:${LOG_FILE}" \
      /bin/bash "$HELPER" "$@" >/dev/null 2>&1; then
      return 0
    fi
  fi
  # Fallback when systemd-run is unavailable: plain background process.
  if command -v setsid >/dev/null 2>&1; then
    setsid /bin/bash "$HELPER" "$@" >>"$LOG_FILE" 2>&1 </dev/null &
  else
    nohup /bin/bash "$HELPER" "$@" >>"$LOG_FILE" 2>&1 </dev/null &
  fi
}

cmd_panel_update() {
  [ "$#" -eq 2 ] || die "usage: panel-update <repo> <branch>"
  local repo="$1" branch="$2"
  valid_repo "$repo" || die "invalid repository URL"
  valid_branch "$branch" || die "invalid branch name"
  [ -x "${APP_DIR}/update.sh" ] || die "${APP_DIR}/update.sh was not found"
  : > "$LOG_FILE" 2>/dev/null || true
  chmod 0640 "$LOG_FILE" 2>/dev/null || true
  launch_detached "__do-update" "$repo" "$branch"
  log "Update started from $repo (branch $branch). The panel restarts automatically. Progress is written to $LOG_FILE"
}

cmd_do_update() {
  [ "$#" -eq 2 ] || die "internal subcommand"
  local repo="$1" branch="$2"
  valid_repo "$repo" || die "invalid repository URL"
  valid_branch "$branch" || die "invalid branch name"
  log "=== $(date -u +%FT%TZ) updating RealmPanel from $repo ($branch) ==="

  # Keep a rollback copy of the installed program (the data folder is never part of it).
  mkdir -p "$(dirname "$SNAPSHOT_DIR")"
  rm -rf "${SNAPSHOT_DIR}.tmp"
  if ! rsync -a --delete "${APP_DIR}/" "${SNAPSHOT_DIR}.tmp/"; then
    rm -rf "${SNAPSHOT_DIR}.tmp"
    die "could not save a rollback copy; the update was cancelled so the panel stays safe"
  fi
  rm -rf "$SNAPSHOT_DIR"
  mv "${SNAPSHOT_DIR}.tmp" "$SNAPSHOT_DIR"
  log "Saved a rollback copy of the current installation"

  if ! REALMPANEL_SYSTEM_OPS=1 bash "${APP_DIR}/update.sh" --repo "$repo" --branch "$branch"; then
    log "ERROR: update failed; restoring the previous installation automatically"
    cmd_do_rollback
    die "panel update failed and was rolled back automatically (see $LOG_FILE)"
  fi
  log "=== $(date -u +%FT%TZ) update finished ==="
}

cmd_panel_rollback() {
  [ "$#" -eq 0 ] || die "usage: panel-rollback"
  [ -f "${SNAPSHOT_DIR}/backend/dist/index.js" ] || die "no rollback copy found (update the panel from the panel once first)"
  : > "$LOG_FILE" 2>/dev/null || true
  chmod 0640 "$LOG_FILE" 2>/dev/null || true
  launch_detached "__do-rollback"
  log "Rollback started. The panel restarts automatically. Progress is written to $LOG_FILE"
}

cmd_do_rollback() {
  [ "$#" -eq 0 ] || die "internal subcommand"
  log "=== $(date -u +%FT%TZ) rolling back RealmPanel ==="
  [ -f "${SNAPSHOT_DIR}/backend/dist/index.js" ] || die "no rollback copy found"
  systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
  if ! rsync -a --delete "${SNAPSHOT_DIR}/" "${APP_DIR}/"; then
    log "ERROR: could not restore the rollback copy"
    systemctl start "$SERVICE_NAME" >/dev/null 2>&1 || true
    exit 1
  fi
  chown -R root:"$SERVICE_NAME" "$APP_DIR" 2>/dev/null || true
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl start "$SERVICE_NAME" || die "could not start $SERVICE_NAME after rollback"
  log "=== $(date -u +%FT%TZ) rollback finished ==="
}

# --------------------------------------------------------------------------- main

require_root
[ "$#" -ge 1 ] || die "usage: realmpanel-net.sh <https-apply|https-remove|firewall-apply|panel-update|panel-rollback> ..."
cmd="$1"
shift
case "$cmd" in
  https-apply) cmd_https_apply "$@" ;;
  https-remove) cmd_https_remove "$@" ;;
  firewall-apply) cmd_firewall_apply "$@" ;;
  panel-update) cmd_panel_update "$@" ;;
  panel-rollback) cmd_panel_rollback "$@" ;;
  __do-update) cmd_do_update "$@" ;;
  __do-rollback) cmd_do_rollback "$@" ;;
  *) die "unknown subcommand: $cmd" ;;
esac
