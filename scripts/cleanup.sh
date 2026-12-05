#!/usr/bin/env bash
# Hapus SEMUA resource berbayar proyek ini, urutan terbalik dari deploy:
#   EC2 ticket-api* -> RDS ticketing-db -> DB subnet group -> db-sg -> app-sg
# Jalankan di AWS CloudShell (us-east-1) setelah bukti pengujian dan rekaman video selesai.
#   ./scripts/cleanup.sh          # menampilkan daftar, lalu minta konfirmasi "hapus"
#   ./scripts/cleanup.sh --check  # hanya menampilkan sisa resource, tidak menghapus
set -uo pipefail
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
DB_ID=ticketing-db
DB_SUBNETS=ticketing-db-subnets
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)

# Semua instance proyek: tag Project=lab-ticketing, atau Name berawalan ticket-api (v1 s.d. v6 dibuat manual)
list_instances() {
  { aws ec2 describe-instances --filters Name=tag:Project,Values=lab-ticketing \
      Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId' --output text
    aws ec2 describe-instances --filters 'Name=tag:Name,Values=ticket-api*' \
      Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId' --output text
  } | tr '\t' '\n' | grep . | sort -u
}
sg_id() {
  aws ec2 describe-security-groups --filters Name=vpc-id,Values="$VPC" Name=group-name,Values="$1" \
    --query 'SecurityGroups[0].GroupId' --output text
}

mapfile -t INSTANCES < <(list_instances)
RDS=$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].DBInstanceStatus' --output text 2>/dev/null || echo none)
SUBNET_GROUP=$(aws rds describe-db-subnet-groups --db-subnet-group-name "$DB_SUBNETS" --query 'DBSubnetGroups[0].DBSubnetGroupName' --output text 2>/dev/null || echo none)
APP_SG=$(sg_id app-sg); DB_SG=$(sg_id db-sg)

echo "Resource proyek di $AWS_DEFAULT_REGION:"
echo "  EC2            : ${INSTANCES[*]:-tidak ada}"
echo "  RDS            : $DB_ID ($RDS)"
echo "  DB subnet group: $SUBNET_GROUP"
echo "  Security group : app-sg=$APP_SG db-sg=$DB_SG"

if [[ ${#INSTANCES[@]} -eq 0 && "$RDS" == none && "$SUBNET_GROUP" == none && "$APP_SG" == None && "$DB_SG" == None ]]; then
  echo "BERSIH: tidak ada resource proyek yang tersisa."; exit 0
fi
[[ "${1:-}" == --check ]] && { echo "Masih ada resource (lihat di atas)."; exit 1; }

read -rp "Ketik 'hapus' untuk menghapus semua yang di atas: " ok
[[ "$ok" == hapus ]] || { echo "Dibatalkan."; exit 1; }

if [[ ${#INSTANCES[@]} -gt 0 ]]; then
  echo "Terminate EC2 ${INSTANCES[*]}"
  aws ec2 terminate-instances --instance-ids "${INSTANCES[@]}" >/dev/null
fi
if [[ "$RDS" != none ]]; then
  echo "Hapus RDS $DB_ID (tanpa final snapshot)"
  aws rds delete-db-instance --db-instance-identifier "$DB_ID" --skip-final-snapshot --delete-automated-backups >/dev/null
fi
if [[ ${#INSTANCES[@]} -gt 0 ]]; then aws ec2 wait instance-terminated --instance-ids "${INSTANCES[@]}"; echo "EC2 terminated"; fi
if [[ "$RDS" != none ]]; then echo "Menunggu RDS terhapus (5-10 menit)..."; aws rds wait db-instance-deleted --db-instance-identifier "$DB_ID"; echo "RDS terhapus"; fi
[[ "$SUBNET_GROUP" != none ]] && aws rds delete-db-subnet-group --db-subnet-group-name "$DB_SUBNETS" && echo "DB subnet group terhapus"
# db-sg merujuk app-sg, jadi dihapus lebih dulu. ENI EC2/RDS kadang perlu beberapa detik untuk lepas.
for name in db-sg app-sg; do
  id=$(sg_id "$name"); [[ "$id" == None ]] && continue
  for _ in 1 2 3 4 5 6; do aws ec2 delete-security-group --group-id "$id" 2>/dev/null && { echo "$name terhapus"; break; }; sleep 10; done
done
rm -f "$HOME/ticketing.env"

echo; exec "$0" --check
