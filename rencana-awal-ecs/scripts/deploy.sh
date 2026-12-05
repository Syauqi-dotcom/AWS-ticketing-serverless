#!/usr/bin/env bash
# Build the image, push it to ECR and deploy/update the CloudFormation stack.
#
#   ./scripts/deploy.sh                      # Secrets Manager mode (default)
#   DB_PASSWORD_MODE=Plain DB_PASSWORD='...' ./scripts/deploy.sh   # fallback
#
# Optional overrides: AWS_REGION, STACK_NAME, SUBNET_IDS (comma separated),
# ROLE_NAME (default LabRole), ALLOWED_CIDR, DESIRED_COUNT, DB_ENGINE_VERSION, SKIP_BUILD=1,
# VPC_ID (skip VPC lookup), IMAGE_URI (use an existing image, e.g. from a public registry; skips ECR).
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "$0")/lib.sh"

require aws docker
check_credentials
mkdir -p "$STATE_DIR"

ROLE_NAME="${ROLE_NAME:-LabRole}"
ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${ROLE_NAME}"
DB_PASSWORD_MODE="${DB_PASSWORD_MODE:-ManagedSecret}"
DESIRED_COUNT="${DESIRED_COUNT:-1}"
ALLOWED_CIDR="${ALLOWED_CIDR:-0.0.0.0/0}"
DB_ENGINE_VERSION="${DB_ENGINE_VERSION:-8.4}"
REGISTRY="${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"
TAG="$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"
# Uncommitted changes get a unique tag so ECS actually pulls the new image.
if [[ -n "$(git -C "$ROOT_DIR" status --porcelain -- app 2>/dev/null)" ]]; then
  TAG="${TAG}-dirty-$(date +%H%M%S)"
fi
EXTERNAL_IMAGE="${IMAGE_URI:-}"
IMAGE_URI="${EXTERNAL_IMAGE:-${REGISTRY}/${REPO_NAME}:${TAG}}"

log "Account ${ACCOUNT_ID}, region ${AWS_REGION}, stack ${STACK_NAME}"

# --- network: default VPC + its default subnets --------------------------------
VPC_ID="${VPC_ID:-$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true \
          --query 'Vpcs[0].VpcId' --output text)}"
[[ "$VPC_ID" == "None" ]] && fail "No default VPC in ${AWS_REGION}."
if [[ -z "${SUBNET_IDS:-}" ]]; then
  # us-east-1e is skipped: some instance types (incl. db.t3.micro) are not offered there.
  SUBNET_IDS="$(aws ec2 describe-subnets \
    --filters Name=vpc-id,Values="$VPC_ID" Name=default-for-az,Values=true \
    --query "Subnets[?AvailabilityZone!='us-east-1e'].SubnetId" --output text | tr '\t' ',')"
fi
[[ "$SUBNET_IDS" == *,* ]] || fail "Need at least two subnets; got '${SUBNET_IDS}'. Set SUBNET_IDS=subnet-a,subnet-b."
log "VPC ${VPC_ID}, subnets ${SUBNET_IDS}"

# --- image -------------------------------------------------------------------
if [[ -n "$EXTERNAL_IMAGE" ]]; then
  log "Using existing image ${IMAGE_URI} (no ECR, no build)"
elif ! aws ecr describe-repositories --repository-names "$REPO_NAME" >/dev/null 2>&1; then
  log "Creating ECR repository ${REPO_NAME}"
  aws ecr create-repository --repository-name "$REPO_NAME" \
    --image-scanning-configuration scanOnPush=true >/dev/null
fi

if [[ -n "$EXTERNAL_IMAGE" ]]; then
  :
elif [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  log "Logging in to ECR"
  aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
  log "Building ${IMAGE_URI} (linux/amd64)"
  docker build --platform linux/amd64 -t "$IMAGE_URI" "$ROOT_DIR/app"
  docker push "$IMAGE_URI"
else
  IMAGE_URI="$(cat "$STATE_DIR/image" 2>/dev/null)" || fail "SKIP_BUILD=1 but no previous image recorded."
  log "Reusing image ${IMAGE_URI}"
fi
echo "$IMAGE_URI" > "$STATE_DIR/image"

# --- stack -------------------------------------------------------------------
PARAMS=(
  "VpcId=${VPC_ID}"
  "SubnetIds=${SUBNET_IDS}"
  "TaskRoleArn=${ROLE_ARN}"
  "ImageUri=${IMAGE_URI}"
  "DesiredCount=${DESIRED_COUNT}"
  "AllowedCidr=${ALLOWED_CIDR}"
  "DBPasswordMode=${DB_PASSWORD_MODE}"
  "DBEngineVersion=${DB_ENGINE_VERSION}"
)
if [[ "$DB_PASSWORD_MODE" == "Plain" ]]; then
  [[ -n "${DB_PASSWORD:-}" ]] || fail "DB_PASSWORD_MODE=Plain needs DB_PASSWORD."
  PARAMS+=("DBPassword=${DB_PASSWORD}")
fi

log "Deploying stack (first run takes ~10-15 min, mostly RDS)"
aws cloudformation deploy \
  --stack-name "$STACK_NAME" \
  --template-file "$ROOT_DIR/infra/ticketing.yaml" \
  --parameter-overrides "${PARAMS[@]}" \
  --no-fail-on-empty-changeset \
  || fail "Stack deploy failed. See: aws cloudformation describe-stack-events --stack-name ${STACK_NAME} --max-items 15"

CLUSTER="$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='ClusterName'].OutputValue" --output text)"

if [[ "$DESIRED_COUNT" == "0" ]]; then
  log "DesiredCount=0: service paused, no URL."
  exit 0
fi

log "Waiting for the service to become stable"
aws ecs wait services-stable --cluster "$CLUSTER" --services ticket-api

IP="$(task_public_ip "$CLUSTER")" || fail "No running task found. Check: aws ecs describe-services --cluster ${CLUSTER} --services ticket-api"
URL="http://${IP}:3000"
echo "$URL" > "$STATE_DIR/url"
log "Deployed: ${URL}"
log "Next: ./scripts/smoke-test.sh"
