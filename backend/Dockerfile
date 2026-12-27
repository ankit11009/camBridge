FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY package*.json .npmrc ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx prisma generate && npm run build && npm prune --omit=dev --no-audit --no-fund

FROM base AS runtime
ENV BIND_ADDRESS=0.0.0.0
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY assets ./assets
COPY scripts/detect.py scripts/requirements.txt scripts/test_detect.py ./scripts/
COPY package.json docker-entrypoint.sh ./
RUN mkdir -p /data/recordings /app/streams && chown node:node /data/recordings /app/streams
USER node
EXPOSE 5004
ENTRYPOINT ["sh", "docker-entrypoint.sh"]

FROM runtime AS detector
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv curl libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /app/.venv \
    && .venv/bin/pip install --no-cache-dir --upgrade pip \
    && .venv/bin/pip download --no-cache-dir --only-binary=:all: --no-deps --dest /tmp/cpu \
        --index-url https://download.pytorch.org/whl/cpu torch==2.16.0 torchvision==0.29.2 \
    && .venv/bin/pip install --no-cache-dir /tmp/cpu/*.whl -r scripts/requirements.txt \
    && rm -rf /tmp/cpu \
    && mkdir models && curl -fLSs https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt -o models/yolo11n.pt \
    && echo '0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1  models/yolo11n.pt' | sha256sum -c -
ENV OMP_NUM_THREADS=2
USER node

FROM runtime AS default
