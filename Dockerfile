FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY tests ./tests
RUN --mount=type=cache,id=concord-pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN pnpm build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
COPY --from=build /app/tests ./tests

FROM runtime AS api
EXPOSE 4100
CMD ["sh", "-c", "node packages/database/dist/migrate.js && node apps/api/dist/server.js"]

FROM runtime AS worker
CMD ["node", "apps/worker/dist/worker.js"]

FROM runtime AS runner
RUN apk add --no-cache git util-linux docker-cli && mkdir -p /var/lib/concord-runner && chown node:node /var/lib/concord-runner
USER node
EXPOSE 4102
CMD ["node", "apps/runner/dist/server.js"]
