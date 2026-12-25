FROM node:22-bookworm-slim
ARG APT_MIRROR
RUN sed -i "s|deb.debian.org|${APT_MIRROR:-deb.debian.org}|g" /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends openvpn openssl iproute2 iptables iputils-ping && \
    rm -rf /var/lib/apt/lists/* && mkdir -p /vpn
WORKDIR /opt/relay
COPY src/ ./src/
COPY public/relay/hybrid.js ./public/relay/hybrid.js
COPY docker/openvpn-boot.js ./
CMD ["node","openvpn-boot.js"]
