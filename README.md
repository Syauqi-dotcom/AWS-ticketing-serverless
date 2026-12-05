# Lab Ticketing di AWS: Sistem Tiket Kerusakan Fasilitas Lab (Container)

**Masalah:** laporan kerusakan fasilitas lab ("Wifi lab 3 mati") dikirim lewat grup chat, lalu
tenggelam, tidak ada yang memegang, dan tidak ada kabar apakah sudah ditangani.
**Solusi:** setiap laporan menjadi **tiket** dengan prioritas dan status
(`open → in_progress → closed`), dikelola lewat REST API + halaman web yang berjalan sebagai
**container Docker di Amazon EC2**, dengan data di **Amazon RDS for MySQL** yang privat.

## Arsitektur akhir (as-built)

![Arsitektur as-built](docs/architecture.png)

```
Developer ──docker push──▶ Docker Hub ──docker pull (User data)──▶ EC2 t3.micro + Docker ──MySQL 3306──▶ RDS MySQL (privat)
Mahasiswa/teknisi ──HTTP :3000──────────────────────────────────▶ container ticket-api
```

1. Developer mem-build image `linux/amd64` dan mem-push ke Docker Hub (`muhammadsyauqifittuqo/ticket-api`).
2. Saat boot pertama, **User data** EC2 memasang Docker lalu menjalankan container dengan `--restart unless-stopped`.
3. Pengguna membuka `http://<IP-publik-EC2>:3000`. `app-sg` hanya membuka port 3000.
4. Container menyimpan tiket ke RDS. `db-sg` hanya menerima 3306 **dari `app-sg`**, dan RDS tidak publik.

Sumber diagram: [`docs/architecture.tex`](docs/architecture.tex) (TikZ, ikon resmi AWS Architecture Icons).

### Layanan AWS yang dipakai

| Layanan | Peran | Konfigurasi |
|---|---|---|
| **Amazon EC2** | Menjalankan container `ticket-api` | `t3.micro`, Amazon Linux 2023, default VPC, IP publik otomatis, IMDSv2, tanpa key pair |
| **Amazon RDS for MySQL** | Menyimpan tiket | MySQL 8.4, `db.t3.micro`, 20 GiB gp2, Single-AZ, **Public access: No**, database `tickets`, backup 0 hari |
| **Amazon VPC** (default) | Jaringan | subnet default us-east-1a–d (tanpa 1e), DB subnet group `ticketing-db-subnets` |
| **Security group** | Firewall | `app-sg`: TCP 3000 dari `0.0.0.0/0` · `db-sg`: TCP 3306 **hanya dari `app-sg`** |
| **EC2 system log** | Log aplikasi | User data menyalin `docker logs` ke konsol EC2 (*Get system log*) |
| Docker Hub (di luar AWS) | Registry image | publik, tag `1`–`6`; yang live: `:6` |

### Perubahan dari rencana awal (dan alasannya)

Rencana awal memakai ECR + ECS Fargate + Secrets Manager + CloudWatch Logs
(lihat [`rencana-awal-ecs/`](rencana-awal-ecs/)). Saat dijalankan, kebijakan IAM AWS Academy Learner Lab menolak:

| Rencana | Ditolak | Pengganti as-built |
|---|---|---|
| Amazon ECR | `ecr:CreateRepository` | Docker Hub (publik) |
| Amazon ECS / Fargate | `ecs:CreateCluster` | EC2 `t3.micro` + Docker, restart policy menggantikan self-healing ECS service |
| AWS Secrets Manager | `secretsmanager:CreateSecret` | password RDS *self managed*, diketik saat deploy dan disuntikkan lewat User data (tidak ada di repo) |
| CloudWatch Logs (awslogs) | butuh role/driver ECS | `docker logs` → EC2 system log |

## API

| Operasi | Request | Respons sukses |
|---|---|---|
| Buat | `POST /tickets` `{"title", "description?", "priority?"}` | **201** + tiket (status selalu `open`) |
| Daftar | `GET /tickets?status=` (status opsional) | **200** + maks. 200 tiket, terbaru dulu |
| Baca | `GET /tickets/{id}` | **200** + tiket |
| Ubah | `PUT /tickets/{id}` salah satu dari `title, description, priority, status` | **200** + tiket |
| Hapus | `DELETE /tickets/{id}` | **204** |
| Health | `GET /health` | **200** jika database menjawab, **503** jika tidak |
| Web UI | `GET /` | halaman lapor & kelola tiket |

Error: **400** input salah / JSON rusak · **404** tiket atau route tidak ada · **413** body > 16 KB ·
**500** tak terduga (pesan generik ke klien, detail di log).
`priority` ∈ `low | medium | high` (default `medium`) · `status` ∈ `open | in_progress | closed` · `title` maks. 255 karakter.

Contoh:
```bash
URL=http://<IP-EC2>:3000
curl -i -X POST $URL/tickets -H 'Content-Type: application/json' -d '{"title":"Wifi lab 3 mati","priority":"high"}'
curl -i $URL/tickets?status=open
curl -i -X PUT $URL/tickets/<ticketId> -H 'Content-Type: application/json' -d '{"status":"closed"}'
```

## Menjalankan secara lokal

```bash
cd app && npm ci && npm test && cd ..      # unit test (tanpa database)
docker compose up --build                  # API + MySQL 8.4 di http://localhost:3000
./scripts/smoke-test.sh http://localhost:3000
```

## Deployment ke AWS (Learner Lab, us-east-1)

Prasyarat: Learner Lab sudah **Start Lab** (titik hijau), region **us-east-1**.

**1. Build dan push image** (laptop, sekali per versi):
```bash
docker login
docker build --platform linux/amd64 -t <dockerhub-user>/ticket-api:6 app
docker push <dockerhub-user>/ticket-api:6
```

**2. Deploy** (AWS CloudShell; upload repo ini atau `git clone`):
```bash
IMAGE=docker.io/<dockerhub-user>/ticket-api:6 ./scripts/deploy-ec2.sh
```
Skrip membuat/memakai ulang `app-sg`, `db-sg`, DB subnet group, RDS `ticketing-db` (menunggu Available,
5–10 menit), lalu meluncurkan EC2 dengan User data dari [`infra/user-data.sh.tpl`](infra/user-data.sh.tpl).
Password RDS diketik saat diminta (tidak tampil, tidak disimpan). ID resource dicatat di `~/ticketing.env`.
Batasi akses dengan `ALLOWED_CIDR=<ip-kamu>/32`.

**3. Uji:** tunggu ±2 menit setelah EC2 Running, lalu `./scripts/smoke-test.sh http://<IP>:3000` (harus 14 passed).

Versi manual lewat konsol, langkah demi langkah: [`docs/AWS-CONSOLE-GUIDE.md`](docs/AWS-CONSOLE-GUIDE.md)
(Langkah 1–2, lalu bagian *Setting EC2*).

## Clean-up (wajib setelah bukti & video selesai)

```bash
./scripts/cleanup.sh          # daftar resource → ketik "hapus" → EC2, RDS, subnet group, db-sg, app-sg dihapus
./scripts/cleanup.sh --check  # harus menampilkan "BERSIH"
```
Urutannya terbalik dari deploy: EC2 (semua `ticket-api*`) → RDS (tanpa final snapshot) → DB subnet group →
`db-sg` → `app-sg`. Setelah itu klik **End Lab**. Lewat konsol: hapus dengan urutan yang sama.

## Bukti pengujian

Lihat **[`docs/TESTING.md`](docs/TESTING.md)**: respons API, persistensi data, keamanan, serta kegagalan
dan pemulihan. Log mentah ada di `docs/evidence/`, screenshot di `docs/screenshot/`.

## Struktur repository

```
app/                    ticket-api (Node.js 20, Express, mysql2)
  src/                  server.js, app.js, routes/, validation.js, repository.js, logger.js
  public/               web UI (HTML/CSS/JS)
  test/                 unit test node:test (repository in-memory)
  sql/schema.sql        skema tabel (aplikasi juga membuatnya sendiri saat start)
  Dockerfile            multi-stage, non-root, healthcheck
infra/user-data.sh.tpl  User data EC2 (template, tanpa password)
scripts/                deploy-ec2.sh, cleanup.sh, smoke-test.sh, evidence.sh
docs/                   architecture.png/.tex, TESTING.md, AWS-CONSOLE-GUIDE.md, evidence/, screenshot/
rencana-awal-ecs/       arsip rencana ECS Fargate (CloudFormation) yang diblokir lab, tidak dipakai
compose.yaml            API + MySQL lokal
.github/workflows/      CI: unit test + build image
.kiro/                  steering, MCP, hooks untuk Kiro IDE
```

## Keamanan

- Tidak ada access key, secret key, atau password di repo. Password RDS hanya diketik saat deploy.
  `.env`, `*.pem`, dan folder kredensial di-ignore.
- Database tidak publik dan hanya menerima koneksi dari `app-sg`. Query SQL memakai parameter (`?`).
- Container berjalan sebagai user non-root, body dibatasi 16 KB, header `X-Powered-By` dimatikan.
- Account ID dan email di screenshot ditutup.

**Batasan (disengaja untuk lab):** tanpa HTTPS dan autentikasi; IP publik berubah jika EC2 di-stop/start
atau diganti; satu instance tanpa load balancer. Langkah berikutnya di luar lab: ALB + Auto Scaling group,
HTTPS (ACM), ECR/ECS, dan Secrets Manager.
