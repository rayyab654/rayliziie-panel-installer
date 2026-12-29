#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════
#  RAYLIZIIE PANEL INSTALLER — versi RayliziieGroup
#  Terbuka & bisa diaudit: https://github.com/rayyab654/rayliziie-panel-installer
#  Tidak mengirim kata sandi/token/rahasia ke server mana pun.
#  Satu perintah:
#    bash <(curl -fsSL https://raw.githubusercontent.com/rayyab654/rayliziie-panel-installer/main/install.sh)
#  Lihat tampilannya saja tanpa memasang:  bash install.sh --demo
# ═══════════════════════════════════════════════════════════════
set -euo pipefail

REPO="rayyab654/rayliziie-panel-installer"
PORT="${PORT:-3000}"
APP_DIR="/opt/rayliziie-panel"
SERVICE="rayliziie-panel"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /tmp)"
DEMO=0
LEBAR=58

# ── Warna: mati otomatis bila NO_COLOR / bukan terminal ────────
WARNA=0
if [ -z "${NO_COLOR:-}" ] && { [ -t 1 ] || [ "${RAYLIZIIE_WARNA:-}" = "1" ]; }; then
  WARNA=1
fi
RST=""; BOLD=""; DIM=""
if [ "$WARNA" = "1" ]; then RST=$'\033[0m'; BOLD=$'\033[1m'; DIM=$'\033[2m'; fi

# Warna gradien ungu → emas → biru di posisi i dari n (truecolor).
warna_gradien() { # warna_gradien i n
  local i="$1" n="$2" r g b t
  [ "$n" -lt 2 ] && n=2
  t=$((i * 100 / (n - 1)))
  if [ "$t" -lt 50 ]; then          # ungu (168,85,247) → emas (245,197,66)
    r=$((168 + 77 * t / 50)); g=$((85 + 112 * t / 50)); b=$((247 - 181 * t / 50))
  else                              # emas → biru (56,150,248)
    t=$((t - 50)); r=$((245 - 189 * t / 50)); g=$((197 - 47 * t / 50)); b=$((66 + 182 * t / 50))
  fi
  printf '\033[38;2;%d;%d;%dm' "$r" "$g" "$b"
}

# Teks gradien per karakter. Hanya untuk teks ASCII: substring bash
# memotong per byte di locale C, jadi karakter multibyte tidak aman di sini.
gradien() {
  local teks="$1"
  if [ "$WARNA" != "1" ]; then printf '%s' "$teks"; return; fi
  local i
  for ((i = 0; i < ${#teks}; i++)); do
    warna_gradien "$i" "${#teks}"
    printf '%s' "${teks:i:1}"
  done
  printf '%s' "$RST"
}

garis() { # garis [lebar] — garis ─ gradien, digambar per sel
  local w="${1:-$LEBAR}" i
  if [ "$WARNA" != "1" ]; then
    for ((i = 0; i < w; i++)); do printf '─'; done; echo; return
  fi
  for ((i = 0; i < w; i++)); do warna_gradien "$i" "$w"; printf '─'; done
  printf '%s\n' "$RST"
}

kotak_atas() { printf '╭'; garis $((LEBAR - 2)) | tr -d '\n'; printf '╮\n'; }
kotak_bawah() { printf '╰'; garis $((LEBAR - 2)) | tr -d '\n'; printf '╯\n'; }
kotak_baris() { # isi rata kiri di dalam kotak
  local isi="$1" polos panjang
  polos="$(printf '%s' "$isi" | sed $'s/\033\\[[0-9;]*m//g')"
  # Hitung codepoint, bukan byte: buang byte lanjutan UTF-8 (0x80-0xBF).
  panjang="$(printf '%s' "$polos" | tr -d '\200-\277' | wc -c)"
  local sisa=$((LEBAR - 4 - panjang))
  [ "$sisa" -lt 0 ] && sisa=0
  printf '│ %s%*s │\n' "$isi" "$sisa" ""
}

banner() {
  echo
  kotak_atas
  kotak_baris "$(gradien 'RAYLIZIIE PANEL INSTALLER')"
  kotak_baris "${DIM}Panel RayliziieGroup · aman & terbuka${RST}"
  kotak_baris "${DIM}github.com/${REPO}${RST}"
  kotak_bawah
  echo
}

# Menu pill: ◖ label ◗, yang terpilih berlatar ungu.
pill() { # pill "label" terpilih(0/1)
  if [ "$WARNA" != "1" ]; then
    [ "$2" = "1" ] && printf '  > %s\n' "$1" || printf '    %s\n' "$1"
    return
  fi
  if [ "$2" = "1" ]; then
    printf '  \033[38;2;124;58;237m◖\033[48;2;124;58;237;97;1m %s \033[0m\033[38;2;124;58;237m◗%s\n' "$1" "$RST"
  else
    printf '  \033[38;2;120;120;140m◖\033[48;2;38;38;52;37m %s \033[0m\033[38;2;38;38;52m◗%s\n' "$1" "$RST"
  fi
}

MENU_LABEL=("1  Install / Update Rayliziie Panel" "2  Uninstall" "3  Keluar")

gambar_menu() { # gambar_menu terpilih
  local i
  for i in 0 1 2; do
    [ "$i" = "$1" ] && pill "${MENU_LABEL[$i]}" 1 || pill "${MENU_LABEL[$i]}" 0
  done
  printf '  %s↑↓ / 1-3 lalu Enter%s\n' "$DIM" "$RST"
}

# Baca satu tombol dari terminal; stdin bila terminal tidak ada (demo/tes).
baca_tombol() {
  local k=""
  if [ -r /dev/tty ] && [ "$DEMO" != "1" ]; then
    IFS= read -rsn1 k < /dev/tty || true
    if [ "$k" = $'\033' ]; then
      local sisa=""; IFS= read -rsn2 -t 0.05 sisa < /dev/tty || true
      k="${k}${sisa}"
    fi
  else
    IFS= read -rsn1 k || true
    if [ "$k" = $'\033' ]; then
      local sisa=""; IFS= read -rsn2 sisa || true
      k="${k}${sisa}"
    fi
  fi
  printf '%s' "$k"
}

pilih_menu() { # hasil: nomor 1-3 di stdout
  local pilih=0 tombol pertama=1
  while true; do
    if [ "$pertama" = "1" ]; then pertama=0
    elif [ "$WARNA" = "1" ]; then printf '\033[4A' >&2; fi
    gambar_menu "$pilih" >&2
    tombol="$(baca_tombol)"
    case "$tombol" in
      $'\033[A'|k|K) pilih=$(((pilih + 2) % 3)) ;;
      $'\033[B'|j|J) pilih=$(((pilih + 1) % 3)) ;;
      1|2|3) echo "$tombol"; return ;;
      ""|$'\n'|$'\r') echo $((pilih + 1)); return ;;
      q|Q) echo 3; return ;;
    esac
  done
}

langkah() { # langkah "teks" — pill langkah berjalan
  if [ "$WARNA" = "1" ]; then
    printf '\033[38;2;56;150;248m◖\033[48;2;30;58;95;97;1m %s \033[0m\033[38;2;30;58;95m◗%s\n' "$1" "$RST"
  else
    echo "» $1"
  fi
}

sukses() {
  if [ "$WARNA" = "1" ]; then
    printf '\033[38;2;34;197;94m◖\033[48;2;22;101;52;97;1m ✓ %s \033[0m\033[38;2;22;101;52m◗%s\n' "$1" "$RST"
  else
    echo "✓ $1"
  fi
}

gagal() {
  if [ "$WARNA" = "1" ]; then
    printf '\033[38;2;248;113;113m◖\033[48;2;127;29;29;97;1m ✗ %s \033[0m\033[38;2;127;29;29m◗%s\n' "$1" "$RST" >&2
  else
    echo "✗ $1" >&2
  fi
}

# Spinner ringan selama perintah asli berjalan; output perintah ke log,
# ditampilkan hanya bila gagal. Tanpa terminal: jalan biasa.
putar() { # putar "label" perintah...
  local label="$1"; shift
  if [ "$WARNA" != "1" ]; then echo "$label ..."; "$@"; return; fi
  local log; log="$(mktemp)"
  "$@" >"$log" 2>&1 &
  local pid=$! frames='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏' i=0
  while kill -0 "$pid" 2>/dev/null; do
    printf '\r\033[38;2;245;197;66m%s%s %s' "${frames:i%10:1}" "$RST" "$label"
    i=$((i + 1)); sleep 0.1
  done
  local kode=0; wait "$pid" || kode=$?
  printf '\r\033[K'
  if [ "$kode" -ne 0 ]; then cat "$log" >&2; rm -f "$log"; return "$kode"; fi
  rm -f "$log"
  sukses "$label"
}

tanya() { # tanya "pertanyaan" "default" -> jawaban di stdout
  local jawab=""
  if [ -r /dev/tty ] && [ "${RAYLIZIIE_YES:-}" != "1" ]; then
    printf '  %s%s%s [%s]: ' "$BOLD" "$1" "$RST" "$2" > /dev/tty
    read -r jawab < /dev/tty || true
  fi
  echo "${jawab:-$2}"
}

ambil_sumber() {
  if [ -f "$SCRIPT_DIR/app/index.js" ]; then
    echo "$SCRIPT_DIR"
  else
    local tmp; tmp="$(mktemp -d)"
    langkah "Mengunduh Rayliziie Panel dari GitHub (${REPO})" >&2
    curl -fsSL "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" \
      | tar -xz -C "$tmp" --strip-components=1
    echo "$tmp"
  fi
}

pasang() {
  [ "$(id -u)" -eq 0 ] || { gagal "Jalankan dengan sudo / sebagai root."; exit 1; }
  grep -qiE 'ubuntu|debian' /etc/os-release 2>/dev/null \
    || { gagal "Installer ini untuk Ubuntu/Debian."; exit 1; }

  PORT="$(tanya 'Port panel' "$PORT")"
  langkah "Memasang Rayliziie Panel di port $PORT"

  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
    putar "Memasang Node.js dari repo resmi distro" \
      bash -c 'apt-get update -y && apt-get install -y nodejs curl'
  fi
  sukses "Node $(node --version)"

  local sumber; sumber="$(ambil_sumber)"
  id rayliziie >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin rayliziie
  mkdir -p "$APP_DIR/media"
  cp "$sumber/app/index.js" "$sumber/app/panel.js" "$sumber/app/package.json" "$APP_DIR/"
  cp -r "$sumber/app/aset" "$APP_DIR/"
  chown -R rayliziie:rayliziie "$APP_DIR"
  sukses "File panel tersalin ke $APP_DIR"

  # Node bisa berupa symlink ke home pengguna (mis. nvm di boxd) yang tidak
  # bisa diakses user service. Bila begitu, salin binary-nya ke folder panel.
  local node_bin; node_bin="$(command -v node)"
  if ! sudo -u rayliziie "$node_bin" --version >/dev/null 2>&1; then
    langkah "Node tidak bisa diakses user service, menyalin binary ke $APP_DIR/bin/node"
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
  putar "Menyalakan service ${SERVICE}" systemctl enable --now "$SERVICE"

  local coba=0
  until curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; do
    coba=$((coba + 1))
    if [ "$coba" -ge 15 ]; then
      gagal "Health belum menjawab. Cek: journalctl -u ${SERVICE} -n 50"; exit 1
    fi
    sleep 1
  done

  echo
  kotak_atas
  kotak_baris "$(gradien 'RAYLIZIIE PANEL TERPASANG')"
  kotak_baris "Buka: http://IP-VPS:${PORT}/panel"
  kotak_baris "Pertama kali, buat akun admin sendiri"
  kotak_baris "di form Buat Akun Admin."
  kotak_bawah
}

hapus() {
  [ "$(id -u)" -eq 0 ] || { gagal "Jalankan dengan sudo / sebagai root."; exit 1; }
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE}.service"
  systemctl daemon-reload
  sukses "Panel dihapus. Data tetap di $APP_DIR/media"
}

for arg in "$@"; do
  case "$arg" in
    --port=*) PORT="${arg#--port=}" ;;
    --yes) RAYLIZIIE_YES=1 ;;
    --demo) DEMO=1; [ -z "${NO_COLOR:-}" ] && WARNA=1
            [ "$WARNA" = "1" ] && { RST=$'\033[0m'; BOLD=$'\033[1m'; DIM=$'\033[2m'; } ;;
    --uninstall) banner; hapus; exit 0 ;;
    --help|-h)
      banner
      echo "Pakai: bash install.sh [--port=3000] [--yes] [--uninstall] [--demo]"
      echo "  --demo   lihat wizard saja, tidak memasang apa pun"
      exit 0 ;;
  esac
done

banner

if [ "$DEMO" = "1" ]; then
  PILIH="$(pilih_menu)"
  echo
  sukses "Mode demo: pilihan $PILIH, tidak ada yang dipasang."
  exit 0
fi

if [ "${RAYLIZIIE_YES:-}" = "1" ] || [ ! -r /dev/tty ]; then
  pasang; exit 0
fi

PILIH="$(pilih_menu)"
echo
case "$PILIH" in
  1) pasang ;;
  2) hapus ;;
  *) echo "Batal." ;;
esac
