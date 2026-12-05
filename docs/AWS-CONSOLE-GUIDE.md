# Deploy Manual lewat Konsol AWS (Learner Lab), untuk Memahami Tiap Layanan

> **Jalur as-built (yang benar-benar berjalan):** Langkah 1 (security group) → Langkah 2 (RDS) →
> bagian **[Setting EC2](#setting-ec2-pengganti-langkah-3-dan-4)** di Catatan progres → Langkah 5 (uji) →
> clean-up di README. Langkah 3 (ECR) dan 4 (ECS) **diblokir di Learner Lab** dan disimpan sebagai catatan
> rencana awal. Versi otomatisnya: `scripts/deploy-ec2.sh` dan `scripts/cleanup.sh`.

Panduan ini membangun sistem satu resource demi satu resource lewat konsol web AWS, untuk memahami
fungsi tiap layanan.

**Yang akan dibangun, berurutan:**

```
1. Security group    app-sg (3000 dari internet), db-sg (3306 hanya dari app-sg)
2. Amazon RDS        database MySQL "tickets", privat
3. Amazon ECR        repositori "ticket-api" + image Docker (di-push dari CloudShell)
4. Amazon ECS        cluster -> task definition -> service (menjalankan container di Fargate)
5. Uji               curl ke IP publik; pantau CloudWatch Logs; sengaja dirusak
6. Bersih-bersih     hapus semuanya dengan urutan terbalik
```

**Waktu:** sekitar 45 menit untuk pertama kali. **Tidak perlu AWS CLI di laptop.**

**Aturan utama di lab:**
- Region selalu **N. Virginia (us-east-1)**. Cek pojok kanan atas di setiap halaman.
- Jangan pernah memilih **"Create new role"**. Selalu pilih **LabRole**, karena lab memblokir pembuatan role IAM.
- Pakai **default VPC** di semua langkah.

> **Status lab per 2026-12-02: BERHASIL** (smoke test 11 passed). ECR dan ECS diblokir, jadi Langkah 3 dan 4
> diganti Docker Hub + EC2. Lihat [Catatan progres](#catatan-progres-2026-12-01) di bagian akhir.

---

## Langkah 0: Buka sandbox

1. Buka AWS Academy, masuk ke **Learner Lab**, lalu klik **Start Lab**. Tunggu sampai titiknya hijau.
2. Klik **AWS**. Konsol terbuka di tab baru.
3. Atur region ke **us-east-1** di pojok kanan atas.

---

## Langkah 1: Security group (aturan firewall)

**Apa ini:** security group adalah firewall yang dipasang pada sebuah resource. Dibutuhkan dua:
- `app-sg` mengizinkan internet mengakses aplikasi di port 3000.
- `db-sg` mengizinkan **hanya resource di app-sg** mengakses MySQL di port 3306.

Inilah alasan database tidak bisa diakses dari internet.

Buka **EC2 → Network & Security → Security Groups → Create security group**.

**1a. `app-sg`**
| Field | Nilai |
|---|---|
| Security group name | `app-sg` (nama tidak boleh berawalan `sg-`) |
| Description | `ticket-api HTTP 3000` |
| VPC | default VPC |
| Inbound rule | Type **Custom TCP**, Port **3000**, Source **Anywhere-IPv4** (`0.0.0.0/0`), atau **My IP** supaya hanya kamu yang bisa mengakses |
| Outbound | biarkan default (semua trafik). Aplikasi membutuhkannya untuk menarik image dan menghubungi RDS |

**1b. `db-sg`**
| Field | Nilai |
|---|---|
| Security group name | `db-sg` |
| Description | `MySQL only from app-sg` |
| VPC | default VPC |
| Inbound rule | Type **MYSQL/Aurora** (port 3306), Source **Custom**, lalu ketik `app-sg` dan pilih **security group**-nya (bukan IP) |

📸 Screenshot tab inbound rule kedua security group untuk bukti.

---

## Langkah 2: Amazon RDS for MySQL (tempat tiket disimpan)

**Apa ini:** server MySQL terkelola. AWS yang menjalankan, menambal, dan menyimpannya, jadi
kamu tinggal memakai. Isinya tabel `tickets`. Aplikasi membuat tabel itu sendiri saat pertama
kali start.

Buka **RDS → Databases → Create database**.

| Bagian | Field | Nilai |
|---|---|---|
| Creation method | | **Standard create** |
| Engine | | **MySQL**, versi: **8.4.x** terbaru yang tersedia (atau 8.0.x terbaru kalau 8.4 tidak ada) |
| Templates | | **Free tier** (atau **Sandbox** / **Dev/Test** kalau Free tier tidak muncul) |
| Settings | DB instance identifier | `ticketing-db` |
| | Master username | `admin` |
| | Credentials management | **Self managed** (lab memblokir pembuatan secret di Secrets Manager). Jangan centang **Auto generate a password** |
| | Master password | `<PASSWORD_RDS>` (buat sendiri, min. 8 karakter; jangan ditulis di file mana pun) |
| Instance | DB instance class | **db.t3.micro** |
| Storage | | **gp2**, **20 GiB**, hilangkan centang **Enable storage autoscaling** |
| Connectivity | Compute resource | **Don't connect to an EC2 compute resource** |
| | VPC | default VPC |
| | Public access | **No** |
| | VPC security group | **Choose existing**: pilih **`db-sg`** dan **hapus `default`** |
| Monitoring | | Hilangkan centang **Enhanced Monitoring** (butuh role IAM baru, yang diblokir lab). Performance Insights biarkan mati |
| Additional configuration | Initial database name | `tickets` (kalau dilewati, aplikasi gagal dengan `ER_BAD_DB_ERROR`) |
| | Backup | hilangkan centang automated backups, atau atur retensi 0–1 hari untuk menghemat budget |
| | Deletion protection | mati |

Klik **Create database**. Prosesnya **5–10 menit**. Sambil menunggu, lanjutkan ke Langkah 3.

Setelah statusnya **Available**, buka database tersebut dan salin **Connectivity & security → Endpoint**,
misalnya `ticketing-db.xxxx.us-east-1.rds.amazonaws.com`.

> **Catatan:** opsi *Managed in AWS Secrets Manager* gagal di lab ini dengan error
> *"The user isn't authorized to create a secret in AWS Secrets Manager"*. Karena itu dipakai
> **Self managed**, dan di Langkah 4 password dimasukkan sebagai environment variable biasa.

📸 Screenshot: database **Available**, **Publicly accessible: No**, **db.t3.micro**.

---

## Langkah 3: Amazon ECR + image Docker

**Apa ini:** ECR adalah gudang privat untuk image container. ECS akan menarik image dari sini.

### 3a. Buat repositori
Buka **ECR → Private registry → Repositories → Create repository**.
- Name: `ticket-api`
- Image scan settings: **Scan on push**, kalau tersedia.

### 3b. Build dan push image dari CloudShell
CloudShell adalah terminal di dalam konsol. Ia sudah punya akses AWS, jadi tidak perlu
mengatur kredensial.

1. **Di laptop**, bungkus aplikasinya (tidak perlu tool AWS):
   ```bash
   cd ~/Documents/Akademik/AWS/PakAzka/AWS-ticketing
   zip -r ticket-api.zip app -x 'app/node_modules/*'
   ```
2. Di konsol, klik ikon **CloudShell** (`>_`) di bar atas, lalu tunggu sampai prompt muncul.
3. Klik **Actions → Upload file**, lalu pilih `ticket-api.zip`.
4. Buka **ECR → ticket-api → View push commands** di tab lain, lalu jalankan perintah-perintah
   itu di CloudShell. Bentuknya kira-kira seperti ini; pakai yang ditampilkan konsol:
   ```bash
   unzip -q ticket-api.zip && cd app
   aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com
   docker build --platform linux/amd64 -t ticket-api .
   docker tag ticket-api:latest <ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com/ticket-api:latest
   docker push <ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com/ticket-api:latest
   ```
5. Refresh halaman repositori ECR. Harus muncul image dengan tag **latest**.
   Salin **Image URI**: `<ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com/ticket-api:latest`.

> **Kalau CloudShell tidak tersedia, atau `docker` tidak ditemukan di sana:** build di laptop
> lalu push ke Docker Hub (akun gratis):
> `docker build --platform linux/amd64 -t <dockerhub-user>/ticket-api:1 app && docker login && docker push <dockerhub-user>/ticket-api:1`.
> Lalu pakai `docker.io/<dockerhub-user>/ticket-api:1` sebagai image di Langkah 4. Catat ini sebagai batasan lab.

📸 Screenshot: repositori ECR dengan image yang sudah di-push.

---

## Langkah 4: Amazon ECS di Fargate (menjalankan container)

**Apa ini:** tiga bagian yang bertingkat:
- **Cluster:** kelompok bernama. Dengan Fargate, tidak ada server di dalamnya yang perlu diurus.
- **Task definition:** resepnya. Isinya image mana, berapa CPU dan memori, port berapa, environment variable apa saja, dan ke mana log dikirim.
- **Service:** menjaga N salinan task tetap berjalan. Kalau task crash atau gagal health check, service menyalakan task baru.

### 4a. Cluster
**ECS → Clusters → Create cluster**
- Name: `ticketing-cluster`
- Infrastructure: hanya **AWS Fargate (serverless)**
- Monitoring: biarkan Container Insights **mati** (hemat budget)

### 4b. Task definition
**ECS → Task definitions → Create new task definition** (bukan JSON editor).

| Bagian | Field | Nilai |
|---|---|---|
| Family | | `ticket-api` |
| Infrastructure | Launch type | **AWS Fargate** |
| | OS / architecture | **Linux/X86_64** |
| | CPU / Memory | **.25 vCPU** / **.5 GB** |
| | Task role | **LabRole** |
| | Task execution role | **LabRole** (ini yang mengizinkan ECS menarik image dari ECR dan menulis log) |
| Container 1 | Name | `ticket-api` |
| | Image URI | URI dari Langkah 3 |
| | Essential | Yes |
| | Port mappings | **3000**, TCP, app protocol HTTP |

**Environment variables** (klik Add environment variable untuk masing-masing):

| Key | Value type | Value |
|---|---|---|
| `DB_HOST` | Value | **endpoint** RDS dari Langkah 2 |
| `DB_USER` | Value | `admin` |
| `DB_NAME` | Value | `tickets` |
| `PORT` | Value | `3000` |
| `DB_PASSWORD` | **Value** (bukan ValueFrom) | `<PASSWORD_RDS>` |

**HealthCheck** (buka bagiannya):

| Field | Nilai |
|---|---|
| Command | `CMD-SHELL,wget -qO- http://127.0.0.1:3000/health \|\| exit 1` |
| Interval / Timeout / Start period / Retries | `30` / `5` / `60` / `3` |

**Logging:** biarkan **Use log collection** tercentang, dengan **Amazon CloudWatch**. Konsol otomatis mengisi log group `/ecs/ticket-api`.

Klik **Create**.

### 4c. Service
Buka **ECS → Clusters → ticketing-cluster → Services → Create**.

| Bagian | Field | Nilai |
|---|---|---|
| Compute | Compute options | **Launch type**, lalu **FARGATE**, platform **LATEST** |
| Deployment configuration | Application type | **Service** |
| | Task definition | `ticket-api`, revisi terbaru |
| | Service name | `ticket-api` |
| | Desired tasks | **1** |
| | Deployment options | Rolling update. Centang **Deployment circuit breaker** + **Rollback on failure** |
| Networking | VPC | default VPC |
| | Subnets | biarkan default, tapi **hapus subnet `us-east-1e`** kalau ada |
| | Security group | **Use an existing security group**: pilih **`app-sg`** dan hapus `default` |
| | Public IP | **Turned on** |
| Load balancing | | **None** |

Klik **Create**. Setelah 1–3 menit, service menunjukkan **1/1 tasks running**.

📸 Screenshot: service dengan **1/1 running** dan task **Healthy**. Screenshot juga task definition-nya (image, port, CPU/memori, LabRole).

---

## Langkah 5: Uji

### 5a. Cari alamatnya
Buka **ticketing-cluster → Tasks**, klik task yang berjalan, lalu buka **Configuration → Public IP**.
API-nya ada di `http://<PUBLIC_IP>:3000`.

### 5b. Coba
- **Browser:** buka `http://<PUBLIC_IP>:3000/health`. Harus tampil `{"status":"ok"}`.
- **Terminal** (laptop atau CloudShell, cukup `curl`):
  ```bash
  URL=http://<PUBLIC_IP>:3000
  curl -i -X POST $URL/tickets -H 'Content-Type: application/json' \
    -d '{"title":"Wifi in Lab 3 is down","priority":"high"}'        # 201, salin ticketId-nya
  curl -i $URL/tickets/<ticketId>                                    # 200
  curl -i -X PUT $URL/tickets/<ticketId> -H 'Content-Type: application/json' -d '{"status":"in_progress"}'  # 200
  curl -i -X DELETE $URL/tickets/<ticketId>                          # 204
  curl -i -X POST $URL/tickets -H 'Content-Type: application/json' -d '{}'                                 # 400
  ```
  Atau jalankan semua pengecekan sekaligus: `./scripts/smoke-test.sh http://<PUBLIC_IP>:3000` (harus 11 passed).

### 5c. Lihat isi tiap layanan
| Di mana | Yang terlihat |
|---|---|
| **CloudWatch → Log groups → /ecs/ticket-api** | Baris JSON: `database ready`, `listening`, dan error kalau ada |
| **RDS → ticketing-db → Monitoring** | CPU dan jumlah koneksi naik saat kamu mengirim request |
| **ECS → task → tab Logs** | Log yang sama, dilihat dari sisi ECS |

### 5d. Lihat self-healing (disarankan)
1. Buka task yang berjalan, lalu klik **Stop**.
2. Pantau tab **Service → Tasks**. Dalam satu menit, service menyalakan **task baru** dengan sendirinya.
3. Perhatikan bahwa **IP publiknya berubah**, karena tidak ada load balancer. Ambil IP baru dari task yang baru.

Inilah keunggulan utama menjalankan container sebagai **service** ECS, dibanding task sekali jalan.

📸 Screenshot: output curl dan baris log di CloudWatch.

---

## Langkah 6: Bersih-bersih (lakukan setiap kali selesai)

Hapus dengan urutan ini, karena item yang belakangan bergantung pada item sebelumnya:

1. **ECS → ticketing-cluster → Services → ticket-api → Delete service** (centang *Force delete*).
2. **ECS → Clusters → ticketing-cluster → Delete cluster**.
3. **RDS → ticketing-db → Actions → Delete**: hilangkan centang *Create final snapshot*, centang pernyataan persetujuan, lalu ketik `delete me`.
4. **ECR → ticket-api → Delete** (image-nya ikut terhapus).
5. **CloudWatch → Log groups → /ecs/ticket-api → Delete**.
6. **EC2 → Security Groups**: hapus **`db-sg` lebih dulu** (karena merujuk ke app-sg), lalu **`app-sg`**.
   Kalau gagal, tunggu sampai RDS dan ECS selesai terhapus, lalu coba lagi.
7. Opsional: **ECS → Task definitions → ticket-api → Deregister**. Task definition gratis, jadi ini hanya untuk merapikan.
8. Klik **End Lab**.

---

## Yang baru saja dibangun, dan padanannya di versi otomatis

| Langkah konsol | Resource di `rencana-awal-ecs/infra/ticketing.yaml` | Dikerjakan `deploy.sh` (arsip) |
|---|---|---|
| 1 Security group | `AppSecurityGroup`, `DbSecurityGroup` | ya |
| 2 RDS | `DbSubnetGroup`, `Database` (versi manual memakai `DB_PASSWORD_MODE=Plain`) | ya |
| 3 ECR + push image | repositori + `docker build/push` | ya |
| 4a Cluster | `Cluster` | ya |
| 4b Task definition | `TaskDefinition` (env var, health check, awslogs) | ya |
| 4c Service | `Service` (Fargate, IP publik, circuit breaker) | ya |
| Log group | `LogGroup` (retensi 7 hari) | ya |
| 6 Bersih-bersih | `aws cloudformation delete-stack` | `teardown.sh` |

Versi otomatis rencana ECS (arsip, tidak bisa dipakai di Learner Lab): [AWS-ACADEMY-SANDBOX.md](../rencana-awal-ecs/AWS-ACADEMY-SANDBOX.md).
Versi itu membuat semua resource di atas dengan satu perintah, dan menghapusnya juga dengan satu perintah.

## Masalah umum di konsol

| Gejala | Solusi |
|---|---|
| "You are not authorized" saat membuat sesuatu | Layanan atau aksi itu diblokir di lab ini. Lihat bagian *"Jika sebuah layanan ditolak"* di [AWS-ACADEMY-SANDBOX.md](../rencana-awal-ecs/AWS-ACADEMY-SANDBOX.md). |
| Pembuatan RDS gagal dan menyebut monitoring role | Enhanced Monitoring masih aktif. Buat ulang dengan centangnya dihilangkan. |
| Task berhenti: `CannotPullContainerError` | Image URI salah, image belum di-push, atau execution role bukan LabRole. |
| Task berhenti: `ResourceInitializationError ... secrets` | `DB_PASSWORD` masih memakai ValueFrom. Ganti ke Value type **Value** dan isi password-nya langsung. |
| Task berhenti, log menunjukkan `exec format error` | Image dibuat tanpa `--platform linux/amd64`. |
| Task terus restart, log menunjukkan `database not ready` | `DB_HOST` salah, RDS belum Available, atau `db-sg` tidak mengizinkan `app-sg`. |
| Log menunjukkan `ER_BAD_DB_ERROR` | *Initial database name* `tickets` terlewat. Buat ulang DB, atau buat database-nya secara manual. |
| Browser atau curl timeout | `app-sg` belum membuka port 3000, Public IP mati, atau kamu memakai IP lama setelah task restart. |

---

## Catatan progres (2026-12-01)

### Status

| Komponen | Status | Keterangan |
|---|---|---|
| Security group (`app-sg`, `db-sg`) | Dibuat (laporan pengguna) | Mengikuti Langkah 1 |
| RDS MySQL `ticketing-db` | Dibuat (laporan pengguna) | Mengikuti Langkah 2, mode Self managed |
| Secrets Manager | **Ditolak** | Tidak boleh membuat secret. Diganti password Self managed |
| ECR | **Ditolak** | `ecr:CreateRepository`. Diganti Docker Hub |
| ECS | **Ditolak** | `ecs:CreateCluster`. Diganti EC2 + Docker |
| EC2 | Diizinkan | Launch instance tes berhasil (`i-044a20c87feb6d78c`) |
| Image Docker Hub | **Terverifikasi** | Public, tag `1`, `linux/amd64` |
| Aplikasi di EC2 | **Berhasil** (2026-12-02) | `/health` 200, smoke test 11 passed |

### Perubahan arsitektur

| Rencana awal | Dipakai sekarang |
|---|---|
| ECR | Docker Hub |
| ECS Fargate | EC2 `t3.micro` + Docker |
| Secrets Manager | Password di environment variable |
| CloudWatch Logs | `docker logs`, disalin ke system log EC2 |
| RDS MySQL | Tetap RDS MySQL |

Rencana ECS (CloudFormation `ticketing.yaml`, `deploy.sh`) dipindah ke `rencana-awal-ecs/`.
Jalur as-built diotomatisasi di `scripts/deploy-ec2.sh` dan `scripts/cleanup.sh`.

### Image

- Nama: `docker.io/muhammadsyauqifittuqo/ticket-api:1`
- Halaman: https://hub.docker.com/repository/docker/muhammadsyauqifittuqo/ticket-api/tags/1/sha256-a57e2072134558cc9d1493b872773d7167388c3de646709ca0d18d552441fdf7?tab=layers
- Digest index: `sha256:d4d60c677979094f166b6f84b895f8ba59b733d7a9b40c055bf7ef79ef508754`
- Digest `linux/amd64`: `sha256:a57e2072134558cc9d1493b872773d7167388c3de646709ca0d18d552441fdf7`

```bash
docker login
docker build --platform linux/amd64 -t muhammadsyauqifittuqo/ticket-api:1 app
docker push muhammadsyauqifittuqo/ticket-api:1
```

### Setting EC2 (pengganti Langkah 3 dan 4)

| Field | Nilai |
|---|---|
| Name | `ticket-api` |
| AMI | Amazon Linux 2023, 64-bit (x86) |
| Instance type | `t3.micro` |
| Key pair | Proceed without a key pair |
| VPC | default VPC, sama dengan RDS |
| Auto-assign public IP | Enable |
| Security group | `app-sg` |
| Storage | 8 GiB gp3 |
| IAM instance profile | kosong |

User data (ganti `ISI_ENDPOINT_DI_SINI` dengan endpoint RDS, tanpa `http://` dan `:3306`):

```bash
#!/bin/bash
dnf install -y docker
systemctl enable --now docker
docker run -d --name ticket-api --restart unless-stopped -p 3000:3000 \
  -e PORT=3000 \
  -e DB_HOST='ISI_ENDPOINT_DI_SINI' \
  -e DB_USER='admin' \
  -e DB_NAME='tickets' \
  -e DB_PASSWORD='<PASSWORD_RDS>' \
  docker.io/muhammadsyauqifittuqo/ticket-api:1
sleep 60
docker logs ticket-api > /dev/console 2>&1
```

User data hanya dijalankan saat boot pertama. Kalau salah, buat instance baru.

### Hasil uji

| Alamat | Hasil |
|---|---|
| `http://54.89.172.44:3000/health` | Percobaan 1: koneksi gagal dalam 0,3 detik. Percobaan 2 dan 3: timeout |
| Instance yang dibuat ulang | Dilaporkan masih gagal. IP dan pesan error belum dicatat |

### Pengecekan konsol (2026-12-02)

Dicek lewat Chrome, region us-east-1, akun lab yang sama. Tidak ada yang diubah.

| Yang dicek | Hasil |
|---|---|
| EC2 → Instances | Hanya `Lab Instance` (t3.medium) dan `Bastion Host` (t2.micro), keduanya Running. **Tidak ada instance `ticket-api`**, termasuk yang berstatus terminated |
| EC2 → Security Groups | `Lab Instance SG`, `Lab VSCodeVPCEndpoi...`, `Ec2SecurityGroup`, dan tiga `default`. **Tidak ada `app-sg` maupun `db-sg`** |
| RDS → Databases | **Kosong (0)**. `ticketing-db` tidak ada |

Kesimpulan: resource buatan sendiri sudah tidak ada saat dicek, sehingga User data, system log, dan
endpoint RDS tidak bisa diperiksa. Penyebab hilangnya belum diketahui (dugaan: lab di-reset saat sesi
berakhir). Mulai lagi dari Langkah 1 dan 2, lalu bagian *Setting EC2* di atas.

Ada tiga VPC di akun ini. Saat membuat ulang, pastikan SG, RDS, dan EC2 memakai **VPC yang sama**.

### Deploy ulang berhasil (2026-12-02)

Dibuat ulang lewat CloudShell (AWS CLI), di default VPC `vpc-0c87ba8d44c86d9a2`.

| Resource | Nilai |
|---|---|
| `app-sg` | `sg-052c4d00f442e3dd1`, inbound TCP 3000 dari `0.0.0.0/0` |
| `db-sg` | `sg-0de37d5ce77a6c6ef`, inbound TCP 3306 dari `app-sg` |
| DB subnet group | `ticketing-db-subnets` (us-east-1a, 1b, 1c, 1d; tanpa 1e) |
| RDS | `ticketing-db`, MySQL 8.4.11, `db.t3.micro`, 20 GiB gp2, tidak publik, backup 0, DB `tickets` |
| RDS endpoint | `ticketing-db.ce6bkjs7hhzu.us-east-1.rds.amazonaws.com` |
| EC2 | `i-08820b2febe90830f`, `t3.micro`, Amazon Linux 2023, subnet us-east-1a, `app-sg` |
| Public IP | `3.238.56.183` (berubah kalau instance di-stop/start) |

Hasil `./scripts/smoke-test.sh http://3.238.56.183:3000`: **11 passed, 0 failed**
(`/health` 200, CRUD tiket, 400 untuk input salah, 404 untuk tiket yang tidak ada).

Password RDS diketik sendiri di CloudShell (`read -s`) lalu dipakai untuk RDS dan User data.
File User data di CloudShell dihapus setelah EC2 dibuat.

Resource lab sempat hilang sekali di antara sesi. Ambil screenshot dalam sesi yang sama.

### Versi 2: halaman web (2026-12-02)

Ditambahkan untuk video demo: halaman web di `/` dan endpoint `GET /tickets?status=`.
Animasi memakai GSAP, Motion, dan Lenis yang disajikan dari server sendiri (`/vendor`).
Desain mengikuti panduan unslop oleh Damir Sokolovsky (@heydamir), CC BY 4.0.

| Resource | Nilai |
|---|---|
| Image | `docker.io/muhammadsyauqifittuqo/ticket-api:2` (digest `sha256:9a209b425f9a928599595f2daa596e2cb9792ab98d8e3e1fbc0d467966a80039`) |
| EC2 | `i-00adb540a6410fb94` (`ticket-api-v2`), User data sama dengan versi 1, hanya tag image `:2` |
| Alamat | http://3.231.158.169:3000 |
| Smoke test | **14 passed, 0 failed** |

EC2 versi 1 (`i-08820b2febe90830f`, `3.238.56.183`) masih berjalan sampai dihapus.

### Versi 3: perbaikan UX (2026-12-02)

Tombol langkah berikutnya di tiap baris (Kerjakan, Selesaikan, Buka lagi), notifikasi setelah setiap aksi,
pencarian (`/`), urutan terbaru atau prioritas, jumlah per status di tab, angka ringkasan bisa diklik untuk
memfilter, sinkron otomatis tiap 15 detik, tombol simpan aktif hanya jika ada perubahan, validasi judul,
pintasan `N` dan `Esc`, serta panel detail yang otomatis terlihat di layar kecil.

| Resource | Nilai |
|---|---|
| Image | `docker.io/muhammadsyauqifittuqo/ticket-api:3` (`sha256:69757a6282a51f79e7be29c1e887719ff8790792670b60ef95e48ba7f25cd4b3`) |
| EC2 | `i-03b947d3ea77eca23` (`ticket-api-v3`) |
| Alamat | **http://54.84.239.111:3000** |
| Smoke test | **14 passed, 0 failed** |

EC2 versi 1 dan 2 masih berjalan sampai dihapus.

### Versi 4 dan 5 (2026-12-02)

- **v4** (`:4`, `sha256:faf9c98c...`): tampilan v2 dengan fitur v3 dibuat lebih tenang. Tombol langkah berikutnya
  hanya muncul saat baris disorot, kolom "Dilaporkan" kembali. EC2 `i-07830ebda01645522` (`ticket-api-v4`),
  http://3.239.64.65:3000
- **v5** (`:5`, `sha256:430c5673724a8d6f14f53ff6bab1816b3b623100e8a31abd4916b318fa623341`): kode tiket menjadi
  nomor urut `#1`, `#2`, ... (kolom `ticketNo` AUTO_INCREMENT), dan urutan baru "Nomor urut". Saat start pertama,
  tiket lama diberi nomor sesuai urutan `createdAt`. Image sudah di Docker Hub, **belum di-deploy ke EC2**
  (CloudShell dan ekstensi Chrome terputus).

EC2 v1 (`i-08820b2febe90830f`) sudah di-terminate. v2, v3, dan v4 masih berjalan.

Deploy v5 dari CloudShell (password tidak diketik ulang; User data diambil dari v2):

```bash
export AWS_DEFAULT_REGION=us-east-1; source ~/ticketing.env
aws ec2 describe-instance-attribute --instance-id i-00adb540a6410fb94 --attribute userData \
  --query UserData.Value --output text | base64 -d | sed 's#ticket-api:2#ticket-api:5#' > ~/ud5.sh
V5=$(aws ec2 run-instances --image-id resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 \
  --instance-type t3.micro \
  --network-interfaces "DeviceIndex=0,SubnetId=subnet-08a1e036eabc219c1,Groups=$APP_SG,AssociatePublicIpAddress=true" \
  --user-data file://$HOME/ud5.sh --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=ticket-api-v5}]' \
  --query 'Instances[0].InstanceId' --output text); rm -f ~/ud5.sh
aws ec2 wait instance-running --instance-ids $V5
aws ec2 describe-instances --instance-ids $V5 --query 'Reservations[0].Instances[0].PublicIpAddress' --output text
```

### Versi 6: live (2026-12-02)

Isi v5 (nomor urut, urutan "Nomor urut") ditambah: kolom ID polos (`#6`, tanpa kotak), waktu eksak
("02 Des, 21.17"; tanggal lengkap dan detik saat disorot).

| Resource | Nilai |
|---|---|
| Image | `docker.io/muhammadsyauqifittuqo/ticket-api:6` (`sha256:feafca863755ebfc8d4a317340f8cf8cd521ce2aa255eb0c229d7cfdee5724c2`) |
| EC2 | `i-0bc55fa911a5f253c` (`ticket-api-v6`) |
| Alamat | **http://32.200.23.252:3000** |
| Smoke test | **14 passed, 0 failed** |

v5 tidak pernah di-deploy. EC2 v2, v3, dan v4 masih berjalan sampai dihapus.

### Penutupan (2026-12-02)

Video demo selesai direkam di v6. Saat mau menghapus EC2, sesi lab sudah berakhir: konsol menolak
`ec2:DescribeInstances` karena policy `voc-cancel-cred` (kredensial sesi dicabut) dan CloudShell tidak bisa dibuat.
Keempat alamat aplikasi (v2, v3, v4, v6) sudah tidak menjawab. Penghapusan **belum terverifikasi**. Cek lagi di
sesi berikutnya: EC2 `ticket-api-v2`, `-v3`, `-v4`, `-v6`, RDS `ticketing-db`, security group `app-sg` dan `db-sg`,
serta subnet group `ticketing-db-subnets`.

### Penyebab kegagalan sebelumnya (2026-12-01, belum dipastikan)

Aplikasi baru membuka port 3000 **setelah** terhubung ke RDS, jadi kegagalan koneksi database
terlihat sebagai port yang tidak bisa diakses, bukan `503`.

- [ ] User data terisi dan `DB_HOST` sudah berisi endpoint asli
- [ ] Password di User data sama dengan password RDS
- [ ] RDS **Available**, DB name `tickets`, VPC sama dengan EC2
- [ ] `db-sg` mengizinkan 3306 dari `app-sg`
- [ ] EC2 memakai `app-sg`, dan `app-sg` membuka 3000 dari `0.0.0.0/0`
- [ ] Outbound `app-sg` terbuka, supaya EC2 bisa memasang Docker dan menarik image
- [ ] Uji memakai Public IP instance yang **baru** dan port `:3000`

**Bukti berikutnya:** EC2 → instance → **Actions → Monitor and troubleshoot → Get system log**.

| Isi system log | Artinya |
|---|---|
| `database ready` dan `listening` | Aplikasi jalan, periksa `app-sg` dan Public IP |
| `ENOTFOUND` | Endpoint salah atau belum diganti |
| `ETIMEDOUT` | `db-sg` atau VPC salah, atau RDS belum siap |
| `ER_ACCESS_DENIED_ERROR` | Password atau username salah |
| `ER_BAD_DB_ERROR` | Database `tickets` belum dibuat |
| `No such container` | Container gagal dibuat, periksa image dan jaringan keluar |

### Bersih-bersih

Terminate EC2 yang tidak dipakai. Kalau belum dilanjutkan, stop RDS supaya budget lab tidak habis.
