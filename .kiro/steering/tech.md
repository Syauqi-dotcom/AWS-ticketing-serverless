---
inclusion: always
---
# Tech stack
- Node.js 20, Express 4, mysql2 (promise pool). CommonJS. gsap, motion and lenis are runtime
  dependencies only so Express can serve their browser builds to the web UI; nothing server-side imports them.
- Tests: built-in `node:test`, run with `npm test` in `app/`. Routes are tested against the
  in-memory repository (`memoryRepository`), so tests need no database.
- Logging: JSON lines via `src/logger.js` (CloudWatch Logs Insights friendly). No `console.log`.
- Container: `node:20-alpine`, non-root `node` user, built with `--platform linux/amd64`.
- Infra (as-built, Learner Lab): Docker Hub image → EC2 `t3.micro` + Docker (User data `infra/user-data.sh.tpl`)
  → RDS MySQL private. Deployed by `scripts/deploy-ec2.sh`, removed by `scripts/cleanup.sh`.
  ECR, ECS, Secrets Manager and IAM role creation are denied in the lab; the ECS/CloudFormation plan is archived in `rencana-awal-ecs/`.

## Conventions
- All SQL goes through `src/repository.js` with `?` placeholders. Dynamic column names only
  from the `UPDATABLE` allow-list.
- Validation lives in `src/validation.js`; routes stay thin.
- Never commit secrets. The RDS password is typed at deploy time (`read -s`) and passed to the
  container as an env var through EC2 User data; it never appears in the repo.
- Every new endpoint or error path gets a test and a line in `scripts/smoke-test.sh`.
