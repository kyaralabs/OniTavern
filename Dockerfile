# Pin the Node major so an LTS change upstream does not silently change it.
FROM node:26-alpine AS base

ARG APP_HOME=/home/node/app
RUN apk add --no-cache busybox gcompat tini su-exec shadow

WORKDIR ${APP_HOME}
RUN chown node:node ${APP_HOME}
ENV NODE_ENV=production

FROM base AS packages
COPY .npmrc package.json package-lock.json ./
COPY src/check-node.js ./src/
RUN node src/check-node.js

FROM packages AS dependencies
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error

FROM packages AS web
RUN npm ci --include=dev --no-audit --no-fund --loglevel=error
COPY src/web-build.ts ./src/
COPY shared ./shared
COPY public/scripts/util/ThemeGenerator.js ./public/scripts/util/
COPY web ./web
RUN npm run build:web

FROM base
COPY --from=dependencies ${APP_HOME}/node_modules ./node_modules
COPY --from=web ${APP_HOME}/dist/web ./dist/web
COPY --chown=node:node .npmrc package.json package-lock.json server.js recover.js LICENSE ./
COPY --chown=node:node src ./src
COPY --chown=node:node shared/engine ./shared/engine
COPY --chown=node:node shared/contracts/character.ts ./shared/contracts/
COPY --chown=node:node default ./default
COPY --chown=node:node public ./public
COPY --chown=node:node docker/docker-entrypoint.sh ./

# Create writable directories for non-root runs without mounted volumes.
RUN mkdir -p config data backups && \
    chown -R node:node config data backups && \
    ln -s ./config/config.yaml config.yaml

# The build context may come from a Windows checkout.
RUN busybox dos2unix docker-entrypoint.sh && chmod +x docker-entrypoint.sh

EXPOSE 8000
ENTRYPOINT ["tini", "--", "./docker-entrypoint.sh"]
