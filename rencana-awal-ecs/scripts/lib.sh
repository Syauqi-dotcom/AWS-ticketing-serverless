# shellcheck shell=bash
# shellcheck disable=SC2034  # variables are used by the scripts that source this file
# Shared settings for deploy/teardown/smoke scripts. Override with env vars.
export AWS_REGION="${AWS_REGION:-us-east-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
STACK_NAME="${STACK_NAME:-ticketing}"
REPO_NAME="${REPO_NAME:-ticket-api}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="$ROOT_DIR/.deploy"

log()  { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

require() {
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null || fail "'$cmd' is not installed"
  done
}

check_credentials() {
  ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" \
    || fail "AWS credentials missing or expired. Copy fresh ones from the lab's 'AWS Details' panel into ~/.aws/credentials."
  export ACCOUNT_ID
}

# Public IP of the first RUNNING task of the service (changes every time a task restarts).
task_public_ip() {
  local cluster="$1" task eni
  task="$(aws ecs list-tasks --cluster "$cluster" --service-name ticket-api \
          --desired-status RUNNING --query 'taskArns[0]' --output text)"
  [[ "$task" == "None" || -z "$task" ]] && return 1
  eni="$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task" \
         --query "tasks[0].attachments[0].details[?name=='networkInterfaceId'].value" --output text)"
  aws ec2 describe-network-interfaces --network-interface-ids "$eni" \
    --query 'NetworkInterfaces[0].Association.PublicIp' --output text
}
