# Rayliziie Panel Installer

Installer terbuka untuk **Rayliziie Panel** — panel server buatan RayliziieGroup
sendiri (dashboard admin, sisa spek, buat panel untuk orang lain dengan RAM
custom, file manager, konsol, start/stop/restart).

## Kenapa aman

- Semua script terbuka di repo ini, bisa dibaca sebelum dijalankan.
- **Tidak mengirim kata sandi, token, atau rahasia ke server mana pun.**
- Tidak ada script kedua yang diunduh dan dijalankan diam-diam.
- Node.js dipasang dari repo resmi Ubuntu/Debian, bukan script luar.
- Akun admin dibuat sendiri oleh pemilik VPS saat pertama membuka `/panel`.

## Cara pasang (VPS Ubuntu/Debian)

Satu perintah (wizard):

```bash
bash <(curl -fsSL "https://raw.githubusercontent.com/rayyab654/rayliziie-panel-installer/main/install.sh")
```

Atau manual:

```bash
git clone https://github.com/rayyab654/rayliziie-panel-installer.git
cd rayliziie-panel-installer
sudo bash install.sh
```

Lalu buka `http://IP-VPS:3000/panel` dan buat akun admin.

Port lain: `sudo bash install.sh --port=8080`

Wizard-nya berwarna gradien dengan menu pill (panah ↑↓ / angka 1-3 lalu
Enter). Lihat tampilannya saja tanpa memasang: `bash install.sh --demo`.
Warna mati otomatis bila `NO_COLOR=1` atau bukan terminal.

## Cara hapus

```bash
sudo bash uninstall.sh            # data tetap disimpan
sudo bash uninstall.sh --hapus-data
```

## Isi repo

- `install.sh` — installer
- `uninstall.sh` — penghapus
- `app/` — server Rayliziie + panel (Node.js, tanpa dependensi npm)
- `SHA256SUMS` — checksum file untuk verifikasi

© RayliziieGroup · rayliziie
