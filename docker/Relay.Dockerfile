FROM node:22-bookworm-slim AS base
WORKDIR /opt/relay
COPY package.json package-lock.json ./
COPY docker/ ./docker/
ENV NODE_ENV=production NODE_PATH=/opt/relay/node_modules
RUN chmod -R a+rX docker package*.json && install -d -o node -g node -m 0755 /releases && touch /releases/.keep

FROM base AS updater
COPY src/ ./src/
COPY public/ ./public/
RUN chmod -R a+rX src public
USER node
ENV RELAY_ROLE=updater
CMD ["node","docker/updater.js"]

FROM base AS runtime
ARG NPM_REGISTRY
RUN sed -i "s#https://registry.npmmirror.com#${NPM_REGISTRY:-https://registry.npmjs.org}#g" package-lock.json && \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY package-lock.json ./
COPY public/ ./public/
COPY src/ ./src/
RUN chmod -R a+rX src public package*.json
CMD ["node","docker/launcher.js"]

FROM runtime AS web
RUN install -d -o node -g node -m 0700 /var/lib/relay-console && touch /var/lib/relay-console/.keep
USER node
ENV RELAY_ROLE=web RELAY_DATA_DIR=/var/lib/relay-console RELAY_CONTROL=1 POLL_INTERVAL=15 \
    RELAY_GATEWAY_FILE=/channel/gateway.json RELAY_PORT=18089

FROM runtime AS gateway
ARG APT_MIRROR
RUN set -eux; \
    sed -i "s|deb.debian.org|${APT_MIRROR:-deb.debian.org}|g" /etc/apt/sources.list.d/debian.sources; \
    apt-get update; apt-get install -y --no-install-recommends \
    strongswan-charon strongswan-swanctl libstrongswan-standard-plugins iptables iproute2 iputils-ping; \
    rm -rf /var/lib/apt/lists/*; \
    install -d -m 0700 /var/lib/relay-gateway; \
    install -d -m 2750 -g node /channel; touch /channel/.keep; \
    printf 'charon {\n  load_modular = yes\n  plugins {\n    include strongswan.d/charon/*.conf\n  }\n  filelog {\n    stderr {\n      default = 1\n    }\n  }\n}\n' > /etc/strongswan.conf
ENV RELAY_ROLE=gateway

FROM runtime AS tests
COPY test/ ./test/
COPY test-support/ ./test-support/
COPY scripts/gateway.js scripts/relay.js ./scripts/
CMD ["node","--test"]
