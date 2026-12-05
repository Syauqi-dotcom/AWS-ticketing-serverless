#!/usr/bin/env bash
# Deploy as-built: security group -> RDS MySQL (privat) -> EC2 + Docker yang menarik image dari Docker Hub.
# Jalankan di AWS CloudShell (us-east-1). Tidak membuat IAM role, ECR, ECS, atau Secrets Manager.
#
#   ./scripts/deploy-ec2.sh
#   IMAGE=docker.io/<user>/ticket-api:6 ALLOWED_CIDR=203.0.113.7/32 ./scripts/deploy-ec2.sh
#
# Password RDS diketik saat diminta (tidak tampil, tidak disimpan ke file).
# Resource yang sudah ada dipakai ulang, jadi skrip aman dijalankan ulang.
set -euo pipefail
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${IMAGE:-docker.io/muhammadsyauqifittuqo/ticket-api:6}"
ALLOWED_CIDR="${ALLOWED_CIDR:-0.0.0.0/0}"
DB_ID=ticketing-db
DB_SUBNETS=ticketing-db-subnets
TAG='Key=Project,Value=lab-ticketing'
STATE="$HOME/ticketing.env"   # ID resource (tanpa password), dipakai cleanup.sh dan evidence.sh

log() { printf '\n== %s\n' "$*"; }

VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
[[ "$VPC" == vpc-* ]] || { echo "Default VPC tidak ditemukan"; exit 1; }
# Subnet default, tanpa us-east-1e (db.t3.micro / t3.micro sering tidak tersedia di sana)
mapfile -t SUBNETS < <(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true \
  --query 'Subnets[?AvailabilityZone!=`us-east-1e`].[SubnetId]' --output text | sort)
log "VPC $VPC, subnet: ${SUBNETS[*]}"

sg_id() {
  aws ec2 describe-security-groups --filters Name=vpc-id,Values="$VPC" Name=group-name,Values="$1" \
    --query 'SecurityGroups[0].GroupId' --output text
}

log "Security group"
APP_SG=$(sg_id app-sg)
if [[ "$APP_SG" == None ]]; then
  APP_SG=$(aws ec2 create-security-group --group-name app-sg --description 'ticket-api HTTP 3000' --vpc-id "$VPC" \
    --tag-specifications "ResourceType=security-group,Tags=[{$TAG}]" --query GroupId --output text)
  aws ec2 authorize-security-group-ingress --group-id "$APP_SG" --protocol tcp --port 3000 --cidr "$ALLOWED_CIDR" >/dev/null
fi
DB_SG=$(sg_id db-sg)
if [[ "$DB_SG" == None ]]; then
  DB_SG=$(aws ec2 create-security-group --group-name db-sg --description 'MySQL only from app-sg' --vpc-id "$VPC" \
    --tag-specifications "ResourceType=security-group,Tags=[{$TAG}]" --query GroupId --output text)
  aws ec2 authorize-security-group-ingress --group-id "$DB_SG" --protocol tcp --port 3306 --source-group "$APP_SG" >/dev/null
fi
echo "app-sg $APP_SG (3000 dari $ALLOWED_CIDR) · db-sg $DB_SG (3306 hanya dari app-sg)"

log "RDS $DB_ID"
if aws rds describe-db-instances --db-instance-identifier "$DB_ID" >/dev/null 2>&1; then
  echo "sudah ada, dipakai ulang"
  read -rsp "Password master RDS yang sudah dipakai: " DB_PASSWORD; echo
else
  read -rsp "Buat password master RDS (min. 8 karakter, tanpa / @ \" spasi '): " DB_PASSWORD; echo
  [[ ${#DB_PASSWORD} -ge 8 ]] || { echo "Password terlalu pendek"; exit 1; }
  aws rds describe-db-subnet-groups --db-subnet-group-name "$DB_SUBNETS" >/dev/null 2>&1 ||
    aws rds create-db-subnet-group --db-subnet-group-name "$DB_SUBNETS" \
      --db-subnet-group-description 'ticketing RDS, tanpa us-east-1e' --subnet-ids "${SUBNETS[@]}" --tags "$TAG" >/dev/null
  aws rds create-db-instance --db-instance-identifier "$DB_ID" --engine mysql \
    --db-instance-class db.t3.micro --allocated-storage 20 --storage-type gp2 \
    --master-username admin --master-user-password "$DB_PASSWORD" --db-name tickets \
    --vpc-security-group-ids "$DB_SG" --db-subnet-group-name "$DB_SUBNETS" \
    --no-publicly-accessible --backup-retention-period 0 --no-multi-az \
    --no-deletion-protection --tags "$TAG" >/dev/null
  echo "dibuat, menunggu Available (5-10 menit)..."
fi
aws rds wait db-instance-available --db-instance-identifier "$DB_ID"
DB_HOST=$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].Endpoint.Address' --output text)
echo "endpoint $DB_HOST"

log "EC2 (image $IMAGE)"
UD=$(mktemp); trap 'rm -f "$UD"' EXIT
sed -e "s#__DB_HOST__#$DB_HOST#" -e "s#__IMAGE__#$IMAGE#" "$ROOT_DIR/infra/user-data.sh.tpl" |
  DB_PASSWORD="$DB_PASSWORD" awk '{gsub(/__DB_PASSWORD__/, ENVIRON["DB_PASSWORD"]); print}' > "$UD"
unset DB_PASSWORD
INSTANCE=$(aws ec2 run-instances \
  --image-id resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 \
  --instance-type t3.micro \
  --network-interfaces "DeviceIndex=0,SubnetId=${SUBNETS[0]},Groups=$APP_SG,AssociatePublicIpAddress=true" \
  --metadata-options HttpTokens=required \
  --user-data "file://$UD" \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=ticket-api},{$TAG}]" \
  --query 'Instances[0].InstanceId' --output text)
rm -f "$UD"
aws ec2 wait instance-running --instance-ids "$INSTANCE"
IP=$(aws ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)

cat > "$STATE" <<EOF
VPC=$VPC
APP_SG=$APP_SG
DB_SG=$DB_SG
DB_ID=$DB_ID
DB_HOST=$DB_HOST
INSTANCE=$INSTANCE
URL=http://$IP:3000
EOF
log "Selesai"
echo "EC2 $INSTANCE, URL http://$IP:3000 (aplikasi siap ~2 menit setelah boot)"
echo "ID resource disimpan di $STATE (tanpa password)."
echo "Uji: ./scripts/smoke-test.sh http://$IP:3000"
