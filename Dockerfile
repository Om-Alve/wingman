# syntax=docker/dockerfile:1

# The relay image. Build from the repository root:
#   docker build -t wingman-relay .
# Configuration comes from environment variables at run time. Nothing secret is copied in:
# .dockerignore lets through only the relay and shared sources.

# node:sqlite needs no flag from Node 22.13.
FROM node:22-alpine AS base

# Gathers the relay, @wingman/shared, and the relay's own dependencies into /relay, at the versions
# in the lockfile. `pnpm install --filter` would also bring the root's lint and test tools.
# tsx comes along because the relay runs its TypeScript directly; there is no build step.
FROM base AS deps
WORKDIR /repo
RUN corepack enable
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm --config.inject-workspace-packages=true --filter @wingman/relay deploy /relay

FROM base
ENV NODE_ENV=production \
    PORT=8787 \
    DATABASE_PATH=/data/wingman.db
# Two levels deep, as in the repository: the relay's tsconfig extends the one two levels up.
WORKDIR /app/apps/relay
COPY tsconfig.base.json /app/
COPY --from=deps /relay .
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health" || exit 1
# What `pnpm --filter @wingman/relay start` runs, without pnpm and the tsx launcher in between,
# so the relay is the process that receives SIGTERM and shuts down cleanly.
CMD ["node", "--import", "tsx", "src/main.ts"]
