# Raba hosted demo: one container, one public port.
# Inside it, service/scripts/bootstrap.mjs runs the Raba service
# (public, on PORT), a payer fnn node and a receiver fnn node (both
# localhost only), funds them from the testnet faucets if needed,
# opens the TUSD channel, and keeps the demo group funded. The service
# serves the built web app beside the API, so the demo is one origin.
#
# Honesty: the hosted demo pays TUSD, Test Dollar, a self-issued
# xUDT test stablecoin deployed following organiser guidance because
# the RUSD faucet is down. It is not RUSD and not USDC. Raba is RUSD
# ready when the faucet returns.
# No key or secret is baked into this image. Keys arrive through
# environment variables at run time only.

# --- web build -------------------------------------------------------
FROM node:24-bookworm-slim AS web-build
WORKDIR /build/web
# Playwright is a dev tool for screenshots. The image build must not
# download browsers.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# Empty API base means same origin: the service serves this app and
# the API together, so the app calls /groups on its own host.
ENV VITE_RABA_API_URL=""
ENV VITE_RABA_ASSET_SYMBOL="TUSD"
RUN npm run build

# --- fnn binary --------------------------------------------------------
# Official nervosnetwork/fiber release v0.10.1, the same build proven
# on testnet, checked by sha256 before it is used.
FROM debian:bookworm-slim AS fnn-build
ARG FNN_VERSION=v0.10.1
ARG FNN_SHA256=a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/fnn.tar.gz \
      "https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/fnn_${FNN_VERSION}-x86_64-linux-portable.tar.gz" \
  && echo "${FNN_SHA256}  /tmp/fnn.tar.gz" | sha256sum -c - \
  && mkdir -p /opt/fnn \
  && tar xzf /tmp/fnn.tar.gz -C /opt/fnn \
  && /opt/fnn/fnn --version

# --- runtime -----------------------------------------------------------
FROM node:24-bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    RABA_DEMO_ASSET=TUSD \
    NO_PROXY=127.0.0.1,localhost
COPY --from=fnn-build /opt/fnn/fnn /usr/local/bin/fnn
# Bootstrap uses the CCC SDK to derive and mint the Test Dollar
# xUDT. Production dependencies only.
COPY service/package.json service/package-lock.json service/
RUN cd service && npm ci --omit=dev --no-audit --no-fund
COPY service/src service/src
COPY service/scripts service/scripts
COPY --from=web-build /build/web/dist web/dist
# Ephemeral data lives here: service database, node data, bootstrap
# status. The host filesystem resets on cold boots and the bootstrap
# rebuilds the demo from the faucets each time.
RUN mkdir -p /app/data && chown -R node:node /app
USER node
# Render sets PORT. 10000 is its usual default, only a fallback here.
ENV PORT=10000
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||10000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "service/scripts/bootstrap.mjs"]
