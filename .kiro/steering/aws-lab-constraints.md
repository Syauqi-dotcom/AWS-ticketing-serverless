---
inclusion: always
---
# AWS Academy lab constraints (read before proposing any AWS change)
- Region `us-east-1`, default VPC only. Do not touch resources the lab created.
- **No IAM creation.** Never add `AWS::IAM::*` resources or "create new role" steps.
  Use the existing `LabRole` (`arn:aws:iam::<account>:role/LabRole`) for task execution and task role.
- `ec2:RunInstances` was denied in the course lab; that is why compute is ECS Fargate.
- Credentials are temporary (session token, ~4 h). If a call fails with ExpiredToken,
  refresh `~/.aws/credentials` from the lab's "AWS Details" panel; do not change code.
- Budget is limited: smallest sizes (0.25 vCPU / 0.5 GB Fargate, db.t3.micro, 20 GB gp2,
  single-AZ, no backups, 7-day log retention). Always offer `scripts/teardown.sh` at the end.
- Avoid `us-east-1e` for RDS/Fargate subnets (instance types missing there).
- Prefer looking things up with the `aws-docs` MCP server over guessing service limits.
