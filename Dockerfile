ARG NODE_IMAGE=node:26-alpine
ARG PNPM_VERSION=10.33.2
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=10.33.2
WORKDIR /app
RUN npm install --global pnpm@${PNPM_VERSION}
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY tests ./tests
COPY scripts ./scripts
RUN --mount=type=cache,id=concord-pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN pnpm build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
ARG PNPM_VERSION=10.33.2
RUN npm install --global pnpm@${PNPM_VERSION}
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
COPY --from=build /app/tests ./tests
COPY --from=build /app/scripts ./scripts
RUN mkdir -p /var/lib/concord-artifacts && chown -R 1000:1000 /app /var/lib/concord-artifacts
USER 1000:1000

FROM runtime AS api
USER root
RUN apk add --no-cache git flock \
    && flock -x -w 0 3 3</var/lib/concord-artifacts \
    && mkdir -p /var/lib/concord-worktrees/scoped-agentsview \
    && chown -R 1000:1000 /var/lib/concord-worktrees
USER 1000:1000
EXPOSE 4100
CMD ["sh", "-c", "node packages/database/dist/migrate.js && node --enable-source-maps apps/api/dist/server.js"]

FROM runtime AS worker
CMD ["node", "--enable-source-maps", "apps/worker/dist/worker.js"]

FROM runtime AS runner
USER root
RUN apk add --no-cache git util-linux qemu-system-x86_64 util-linux-misc e2fsprogs coreutils tar \
    && mkdir -p /var/lib/concord-runner \
    && chown node:node /var/lib/concord-runner
USER node
RUN node --input-type=module -e 'import { requireCommandHostTools } from "./apps/runner/dist/command-host-tools.js"; await requireCommandHostTools()'
EXPOSE 4102
CMD ["node", "--enable-source-maps", "apps/runner/dist/server.js"]
