---
inclusion: always
---
# Repository layout
```
app/                 ticket-api container
  src/server.js      entry: env check, DB pool, retrying schema init, graceful SIGTERM
  src/app.js         createApp(repo): middleware, /health, error handlers
  src/routes/        HTTP routes (thin)
  src/validation.js  input rules
  src/repository.js  MySQL + in-memory implementations of the same interface
  test/              node:test suites
infra/user-data.sh.tpl EC2 User data template (no password)
scripts/             deploy-ec2.sh, cleanup.sh, smoke-test.sh, evidence.sh
docs/                as-built diagram, TESTING.md, console guide, evidence logs, screenshots
rencana-awal-ecs/    archived ECS Fargate / CloudFormation plan (blocked in the lab)
.kiro/               steering, MCP config, hooks
```
