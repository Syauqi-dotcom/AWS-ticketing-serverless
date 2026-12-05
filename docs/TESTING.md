# Bukti Pengujian (Testing Evidence)

Semua log dibuat oleh [`scripts/evidence.sh`](../scripts/evidence.sh): setiap request dan response
(header + body) dicatat apa adanya, lengkap dengan waktu, lalu disimpan di `docs/evidence/`.

| Jenis uji | Yang dibuktikan | Lingkungan AWS | Lingkungan lokal |
|---|---|---|---|
| 1. Respons API | Semua endpoint CRUD, kode 200/201/204/400/404 | `docs/evidence/api-*.log` + screenshot | [`lokal/api-*.log`](evidence/lokal/) **13/13 lulus**, smoke test 14/14 |
| 2. Persistensi data | Tiket tetap ada setelah container/EC2 diganti, karena data ada di RDS | `persist-write-*.log`, `persist-verify-*.log` | [`lokal/persist-*.log`](evidence/lokal/) **lulus** (container dihapus total lalu dibuat ulang) |
| 3. Keamanan | Hanya port 3000 terbuka, RDS privat, SQL injection & XSS tidak berpengaruh, batas input, tanpa kredensial di repo | `security-*.log` + screenshot SG & RDS | (port hanya bermakna di EC2) |
| 4. Kegagalan & pemulihan | Container crash → hidup lagi sendiri; DB mati → `/health` 503, lalu pulih sendiri | `watch-*.log` + screenshot | [`lokal/watch-*.log`](evidence/lokal/) **lulus** |

## Hasil lokal (5 Desember 2026, `docker compose`: API + MySQL 8.4)

Dipakai untuk membuktikan perilaku aplikasi sebelum diuji di AWS. Container MySQL berperan sebagai RDS.

**Kegagalan & pemulihan** ([`lokal/watch-20261205-222711.log`](evidence/lokal/watch-20261205-222711.log)):

| Waktu | Gangguan | `/health` | Pulih |
|---|---|---|---|
| 22:27:19 | Proses aplikasi dimatikan (`kill -TERM 1` di container) | 000 (tidak menjawab) | **1 detik**, oleh `restart: unless-stopped` |
| 22:27:44 | Database di-stop | **503** `{"status":"unavailable"}`, aplikasi tetap hidup | — |
| 22:28:09 | Database di-start lagi | 200 | **26 detik** sejak gangguan, tanpa restart aplikasi (pool koneksi menyambung ulang) |

**Persistensi:** tiket penanda `28c991aa-…` dibuat, container API **dihapus** (`docker compose rm -sf api`)
lalu dibuat baru dari image, tiket masih terbaca (200) dan muncul di daftar.

## Langkah pengambilan bukti di AWS

Jalankan dari laptop (butuh `bash` + `curl`) atau dari CloudShell. Ganti `URL` dengan IP EC2 dan
`DB_HOST` dengan endpoint RDS (`cat ~/ticketing.env` di CloudShell setelah `deploy-ec2.sh`).

```bash
URL=http://<IP-EC2>:3000
DB_HOST=ticketing-db.xxxx.us-east-1.rds.amazonaws.com

# 1. Respons API
./scripts/evidence.sh api "$URL"

# 2. Persistensi: tulis, ganggu, verifikasi
./scripts/evidence.sh persist-write "$URL"
#    a) EC2 → Instance state → Reboot (container ikut restart), tunggu ~1 menit
./scripts/evidence.sh persist-verify "$URL"
#    b) (lebih kuat) terminate EC2, jalankan lagi ./scripts/deploy-ec2.sh → EC2 baru, IP baru
./scripts/evidence.sh persist-verify http://<IP-EC2-BARU>:3000

# 3. Keamanan
./scripts/evidence.sh security "$URL" "$DB_HOST"

# 4. Kegagalan & pemulihan: jalankan watch, lalu lakukan gangguan di konsol
./scripts/evidence.sh watch "$URL" 300
#    Skenario A: EC2 → Reboot instance       → DOWN, lalu UP lagi (Docker + restart policy)
#    Skenario B: RDS → Actions → Stop temporarily → /health 503 → Start → 200 (RDS butuh ~5-10 menit)
```

### Screenshot yang perlu diambil (tutup account ID dan email di pojok kanan atas)

| No | Layar | Membuktikan |
|---|---|---|
| S1 | Browser `http://<IP>:3000` dengan beberapa tiket | aplikasi berjalan di AWS |
| S2 | Terminal output `evidence.sh api` | respons API |
| S3 | EC2 → Instances → `ticket-api` Running (tab Details + Security) | as-built EC2 + app-sg |
| S4 | RDS → `ticketing-db` → Connectivity & security: **Publicly accessible: No**, security group `db-sg` | database privat |
| S5 | Security group `db-sg` inbound: 3306 dari `app-sg` (sumber SG, bukan IP) | isolasi jaringan |
| S6 | EC2 → Actions → Monitor and troubleshoot → **Get system log**: baris `database ready`, `listening` | log aplikasi |
| S7 | Terminal `evidence.sh persist-verify` setelah reboot/EC2 baru | persistensi |
| S8 | Terminal `evidence.sh watch` saat DOWN → UP, dan konsol saat reboot / RDS stop | pemulihan |
| S9 | Terminal `evidence.sh security` | uji keamanan |
| S10 | CloudShell `./scripts/cleanup.sh --check` → **BERSIH** | clean-up selesai |

### Screenshot lama yang sudah ada (`docs/screenshot/`, 1 Desember 2026, account ID & email sudah ditutup)

| File | Isi |
|---|---|
| `test-connection.png` | Sesi Learner Lab dimulai (us-east-1) |
| `Security-Group.png` | Pembuatan `app-sg`: Custom TCP 3000 dari 0.0.0.0/0 |
| `Security-Group-database.png` | Pembuatan `db-sg`: MYSQL/Aurora 3306 dari security group `app-sg` |
| `ticketing-database.png` | RDS `ticketing-db` berhasil dibuat |
| `EC2.png`, `EC2-full.png` | EC2 `ticket-api` (`t3.micro`) berhasil diluncurkan dan Running di default VPC |
