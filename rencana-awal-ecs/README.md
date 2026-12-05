# Arsip: rencana awal ECS Fargate (tidak dipakai)

Isi folder ini adalah rencana pertama proyek: image di **Amazon ECR**, container di **Amazon ECS (Fargate)**
sebagai service yang self-healing, password di **AWS Secrets Manager**, log di **CloudWatch Logs**, semuanya
dalam satu stack CloudFormation (`infra/ticketing.yaml`, dijalankan oleh `scripts/deploy.sh`).

Rencana ini **tidak bisa dijalankan di AWS Academy Learner Lab** karena kebijakan IAM lab menolak
`ecr:CreateRepository`, `ecs:CreateCluster`, dan `secretsmanager:CreateSecret`. Arsitektur yang benar-benar
dibangun (as-built) adalah Docker Hub → EC2 + Docker → RDS MySQL; lihat [README utama](../README.md).

File disimpan apa adanya sebagai dokumentasi desain dan sebagai langkah lanjut di akun AWS biasa.
Path di dalam skrip mengacu ke struktur repo lama (`infra/`, `scripts/` di root), jadi tidak dijalankan dari sini.

| File | Isi |
|---|---|
| `architecture-ecs-fargate.png` | diagram rencana awal |
| `aws-ticketing-container-architecture.drawio` | sumber diagram rencana awal |
| `infra/ticketing.yaml` | CloudFormation: SG, RDS + secret, log group, ECS cluster/task/service |
| `scripts/deploy.sh`, `teardown.sh`, `lib.sh` | deploy & hapus stack |
| `AWS-ACADEMY-SANDBOX.md` | panduan deploy otomatis versi ECS |
