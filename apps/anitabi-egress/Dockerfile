# The anitabi egress service (#1792). Build context is the REPOSITORY ROOT
# (the `deploy:fly` script uploads it); the image is a single self-contained
# bundle — the service has no runtime dependencies beyond Node itself, no
# product data, no data-plane credential, and no write path beyond the ceiling's
# own window (#1810), kept in an external store the service reaches over TCP
# (#1824).
#
#   docker build -f apps/anitabi-egress/Dockerfile .

FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install -g corepack && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/anitabi-egress/package.json apps/anitabi-egress/
RUN pnpm install --frozen-lockfile --filter anitabi-egress --ignore-scripts
# Only what the bundle is built from: a deploy uploads the operator's own
# checkout, whose node_modules must not land on the one installed above.
COPY apps/anitabi-egress/anitabi-api-surface.json apps/anitabi-egress/
COPY apps/anitabi-egress/src apps/anitabi-egress/src
RUN pnpm --filter anitabi-egress build

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/anitabi-egress/dist/server.mjs server.mjs
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
