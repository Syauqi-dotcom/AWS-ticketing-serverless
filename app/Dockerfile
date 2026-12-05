# syntax=docker/dockerfile:1
# Build for EC2 x86_64:  docker build --platform linux/amd64 -t ticket-api .

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:20-alpine
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public

USER node
EXPOSE 3000

# Docker on EC2 and locally reports the container as healthy/unhealthy with this.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

# exec form: node is PID 1 and receives SIGTERM from `docker stop` directly
CMD ["node", "src/server.js"]
