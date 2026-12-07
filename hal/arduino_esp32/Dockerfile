# Production External Compile Server for ESP32 Simulator (Plug & Play with Cloudflare Pages)
# Build:
#   docker build -f hal/arduino_esp32/Dockerfile -t esp32-compile-server hal/arduino_esp32
# Run locally:
#   docker run --rm -p 8080:8080 -e ALLOWED_ORIGINS="http://localhost:3000,https://your-site.pages.dev" esp32-compile-server
# Deploy to Cloud Run:
#   gcloud run deploy esp32-compile-server --source hal/arduino_esp32 --allow-unauthenticated \
#     --set-env-vars ALLOWED_ORIGINS="https://your-site.pages.dev"

FROM node:20-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends g++ \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --shell /usr/sbin/nologin sandbox

WORKDIR /srv/hal
COPY --chown=sandbox:sandbox . /srv/hal/

USER sandbox

ENV NODE_ENV=production
ENV PORT=8080
ENV ALLOWED_ORIGINS=*
ENV COMPILE_TIMEOUT_MS=6000
ENV RUN_TIMEOUT_MS=2200
ENV MAX_CONCURRENT_COMPILES=4

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/srv/hal/server.mjs"]
