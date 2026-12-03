ARG NODE_IMAGE=node:26-alpine
ARG PLAYWRIGHT_IMAGE=scratch
ARG PNPM_VERSION=10.33.2
FROM ${NODE_IMAGE} AS acceptance-artifact-permissions
RUN apk add --no-cache acl && mkdir -p /var/lib/concord-artifacts && chown 1000:1000 /var/lib/concord-artifacts
USER 1000:1000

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

FROM build AS workbench-daemon
WORKDIR /app/packages/agents
RUN cp "$(node --input-type=module -e 'import {localDaemon} from "@earendil-works/pi-env"; console.log(localDaemon())')" /opt/pi-env

FROM ${NODE_IMAGE} AS workbench-guest
RUN apk add --no-cache git tar coreutils findutils
COPY --from=workbench-daemon /opt/pi-env /opt/pi-env
USER 65534:65534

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
RUN apk add --no-cache git && mkdir -p /var/lib/concord-worktrees/agentsview-pi && chown -R 1000:1000 /var/lib/concord-worktrees
USER 1000:1000
EXPOSE 4100
CMD ["sh", "-c", "node packages/database/dist/migrate.js && node --enable-source-maps apps/api/dist/server.js"]

FROM runtime AS worker
CMD ["node", "--enable-source-maps", "apps/worker/dist/worker.js"]

FROM runtime AS runner
USER root
RUN apk add --no-cache git util-linux && mkdir -p /var/lib/concord-runner && chown node:node /var/lib/concord-runner
USER node
EXPOSE 4102
CMD ["node", "--enable-source-maps", "apps/runner/dist/server.js"]

FROM ${PLAYWRIGHT_IMAGE} AS browser
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/tests ./tests
COPY --from=build /app/scripts ./scripts
COPY playwright.command-runtime.config.ts playwright.config.ts ./
USER 1000:1000
ENTRYPOINT ["node", "scripts/concord-setup/browser-entrypoint.mjs"]
