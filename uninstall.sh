#!/usr/bin/env bash
# Hapus Rayliziie Panel. Data di /opt/rayliziie-panel/media tidak dihapus
# kecuali diberi --hapus-data.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo." >&2; exit 1; }
systemctl disable --now rayliziie-panel 2>/dev/null || true
rm -f /etc/systemd/system/rayliziie-panel.service
systemctl daemon-reload
if [ "${1:-}" = "--hapus-data" ]; then
  rm -rf /opt/rayliziie-panel
  echo "Panel dan datanya dihapus."
else
  echo "Panel dihapus. Data tetap di /opt/rayliziie-panel/media"
fi
