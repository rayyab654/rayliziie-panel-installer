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

Wizard-nya berwarna gradien dengan menu pill (panah ↑↓ / angka 0-8 lalu
Enter), model menu installer panel pada umumnya:

```
0  Install Panel Rayliziie
1  Install Wings (Node) Rayliziie
2  Install Keduanya (Panel + Wings)
3  Uninstall Panel / Wings
4  Install Panel (canary/master)
5  Install Wings (canary/master)
6  Install Keduanya (canary/master)
7  Uninstall (canary/master)
8  Keluar
```

- **Panel** — dashboard di port 3000 (`--port=`), service `rayliziie-panel`,
  folder `/opt/rayliziie-panel`.
- **Wings (Node)** — node server Rayliziie terpisah di port 8080
  (`--wings-port=`), service `rayliziie-wings`, folder `/opt/rayliziie-wings`,
  yang menjalankan proses server pengguna. Ini Wings versi Rayliziie,
  bukan Wings Pterodactyl/Docker.
- **Canary/master** — mengambil branch `canary` bila ada; bila belum ada,
  otomatis memakai `main` dan diberi tahu di layar.
- Tanpa wizard: `sudo bash install.sh --panel|--wings|--keduanya [--canary] [--yes]`

Lihat tampilannya saja tanpa memasang: `bash install.sh --demo`.
Warna mati otomatis bila `NO_COLOR=1` atau bukan terminal.

## Cara hapus

```bash
sudo bash uninstall.sh            # panel + wings, data tetap disimpan
sudo bash uninstall.sh --panel    # panel saja
sudo bash uninstall.sh --wings    # wings saja
sudo bash uninstall.sh --hapus-data
```

## Isi repo

- `install.sh` — installer
- `uninstall.sh` — penghapus
- `app/` — server Rayliziie + panel (Node.js, tanpa dependensi npm)
- `SHA256SUMS` — checksum file untuk verifikasi

© RayliziieGroup · rayliziie
