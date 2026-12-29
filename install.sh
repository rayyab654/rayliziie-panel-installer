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
WINGS_PORT="${WINGS_PORT:-8080}"
APP_DIR="/opt/rayliziie-panel"
WINGS_DIR="/opt/rayliziie-wings"
SERVICE="rayliziie-panel"
WINGS_SERVICE="rayliziie-wings"
SALURAN="stabil (main)"
BRANCH="main"
AKSI=""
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
  kotak_baris "${DIM}Saluran: ${SALURAN}${RST}"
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

MENU_LABEL=(
  "0  Install Panel Rayliziie"
  "1  Install Wings (Node) Rayliziie"
  "2  Install Keduanya (Panel + Wings)"
  "3  Uninstall Panel / Wings"
  "4  Install Panel (canary/master)"
  "5  Install Wings (canary/master)"
  "6  Install Keduanya (canary/master)"
  "7  Uninstall (canary/master)"
  "8  Keluar"
)
JUMLAH_MENU=${#MENU_LABEL[@]}

gambar_menu() { # gambar_menu terpilih
  local i
  for ((i = 0; i < JUMLAH_MENU; i++)); do
    [ "$i" = "$1" ] && pill "${MENU_LABEL[$i]}" 1 || pill "${MENU_LABEL[$i]}" 0
  done
  printf '  %s↑↓ / 0-8 lalu Enter · q keluar%s\n' "$DIM" "$RST"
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

pilih_menu() { # hasil: nomor 0-8 di stdout
  local pilih=0 tombol pertama=1
  while true; do
    if [ "$pertama" = "1" ]; then pertama=0
    elif [ "$WARNA" = "1" ]; then printf '\033[%dA' $((JUMLAH_MENU + 1)) >&2; fi
    gambar_menu "$pilih" >&2
    tombol="$(baca_tombol)"
    case "$tombol" in
      $'\033[A'|k|K) pilih=$(((pilih + JUMLAH_MENU - 1) % JUMLAH_MENU)) ;;
      $'\033[B'|j|J) pilih=$(((pilih + 1) % JUMLAH_MENU)) ;;
      [0-8]) echo "$tombol"; return ;;
      ""|$'\n'|$'\r') echo "$pilih"; return ;;
      q|Q) echo 8; return ;;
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
    langkah "Mengunduh Rayliziie dari GitHub (${REPO}, ${SALURAN})" >&2
    if ! curl -fsSL "https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz" \
      | tar -xz -C "$tmp" --strip-components=1; then
      gagal "Branch ${BRANCH} tidak ada, memakai main."
      curl -fsSL "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" \
        | tar -xz -C "$tmp" --strip-components=1
    fi
    echo "$tmp"
  fi
}

# pasang_komponen "Nama" dir service port mode
pasang_komponen() {
  local nama="$1" dir="$2" service="$3" port="$4" mode="$5"
  [ "$(id -u)" -eq 0 ] || { gagal "Jalankan dengan sudo / sebagai root."; exit 1; }
  grep -qiE 'ubuntu|debian' /etc/os-release 2>/dev/null \
    || { gagal "Installer ini untuk Ubuntu/Debian."; exit 1; }

  port="$(tanya "Port $nama" "$port")"
  langkah "Memasang $nama (${SALURAN}) di port $port"

  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
    putar "Memasang Node.js dari repo resmi distro" \
      bash -c 'apt-get update -y && apt-get install -y nodejs curl'
  fi
  sukses "Node $(node --version)"

  local sumber; sumber="$(ambil_sumber)"
  id rayliziie >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin rayliziie
  mkdir -p "$dir/media"
  cp "$sumber/app/index.js" "$sumber/app/panel.js" "$sumber/app/package.json" "$dir/"
  cp -r "$sumber/app/aset" "$dir/"
  chown -R rayliziie:rayliziie "$dir"
  sukses "File $nama tersalin ke $dir"

  # Node bisa berupa symlink ke home pengguna (mis. nvm di boxd) yang tidak
  # bisa diakses user service. Bila begitu, salin binary-nya ke folder panel.
  local node_bin; node_bin="$(command -v node)"
  if ! sudo -u rayliziie "$node_bin" --version >/dev/null 2>&1; then
    langkah "Node tidak bisa diakses user service, menyalin binary ke $dir/bin/node"
    install -d -o rayliziie -g rayliziie "$dir/bin"
    install -m 755 -o rayliziie -g rayliziie "$(readlink -f "$node_bin")" "$dir/bin/node"
    node_bin="$dir/bin/node"
  fi

  cat > "/etc/systemd/system/${service}.service" <<EOF
[Unit]
Description=$nama
After=network.target
[Service]
Type=simple
User=rayliziie
WorkingDirectory=$dir
Environment=PORT=$port
Environment=RAYLIZIIE_MODE=$mode
ExecStart=$node_bin index.js
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  putar "Menyalakan service ${service}" systemctl enable --now "$service"

  local coba=0
  until curl -fsS "http://127.0.0.1:${port}/health" >/dev/null 2>&1; do
    coba=$((coba + 1))
    if [ "$coba" -ge 15 ]; then
      gagal "Health belum menjawab. Cek: journalctl -u ${service} -n 50"; exit 1
    fi
    sleep 1
  done

  echo
  kotak_atas
  kotak_baris "$(gradien 'RAYLIZIIE TERPASANG')"
  kotak_baris "$nama: http://IP-VPS:${port}/panel"
  kotak_baris "Pertama kali, buat akun admin sendiri"
  kotak_baris "di form Buat Akun Admin."
  kotak_bawah
}

pasang_panel() { pasang_komponen "Rayliziie Panel" "$APP_DIR" "$SERVICE" "$PORT" panel; }
# Wings Rayliziie = node server terpisah (service + port sendiri) yang
# menjalankan proses server pengguna, bukan Wings Pterodactyl/Docker.
pasang_wings() { pasang_komponen "Rayliziie Wings (Node)" "$WINGS_DIR" "$WINGS_SERVICE" "$WINGS_PORT" wings; }
pasang_keduanya() { pasang_panel; pasang_wings; }

hapus() {
  [ "$(id -u)" -eq 0 ] || { gagal "Jalankan dengan sudo / sebagai root."; exit 1; }
  systemctl disable --now "$SERVICE" 2>/dev/null || true
  systemctl disable --now "$WINGS_SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE}.service" "/etc/systemd/system/${WINGS_SERVICE}.service"
  systemctl daemon-reload
  sukses "Panel/Wings dihapus. Data tetap di $APP_DIR/media dan $WINGS_DIR/media"
}

jalankan_pilihan() { # nomor menu 0-8
  case "$1" in
    0) pasang_panel ;;
    1) pasang_wings ;;
    2) pasang_keduanya ;;
    3) hapus ;;
    4) SALURAN="canary (master)"; BRANCH="canary"; pasang_panel ;;
    5) SALURAN="canary (master)"; BRANCH="canary"; pasang_wings ;;
    6) SALURAN="canary (master)"; BRANCH="canary"; pasang_keduanya ;;
    7) SALURAN="canary (master)"; BRANCH="canary"; hapus ;;
    *) echo "Batal." ;;
  esac
}

for arg in "$@"; do
  case "$arg" in
    --port=*) PORT="${arg#--port=}" ;;
    --wings-port=*) WINGS_PORT="${arg#--wings-port=}" ;;
    --panel) AKSI=0 ;;
    --wings) AKSI=1 ;;
    --both|--keduanya) AKSI=2 ;;
    --canary) SALURAN="canary (master)"; BRANCH="canary" ;;
    --branch=*) BRANCH="${arg#--branch=}"; SALURAN="$BRANCH" ;;
    --yes) RAYLIZIIE_YES=1 ;;
    --demo) DEMO=1; [ -z "${NO_COLOR:-}" ] && WARNA=1
            [ "$WARNA" = "1" ] && { RST=$'\033[0m'; BOLD=$'\033[1m'; DIM=$'\033[2m'; } ;;
    --uninstall) banner; hapus; exit 0 ;;
    --help|-h)
      banner
      echo "Pakai: bash install.sh [--panel|--wings|--keduanya] [--canary]"
      echo "       [--port=3000] [--wings-port=8080] [--yes] [--uninstall] [--demo]"
      echo "  menu 0 Panel · 1 Wings · 2 Keduanya · 3 Uninstall"
      echo "       4-7 sama tapi canary/master · 8 Keluar"
      echo "  --demo   lihat wizard saja, tidak memasang apa pun"
      exit 0 ;;
  esac
done

banner

if [ "$DEMO" = "1" ]; then
  PILIH="$(pilih_menu)"
  echo
  sukses "Mode demo: pilihan $PILIH (${MENU_LABEL[$PILIH]}), tidak ada yang dipasang."
  exit 0
fi

if [ -n "$AKSI" ]; then jalankan_pilihan "$AKSI"; exit 0; fi

if [ "${RAYLIZIIE_YES:-}" = "1" ] || [ ! -r /dev/tty ]; then
  pasang_panel; exit 0
fi

PILIH="$(pilih_menu)"
echo
jalankan_pilihan "$PILIH"
