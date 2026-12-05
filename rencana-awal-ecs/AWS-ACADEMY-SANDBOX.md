# Deploy ke Sandbox AWS Academy (Learner Lab): Langkah demi Langkah

Panduan ini membawamu dari sesi Learner Lab AWS Academy yang baru dibuka sampai ticket API
berjalan dan teruji, lalu kembali ke biaya nol. Ikuti langkahnya berurutan. Semua perintah
dijalankan dari root repositori kecuali disebutkan lain.

**Yang akan dibuat (semua di `us-east-1`, default VPC):**

| Resource | Nama | Ukuran |
|---|---|---|
| Repositori ECR | `ticket-api` | image milikmu, scan-on-push |
| Stack CloudFormation | `ticketing` | menampung semua resource di bawah |
| Cluster + service ECS | `ticketing-cluster` / `ticket-api` | 1 task Fargate, 0,25 vCPU / 0,5 GB |
| RDS MySQL | tag `ticketing-db` | `db.t3.micro`, 20 GB, single-AZ, **tidak publik** |
| Secret Secrets Manager | dibuat oleh RDS | password master DB |
| Security group | `app-sg`, `db-sg` | 3000 dari internet; 3306 hanya dari `app-sg` |
| Log group CloudWatch | `/ecs/ticketing/ticket-api` | retensi 7 hari |

**Waktu:** sekitar 20 menit untuk pertama kali (sebagian besar untuk pembuatan RDS).
**Biaya:** selama ada, RDS adalah biaya terbesar. Jalankan teardown (Langkah 9) setelah selesai.

---

## Langkah 1: Mulai sesi sandbox

1. Masuk ke **awsacademy.instructure.com** dan buka kursusmu.
2. Buka **Modules → Launch AWS Academy Learner Lab** (sandbox-nya).
3. Klik **Start Lab**. Tunggu sampai titik di sebelah **AWS** berwarna **hijau** (1–3 menit).
4. Klik **AWS** untuk membuka konsol di tab baru. Pastikan region di kanan atas
   **N. Virginia (us-east-1)**.
5. Biarkan tab lab tetap terbuka. Tab itu menampilkan sisa waktu sesi (default 4 jam).
   Saat waktunya habis, kredensial berhenti berfungsi, tetapi **resource-mu tetap berjalan dan tetap memakan budget**.

## Langkah 2: Siapkan laptop (sekali saja)

Dibutuhkan Git, Docker, dan AWS CLI v2. Node.js 20 hanya diperlukan untuk menjalankan unit test.

```bash
# Linux (x86_64): AWS CLI v2
curl -sSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip
unzip -q awscliv2.zip && sudo ./aws/install && rm -rf aws awscliv2.zip
aws --version          # aws-cli/2.x

docker version         # daemon harus berjalan
docker buildx version  # dibutuhkan untuk --platform linux/amd64
```

macOS: `brew install awscli`, lalu pasang Docker Desktop. Windows: pakai WSL2 (Ubuntu) dan jalankan semuanya di dalamnya.

## Langkah 3: Hubungkan CLI ke sandbox (setiap sesi)

Sandbox memberikan kredensial **sementara** yang berubah setiap kali kamu klik Start Lab.

1. Di tab lab, klik **AWS Details → AWS CLI: Show**.
2. Salin seluruh bloknya. Diawali `[default]` dan berisi tiga baris: key id, secret key, dan session token.
3. Tempel ke `~/.aws/credentials`, **menggantikan** isi yang lama:

   ```bash
   mkdir -p ~/.aws
   nano ~/.aws/credentials      # tempel, simpan (Ctrl+O, Enter), keluar (Ctrl+X)
   chmod 600 ~/.aws/credentials
   printf '[default]\nregion = us-east-1\noutput = json\n' > ~/.aws/config
   ```

4. Verifikasi:

   ```bash
   aws sts get-caller-identity
   ```

   Harus muncul `Arn` yang mengandung `assumed-role/voclabs/...`. Kalau muncul `ExpiredToken`
   atau `InvalidClientTokenId`, ulangi langkah ini dengan kredensial baru.

> Jangan pernah meng-commit kredensial ini, dan jangan menempelkannya ke chat atau screenshot.
> `.gitignore` sudah mengecualikan `aws-credentials/`, `*.pem`, dan `.env`.

## Langkah 4: Ambil kode dan uji secara lokal

```bash
git clone https://github.com/Syauqi-dotcom/AWS-ticketing-serverless.git
cd AWS-ticketing-serverless

# Unit test (tidak butuh database)
(cd app && npm ci && npm test)          # harus: pass 8, fail 0

# Jalankan lengkap secara lokal: API + MySQL di Docker
docker compose up --build -d
./scripts/smoke-test.sh http://localhost:3000   # harus: 11 passed, 0 failed
docker compose down -v
```

Kalau uji lokal lulus, kegagalan apa pun di AWS nanti adalah masalah konfigurasi, bukan masalah kode.

## Langkah 5: Pengecekan awal di sandbox

Pengecekan ini hanya satu menit dan menangkap kejutan yang paling sering terjadi, sebelum kamu
menunggu 15 menit untuk sebuah stack:

```bash
# 1. Default VPC ada (mencetak vpc-...)
aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text

# 2. LabRole ada. AccessDenied di sini tidak masalah; NoSuchEntity yang bermasalah.
aws iam get-role --role-name LabRole --query Role.Arn --output text

# 3. MySQL 8.4 tersedia (mencetak versi seperti 8.4.x)
aws rds describe-db-engine-versions --engine mysql \
  --query "DBEngineVersions[?starts_with(EngineVersion,'8.4')].EngineVersion" --output text

# 4. ECS bisa dipakai (mencetak daftar, boleh kosong; AccessDenied = ECS diblokir)
aws ecs list-clusters
```

Kalau pengecekan 3 tidak mencetak apa-apa, pilih `8.0.x` terbaru dari
`aws rds describe-db-engine-versions --engine mysql --query 'DBEngineVersions[].EngineVersion'`
lalu berikan sebagai `DB_ENGINE_VERSION` di Langkah 6.

## Langkah 6: Deploy

```bash
./scripts/deploy.sh
```

Yang dilakukan skrip ini, berurutan:

1. Memeriksa kredensial, lalu mencari account ID, default VPC, dan subnet-subnetnya (melewati `us-east-1e`).
2. Membuat repositori ECR `ticket-api` kalau belum ada.
3. Login Docker ke ECR, build image untuk `linux/amd64`, memberi tag commit Git, lalu push.
4. Men-deploy `infra/ticketing.yaml` sebagai stack `ticketing`, dengan `LabRole` sebagai task role. Tidak ada resource IAM yang dibuat.
5. Menunggu sampai service ECS stabil, lalu mencetak URL publik dan menyimpannya ke `.deploy/url`.

Akhir yang diharapkan:

```
==> Deployed: http://54.x.x.x:3000
==> Next: ./scripts/smoke-test.sh
```

Progresnya bisa dipantau di konsol: **CloudFormation → Stacks → ticketing → Events**.

**Opsi** (environment variable, boleh digabung):

```bash
ALLOWED_CIDR="$(curl -s https://checkip.amazonaws.com)/32" ./scripts/deploy.sh   # hanya IP-mu yang bisa memanggil API
DB_ENGINE_VERSION=8.0.40 ./scripts/deploy.sh                                     # kalau 8.4 tidak tersedia
DB_PASSWORD_MODE=Plain DB_PASSWORD='<PASSWORD_RDS>' ./scripts/deploy.sh          # kalau Secrets Manager diblokir
```

## Langkah 7: Uji di AWS

```bash
./scripts/smoke-test.sh          # memakai URL di .deploy/url
```

Yang diharapkan: `Result: 11 passed, 0 failed`. Untuk mencoba manual:

```bash
URL=$(cat .deploy/url)
curl -s -X POST $URL/tickets -H 'Content-Type: application/json' \
  -d '{"title":"Projector in room 2 flickers","priority":"medium"}'
curl -s $URL/tickets/<ticketId>
curl -s -X PUT $URL/tickets/<ticketId> -H 'Content-Type: application/json' -d '{"status":"closed"}'
```

Baca log aplikasi (baris JSON):

```bash
aws logs tail /ecs/ticketing/ticket-api --since 30m --follow
```

## Langkah 8: Kumpulkan bukti (untuk laporan)

Simpan screenshot ke `docs/evidence/`. **Samarkan account ID dan email** sebelum dibagikan.

- [ ] ECR → repositori `ticket-api` dengan tag image yang sudah di-push
- [ ] CloudFormation → stack `ticketing` berstatus `CREATE_COMPLETE` / `UPDATE_COMPLETE`, beserta tab Resources
- [ ] ECS → cluster → service `ticket-api`: 1/1 task berjalan, health **Healthy**
- [ ] ECS → task definition: image URI, port 3000, 0,25 vCPU / 0,5 GB, `LabRole`
- [ ] RDS → database: **Available**, Publicly accessible **No**, `db.t3.micro`
- [ ] EC2 → Security Groups: `app-sg` inbound 3000, `db-sg` inbound 3306 dari `app-sg`
- [ ] Terminal: output `./scripts/smoke-test.sh` dengan 11 passed
- [ ] CloudWatch → log group `/ecs/ticketing/ticket-api` dengan baris `database ready` dan `listening`

## Langkah 9: Hentikan pemakaian budget

**Jeda (database dan datanya tetap ada, container dimatikan):**

```bash
DESIRED_COUNT=0 SKIP_BUILD=1 ./scripts/deploy.sh
```

RDS tetap memakan biaya selama dijeda. Jeda hanya menghemat biaya Fargate.

**Hapus semuanya (lakukan setelah selesai):**

```bash
./scripts/teardown.sh              # stack + RDS + log + repo ECR
./scripts/teardown.sh --keep-ecr   # simpan image untuk sesi berikutnya
```

Setelah itu, **CloudFormation → Stacks** tidak boleh lagi menampilkan stack `ticketing`, dan **RDS → Databases** harus kosong.
Lalu klik **End Lab** di tab lab.

## Langkah 10: Sesi berikutnya

1. Klik **Start Lab**, lalu ulangi **Langkah 3** (kredensial baru setiap sesi).
2. Lanjutkan tanpa build ulang: `SKIP_BUILD=1 ./scripts/deploy.sh`
   (atau `./scripts/deploy.sh` biasa kalau ada perubahan kode).
3. IP publik **berbeda setiap kali task menyala**. Selalu pakai URL yang dicetak skrip.

---

## Jika sebuah layanan ditolak (EC2, S3, Lambda, ECS, …)

Akun AWS Academy berjalan di bawah kebijakan lab yang memblokir sebagian layanan atau aksi.
Lab kursusmu sudah menolak `ec2:RunInstances`, dan itulah alasan proyek ini memakai ECS Fargate.
Penolakan terlihat seperti salah satu dari ini:

```
An error occurred (AccessDenied) ... is not authorized to perform: ec2:RunInstances ... with an explicit deny
An error occurred (UnauthorizedOperation) when calling the ... operation
User: arn:aws:sts::...:assumed-role/voclabs/... is not authorized to perform: lambda:CreateFunction
```

**1. Pastikan penyebabnya kebijakan, bukan sesimu.** Jalankan `aws sts get-caller-identity`.
Kalau perintah itu juga gagal, kredensialmu sudah kedaluwarsa (Langkah 3). Masalahnya bukan di layanan.

**2. Catat sebagai bukti.** Screenshot error di konsol atau simpan output CLI ke
`docs/evidence/`, misalnya `bukti-xx-<layanan>-denied.png`. Samarkan account ID.
Penolakan yang terdokumentasi adalah alasan yang sah di laporan untuk memilih layanan lain.

**3. Periksa apakah proyek ini memang butuh layanan itu:**

| Layanan / aksi yang ditolak | Dipakai proyek ini? | Yang harus dilakukan |
|---|---|---|
| **EC2** `RunInstances` (meluncurkan VM) | Tidak | Tidak perlu apa-apa. Fargate menjalankan container tanpa instance EC2. |
| **EC2** describe (`DescribeVpcs`, `DescribeSubnets`) | Ya, untuk deteksi otomatis di `deploy.sh` | Salin ID default VPC dan dua ID subnet dari **konsol VPC**, lalu jalankan `VPC_ID=vpc-... SUBNET_IDS=subnet-a,subnet-b ./scripts/deploy.sh`. Kalau `DescribeNetworkInterfaces` juga ditolak, baca IP publik di **ECS → Tasks → (task)**. |
| **EC2** `CreateSecurityGroup` | Ya (`app-sg`, `db-sg` di stack) | Wajib. Tidak ada jalan lain di dalam stack. Catat dan tanyakan ke dosen. |
| **S3** | Tidak. Template dikirim langsung (di bawah batas 51 KB), jadi tidak butuh bucket | Tidak perlu apa-apa. |
| **Lambda** | Tidak | Tidak perlu apa-apa. |
| **Secrets Manager** | Ya (mode password default) | `DB_PASSWORD_MODE=Plain DB_PASSWORD='...' ./scripts/deploy.sh` |
| **ECR** | Ya (penyimpanan image) | Push image ke registry publik seperti Docker Hub (`docker build --platform linux/amd64 -t <user>/ticket-api:1 app && docker push <user>/ticket-api:1`), lalu `IMAGE_URI=docker.io/<user>/ticket-api:1 ./scripts/deploy.sh`. |
| **CloudFormation** | Ya (seluruh stack) | Buat resource yang sama secara manual di konsol. `infra/ticketing.yaml` adalah daftar periksa persis untuk nama dan pengaturannya. |
| **ECS / Fargate** | Ya (komputasi) | Kalau **EC2 diizinkan**, jalankan image yang sama di instance EC2 dengan Docker (desain Track B awal). Kalau **keduanya** ditolak, container tidak bisa dijalankan di lab ini. Catat kedua penolakan dan tanyakan ke dosen lab atau track mana yang harus dipakai. |
| **RDS** | Ya (database) | Wajib untuk brief. Catat dan tanyakan ke dosen. |

**4. Jangan pernah mengakali penolakan** dengan membuat user IAM, role, atau access key, atau
dengan memakai akun orang lain. Kebijakan lab melarangnya, dan itu akan membuat buktimu tidak sah.
Kalau layanan yang wajib diblokir, hasil yang benar adalah blocker yang terdokumentasi beserta
keputusan dosen.

---

## Pemecahan masalah

| Gejala | Penyebab dan solusi |
|---|---|
| `ExpiredToken` / `InvalidClientTokenId` / `Unable to locate credentials` | Kredensial sesi kedaluwarsa atau tidak ada. Ulangi Langkah 3. |
| `AccessDenied` pada `ecs:CreateCluster` atau `ecr:CreateRepository` | Kamu sedang di lab kursus dengan kebijakan terbatas, bukan sandbox Learner Lab. Pakai Learner Lab, atau tanyakan ke dosen. |
| Stack gagal di `Database`: *Cannot find version 8.4* | Jalankan ulang dengan `DB_ENGINE_VERSION=<versi dari Langkah 5>`. |
| Status stack `ROLLBACK_COMPLETE` dan deploy menolak update | Pembuatan pertama yang gagal tidak bisa di-update. Jalankan `./scripts/teardown.sh --keep-ecr`, perbaiki penyebabnya, lalu deploy lagi. |
| Task berhenti dengan `ResourceInitializationError: unable to pull secrets` | `LabRole` tidak bisa membaca Secrets Manager di labmu. Deploy ulang dengan `DB_PASSWORD_MODE=Plain DB_PASSWORD='...'`. |
| Task berhenti dengan `CannotPullContainerError` | Tag image tidak ada di ECR, atau role tidak bisa menarik image. Cek ECR untuk tag di `.deploy/image`; deploy ulang tanpa `SKIP_BUILD`. |
| Log menunjukkan `exec format error` | Image dibuat untuk ARM. Skrip selalu memakai `--platform linux/amd64`; build ulang dengan opsi itu. |
| Log berulang `database not ready` lalu keluar | RDS masih menyala, atau `db-sg` tidak mengizinkan `app-sg`. ECS me-restart task secara otomatis; kalau terus berlanjut, cek security group. |
| Deployment otomatis di-rollback | Task baru gagal health check `/health` (circuit breaker). Baca `aws logs tail /ecs/ticketing/ticket-api --since 15m`. |
| `curl` timeout | IP berubah (task restart), atau `ALLOWED_CIDR` tidak mencakup IP-mu saat ini. Ambil IP baru: `SKIP_BUILD=1 ./scripts/deploy.sh`. |
| `Unable to assume the service linked role` (ECS) | Akun belum pernah memakai ECS. Buat satu cluster sembarang di konsol ECS (ini membuat role-nya), hapus, lalu deploy lagi. |

## Cadangan: konsol sebagai pengganti skrip deploy

Kalau skripnya tidak bisa dijalankan, template yang sama tetap bisa dipakai:

1. Build dan push image sendiri. **ECR → ticket-api → View push commands**, lalu tambahkan `--platform linux/amd64` ke perintah build.
2. Buka **CloudFormation → Create stack → Upload a template file**, lalu pilih `infra/ticketing.yaml`.
3. Isi parameternya:
   - Default VPC
   - Dua subnet di AZ yang berbeda (bukan `us-east-1e`)
   - `TaskRoleArn` = `arn:aws:iam::<account-id>:role/LabRole`
   - `ImageUri` = URI yang sudah di-push beserta tag-nya
4. Buat stack-nya.
5. Cari IP publik: **ECS → ticketing-cluster → ticket-api → Tasks → (task) → Public IP**.
