#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
#  RAYLIZIIE PANEL INSTALLER — versi RayliziieGroup
#  Terbuka & bisa diaudit: https://github.com/rayyab654/rayliziie-panel-installer
#  Tidak mengirim kata sandi/token/rahasia ke server mana pun.
#  Satu perintah:
#    bash <(curl -fsSL https://raw.githubusercontent.com/rayyab654/rayliziie-panel-installer/main/install.sh)
# ═══════════════════════════════════════════════════════════════
set -euo pipefail

REPO="rayyab654/rayliziie-panel-installer"
PORT="${PORT:-3000}"
APP_DIR="/opt/rayliziie-panel"
SERVICE="rayliziie-panel"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /tmp)"

banner() {
cat <<'EOF'
╔══════════════════════════════════════════════╗
║        👑  RAYLIZIIE PANEL INSTALLER         ║
║     Panel RayliziieGroup · aman & terbuka    ║
╚══════════════════════════════════════════════╝
EOF
}

tanya() { # tanya "pertanyaan" "default" -> jawaban di stdout
  local jawab=""
  if [ -r /dev/tty ] && [ "${RAYLIZIIE_YES:-}" != "1" ]; then
    printf '%s [%s]: ' "$1" "$2" > /dev/tty
    read -r jawab < /dev/tty || true
  fi
  echo "${jawab:-$2}"
}

ambil_sumber() {
  if [ -f "$SCRIPT_DIR/app/index.js" ]; then
    echo "$SCRIPT_DIR"
  else
    local tmp; tmp="$(mktemp -d)"
    echo "Mengunduh Rayliziie Panel dari GitHub ($REPO)..." >&2
    curl -fsSL "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" \
      | tar -xz -C "$tmp" --strip-components=1
    echo "$tmp"
  fi
}

pasang() {
  [ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo / sebagai root." >&2; exit 1; }
  grep -qiE 'ubuntu|debian' /etc/os-release 2>/dev/null \
    || { echo "Installer ini untuk Ubuntu/Debian." >&2; exit 1; }

  PORT="$(tanya 'Port panel' "$PORT")"
  echo "Memasang Rayliziie Panel di port $PORT ..."

  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
    echo "Memasang Node.js dari repo resmi distro..."
    apt-get update -y && apt-get install -y nodejs curl
  fi
  echo "Node: $(node --version)"

  local sumber; sumber="$(ambil_sumber)"
  id rayliziie >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin rayliziie
  mkdir -p "$APP_DIR/media"
  cp "$sumber/app/index.js" "$sumber/app/panel.js" "$sumber/app/package.json" "$APP_DIR/"
  cp -r "$sumber/app/aset" "$APP_DIR/"
  chown -R rayliziie:rayliziie "$APP_DIR"

  # Node bisa berupa symlink ke home pengguna (mis. nvm di boxd) yang tidak
  # bisa diakses user service. Bila begitu, salin binary-nya ke folder panel.
  local node_bin; node_bin="$(command -v node)"
  if ! sudo -u rayliziie "$node_bin" --version >/dev/null 2>&1; then
    echo "Node di $node_bin tidak bisa diakses user service, menyalin binary ke $APP_DIR/bin/node ..."
    install -d -o rayliziie -g rayliziie "$APP_DIR/bin"
    install -m 755 -o rayliziie -g rayliziie "$(readlink -f "$node_bin")" "$APP_DIR/bin/node"
    node_bin="$APP_DIR/bin/node"
  fi

  cat > "/etc/systemd/system/${SERVICE}.service" <<EOF
[Unit]
Description=Rayliziie Panel
After=network.target
[Service]
Type=simple
User=rayliziie
WorkingDirectory=$APP_DIR
Environment=PORT=$PORT
ExecStart=$node_bin index.js
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now "$SERVICE"
  sleep 2
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null; then
    echo ""
    echo "✅ Rayliziie Panel terpasang & jalan di port ${PORT}."
    echo "   Buka: http://IP-VPS:${PORT}/panel"
    echo "   Pertama kali, buat akun admin sendiri di form Buat Akun Admin."
  else
    echo "Health belum menjawab. Cek: journalctl -u ${SERVICE} -n 50" >&2; exit 1
  fi
}

hapus() {
  [ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo / sebagai root." >&2; exit 1; }
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE}.service"
  systemctl daemon-reload
  echo "Panel dihapus. Data tetap di $APP_DIR/media"
}

banner
for arg in "$@"; do
  case "$arg" in
    --port=*) PORT="${arg#--port=}" ;;
    --yes) RAYLIZIIE_YES=1 ;;
    --uninstall) hapus; exit 0 ;;
    --help|-h) echo "Pakai: bash install.sh [--port=3000] [--yes] [--uninstall]"; exit 0 ;;
  esac
done

if [ "${RAYLIZIIE_YES:-}" = "1" ] || [ ! -r /dev/tty ]; then
  pasang; exit 0
fi

echo "1) Install / Update Rayliziie Panel"
echo "2) Uninstall"
echo "3) Keluar"
PILIH="$(tanya 'Pilih menu' '1')"
case "$PILIH" in
  1) pasang ;;
  2) hapus ;;
  *) echo "Batal." ;;
esac
