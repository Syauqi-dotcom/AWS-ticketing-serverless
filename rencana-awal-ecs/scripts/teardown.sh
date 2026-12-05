#!/usr/bin/env bash
# Delete everything this project created, to stop spending lab budget.
#   ./scripts/teardown.sh             # delete stack (ECS, RDS, SGs, logs) and the ECR repo
#   ./scripts/teardown.sh --keep-ecr  # keep pushed images for the next session
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "$0")/lib.sh"
require aws
check_credentials

log "Deleting stack ${STACK_NAME} (RDS deletion takes ~5-10 min)"
aws cloudformation delete-stack --stack-name "$STACK_NAME"
aws cloudformation wait stack-delete-complete --stack-name "$STACK_NAME" \
  || fail "Delete did not finish. See: aws cloudformation describe-stack-events --stack-name ${STACK_NAME} --max-items 15"

if [[ "${1:-}" != "--keep-ecr" ]]; then
  log "Deleting ECR repository ${REPO_NAME} and its images"
  aws ecr delete-repository --repository-name "$REPO_NAME" --force >/dev/null 2>&1 || true
fi
rm -rf "$STATE_DIR"
log "Done. Nothing from this project is left running."
