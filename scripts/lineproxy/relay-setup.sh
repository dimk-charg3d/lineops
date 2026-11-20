#!/usr/bin/env bash
# ==============================================================================
# Один раз настроить VPS, чтобы телефоны из любой сети доставали LineOps на ноутбуке.
# На VPS ставится только служба lineops-relay: публичный порт → обратный SSH-туннель.
# Сервер смены, узел LineProxy на VPS и их настройки не меняются. Вход только по SSH-ключу.
#
#   ./scripts/lineproxy/relay-setup.sh root@203.0.113.7 [публичный_порт=8444] [порт_туннеля=18443]
#
# Убрать: systemctl disable --now lineops-relay; rm /etc/ssh/sshd_config.d/60-lineops-keepalive.conf; rm /etc/systemd/system/lineops-relay.service; rm -r /opt/lineops-relay
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."
TARGET="${1:?укажите user@адрес VPS}"
PUBLIC="${2:-8444}"
TUNNEL="${3:-18443}"
[[ "$PUBLIC" =~ ^[0-9]+$ ]] || { echo "публичный порт должен быть числом" >&2; exit 1; }
[[ "$TUNNEL" =~ ^[0-9]+$ ]] || { echo "порт туннеля должен быть числом" >&2; exit 1; }
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15)

ssh "${SSH_OPTS[@]}" "$TARGET" 'mkdir -p /opt/lineops-relay'
scp "${SSH_OPTS[@]}" -q scripts/lineproxy/tcp-forward.mjs "$TARGET:/opt/lineops-relay/tcp-forward.mjs"
ssh "${SSH_OPTS[@]}" "$TARGET" "PUBLIC=$PUBLIC TUNNEL=$TUNNEL bash -s" <<'REMOTE'
set -euo pipefail
NODE="$(command -v node || true)"
[ -n "$NODE" ] || NODE=/opt/lineproxy/runtime/bin/node
[ -x "$NODE" ] || { echo "на VPS нет Node.js 20+" >&2; exit 1; }
if ss -ltn "sport = :$PUBLIC" | grep -q LISTEN && ! systemctl is-active --quiet lineops-relay; then
  echo "порт $PUBLIC на VPS уже занят" >&2; exit 1
fi
cat >/etc/systemd/system/lineops-relay.service <<UNIT
[Unit]
Description=LineOps: public port to the laptop reverse tunnel
After=network.target

[Service]
ExecStart=$NODE /opt/lineops-relay/tcp-forward.mjs $PUBLIC $TUNNEL
Restart=always
RestartSec=2
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
UNIT
# sshd рвёт зависшие сессии за ~45 с: иначе после обрыва связи мёртвая сессия держит
# порт туннеля, и ноутбук не может подключиться заново («remote port forwarding failed»)
if [ -d /etc/ssh/sshd_config.d ] && grep -q '^Include /etc/ssh/sshd_config.d' /etc/ssh/sshd_config; then
  printf '%s\n' '# LineOps: free the reverse tunnel port after a dead session' 'ClientAliveInterval 15' 'ClientAliveCountMax 3' \
    >/etc/ssh/sshd_config.d/60-lineops-keepalive.conf
  if sshd -t; then systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
  else rm -f /etc/ssh/sshd_config.d/60-lineops-keepalive.conf; echo "sshd: keepalive не применён" >&2; fi
else
  echo "sshd: нет sshd_config.d, добавьте вручную ClientAliveInterval 15 и ClientAliveCountMax 3" >&2
fi
systemctl daemon-reload
systemctl enable --now lineops-relay
systemctl restart lineops-relay
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then ufw allow "$PUBLIC/tcp" >/dev/null; echo "ufw: открыт порт $PUBLIC"; fi
systemctl is-active lineops-relay
REMOTE
echo "Готово. Запуск с ноутбука: ./LineOps.sh start --relay=$TARGET"
