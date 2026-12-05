#!/bin/bash
# EC2 User data (dijalankan sekali, saat boot pertama). scripts/deploy-ec2.sh mengisi
# __DB_HOST__, __DB_PASSWORD__, dan __IMAGE__ lalu mengirimnya ke EC2. Jangan isi password di file ini.
dnf install -y docker
systemctl enable --now docker
docker run -d --name ticket-api --restart unless-stopped -p 3000:3000 \
  -e PORT=3000 \
  -e DB_HOST='__DB_HOST__' \
  -e DB_USER='admin' \
  -e DB_NAME='tickets' \
  -e DB_PASSWORD='__DB_PASSWORD__' \
  __IMAGE__
sleep 60
# Log container ke EC2 system log (konsol: Actions -> Monitor and troubleshoot -> Get system log)
docker logs ticket-api > /dev/console 2>&1
