# Lab Facility Ticketing on AWS (Track B: Containers)

**Problem:** reports of broken lab facilities ("Wifi lab down") are sent over chat, get lost,
and nobody knows whether they were handled.
**Solution:** every report becomes a ticket with a priority and a status
(`open → in_progress → closed`), managed through a REST API running as a container on AWS.

```
Developer ──docker push──▶ Amazon ECR ──image pull──▶ Amazon ECS (Fargate) ──3306──▶ Amazon RDS MySQL (private)
Client ─────HTTP :3000──────────────────────────────▶ ticket-api task ──logs──▶ CloudWatch Logs
                                                       └─ DB password from Secrets Manager (RDS-managed)
```

![Architecture](docs/architecture.png)

## Quick start

| Goal | Command |
|---|---|
| Unit tests | `cd app && npm ci && npm test` |
| Run locally (API + MySQL) | `docker compose up --build` then `./scripts/smoke-test.sh http://localhost:3000` |
| Learn it by hand in the AWS console | **[docs/AWS-CONSOLE-GUIDE.md](docs/AWS-CONSOLE-GUIDE.md)** (no CLI needed) |
| Deploy to AWS Academy sandbox | `./scripts/deploy.sh`, full walkthrough in **[docs/AWS-ACADEMY-SANDBOX.md](docs/AWS-ACADEMY-SANDBOX.md)** |
| Test the deployment | `./scripts/smoke-test.sh` |
| Pause the container | `DESIRED_COUNT=0 SKIP_BUILD=1 ./scripts/deploy.sh` |
| Delete everything | `./scripts/teardown.sh` |

## API

| Operation | Request | Success |
|---|---|---|
| Create | `POST /tickets` `{"title", "description?", "priority?"}` | 201 + ticket (status always `open`) |
| Read | `GET /tickets/{id}` | 200 + ticket |
| Update | `PUT /tickets/{id}` any of `title, description, priority, status` | 200 + updated ticket |
| Delete | `DELETE /tickets/{id}` | 204 |
| Health | `GET /health` | 200 if the database answers, 503 otherwise |

Errors: **400** invalid input or malformed JSON · **404** unknown ticket or route ·
**500** unexpected (generic message to the client, full details in CloudWatch Logs).

`priority` ∈ `low | medium | high` (default `medium`); `status` ∈ `open | in_progress | closed`.

## AWS components

| Component | Role | Setting |
|---|---|---|
| Amazon ECR | Stores the image | repo `ticket-api`, scan on push, tagged by Git commit |
| Amazon ECS (Fargate) | Runs the container; a **service** restarts it if it crashes or fails `/health` | 0.25 vCPU / 0.5 GB, X86_64, port 3000, circuit-breaker rollback |
| Amazon RDS MySQL | Stores tickets | MySQL 8.4, `db.t3.micro`, single-AZ, not public, no backups (lab budget) |
| Secrets Manager | DB password, generated and stored by RDS, injected by ECS | fallback: plain env var (`DB_PASSWORD_MODE=Plain`) |
| Security groups | `app-sg`: 3000 from `AllowedCidr` · `db-sg`: 3306 only from `app-sg` | |
| CloudWatch Logs | JSON application logs | `/ecs/ticketing/ticket-api`, 7 days |
| IAM | **Nothing created.** The lab's `LabRole` is the task execution role and task role | |

Everything is defined in [`infra/ticketing.yaml`](infra/ticketing.yaml) (CloudFormation) and
deployed by [`scripts/deploy.sh`](scripts/deploy.sh).

**Known limits (by design, for the lab):** no HTTPS, no authentication, and the public IP
changes whenever the task restarts. A stable address and horizontal scaling would need an
Application Load Balancer plus ECS Service Auto Scaling. Those are the next step and are not deployed here.

## Repository layout

```
app/                 ticket-api (Node.js 20, Express, mysql2)
  src/               server.js, app.js, routes/, validation.js, repository.js, logger.js
  test/              node:test suite (in-memory repository, no DB needed)
  Dockerfile         multi-stage, non-root, healthcheck
infra/ticketing.yaml CloudFormation stack
scripts/             deploy.sh, smoke-test.sh, teardown.sh, lib.sh
docs/                architecture diagram, AWS Academy sandbox guide
.kiro/               Kiro steering docs, MCP config (aws-docs), agent hooks
.github/workflows/   CI: tests, image build, cfn-lint, shellcheck
compose.yaml         local API + MySQL
```

## Working with Kiro (workshop setup)

- **Steering** (`.kiro/steering/`): product rules, tech conventions, layout, and AWS lab constraints
  (no IAM creation, `LabRole`, `us-east-1`, budget sizes).
- **MCP** (`.kiro/settings/mcp.json`): `aws-docs` (`awslabs.aws-documentation-mcp-server`) is enabled.
  `aws-ecs` (`awslabs-ecs-mcp-server`, read-only) is included but disabled; set `"disabled": false` to use it.
  Needs [uv](https://docs.astral.sh/uv/) (`uvx --version`).
  Verify in the Kiro panel, or via **View → Output → "Kiro - MCP"**.
- **Hooks** (`.kiro/hooks/`): *Check AWS lab credentials* (manual, run before deploying) and
  *Run API tests on save* (on edits under `app/`).

## Security notes

- Never commit AWS credentials, `.env`, or key files (`.gitignore` covers them).
- Blur the account ID and email in screenshots before sharing.
- Narrow API access with `ALLOWED_CIDR=<your-ip>/32 ./scripts/deploy.sh`.
