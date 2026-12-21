# Pin the Node major so an LTS change upstream does not silently change it.
FROM node:26-alpine AS base

ARG APP_HOME=/home/node/app
RUN apk add --no-cache busybox gcompat tini su-exec shadow

WORKDIR ${APP_HOME}
RUN chown node:node ${APP_HOME}
ENV NODE_ENV=production

FROM base AS dependencies
COPY .npmrc package.json package-lock.json ./
COPY src/check-node.js ./src/
RUN node src/check-node.js && npm ci --no-audit --no-fund --loglevel=error

FROM base
COPY --from=dependencies ${APP_HOME}/node_modules ./node_modules
COPY --chown=node:node . ./

# Create writable directories for non-root runs without mounted volumes.
RUN rm -f config.yaml && \
    mkdir -p config data backups && \
    chown -R node:node config data backups && \
    ln -s ./config/config.yaml config.yaml

# The build context may come from a Windows checkout.
RUN mv docker/docker-entrypoint.sh ./ && \
    busybox dos2unix docker-entrypoint.sh && \
    chmod +x docker-entrypoint.sh && \
    rm -rf docker

EXPOSE 8000
ENTRYPOINT ["tini", "--", "./docker-entrypoint.sh"]
