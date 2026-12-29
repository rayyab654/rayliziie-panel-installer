#!/usr/bin/env bash
# Hapus Rayliziie Panel dan/atau Wings (Node). Data media tidak dihapus
# kecuali diberi --hapus-data.
# Pakai: sudo bash uninstall.sh [--panel|--wings|--semua] [--hapus-data]
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }
TARGET="semua"; HAPUS_DATA=0
for arg in "$@"; do
  case "$arg" in
    --panel) TARGET="panel" ;;
    --wings) TARGET="wings" ;;
    --semua) TARGET="semua" ;;
    --hapus-data) HAPUS_DATA=1 ;;
  esac
done
if [ "$TARGET" = "panel" ] || [ "$TARGET" = "semua" ]; then
  systemctl disable --now rayliziie-panel 2>/dev/null || true
  rm -f /etc/systemd/system/rayliziie-panel.service
  [ "$HAPUS_DATA" = "1" ] && rm -rf /opt/rayliziie-panel
fi
if [ "$TARGET" = "wings" ] || [ "$TARGET" = "semua" ]; then
  systemctl disable --now rayliziie-wings 2>/dev/null || true
  rm -f /etc/systemd/system/rayliziie-wings.service
  [ "$HAPUS_DATA" = "1" ] && rm -rf /opt/rayliziie-wings
fi
systemctl daemon-reload
if [ "$HAPUS_DATA" = "1" ]; then echo "Dihapus beserta datanya ($TARGET)."
else echo "Dihapus ($TARGET). Data media tetap disimpan."; fi
