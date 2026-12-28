# Local chaos Toxiproxy image.
#
# Built from the official Shopify Toxiproxy release binary instead of pulling
# ghcr.io/shopify/toxiproxy directly, because that image's blob CDN
# (pkg-containers.githubusercontent.com) is unreachable from some restricted
# dev/CI networks (HTTP 403), while github.com release assets are reachable.
# CI provisions Toxiproxy via a GitHub Actions service container, so this image
# is only used by the local `chaos` compose profile (`pnpm chaos:up`).
#
# The version is pinned to match the ghcr tag used by the CI chaos workflow, and each architecture's
# binary by the SHA-256 in that release's checksums.txt: a replaced download fails the build. A new
# version changes both checksums with it.
ARG TOXIPROXY_VERSION=2.12.0
# BuildKit provides TARGETARCH (amd64, arm64) and builds only the stage it names, so the image is
# native on both Intel and ARM hosts.
ARG TARGETARCH

FROM scratch AS binary-amd64
ARG TOXIPROXY_VERSION
ADD --chmod=755 --checksum=sha256:556d891134a3c582dc1e1a3f7335fd55142e5965769855a00b944e13e48302fc \
  https://github.com/Shopify/toxiproxy/releases/download/v${TOXIPROXY_VERSION}/toxiproxy-server-linux-amd64 \
  /toxiproxy-server

FROM scratch AS binary-arm64
ARG TOXIPROXY_VERSION
ADD --chmod=755 --checksum=sha256:53e770c1c3035b5a9f1bc629fce537db1f95f62b26f4ebe6e756afd701cf077c \
  https://github.com/Shopify/toxiproxy/releases/download/v${TOXIPROXY_VERSION}/toxiproxy-server-linux-arm64 \
  /toxiproxy-server

FROM binary-${TARGETARCH} AS binary

FROM alpine:3.20
COPY --from=binary /toxiproxy-server /usr/local/bin/toxiproxy-server
# Run as a non-root user (Trivy AVD-DS-0002). The proxy binds only high ports (8474 admin API,
# plus the dynamically-created listener ports >1024), so root is unnecessary.
RUN addgroup -S toxiproxy && adduser -S -G toxiproxy toxiproxy
USER toxiproxy
EXPOSE 8474
# Readiness probe via the admin API (also retires Trivy AVD-DS-0026); busybox wget ships in alpine.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8474/version || exit 1
# Bind the REST API to all interfaces so the published 8474 port is reachable from the host.
ENTRYPOINT ["/usr/local/bin/toxiproxy-server", "-host", "0.0.0.0"]
