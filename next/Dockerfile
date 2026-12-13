FROM node:24.21.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json vite.config.ts index.html ./
COPY web ./web
COPY shared ./shared
COPY server ./server
COPY scripts ./scripts
ARG PUBLIC_BASE_PATH=
RUN npm run build -- --base="${PUBLIC_BASE_PATH%/}/"

FROM node:24.21.0-bookworm-slim AS runtime
ARG INSTALL_RESEARCH=false
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 DATA_DIR=/app/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
    && mkdir -p /app/data && chown node:node /app/data
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/scripts ./scripts
COPY research/requirements.txt ./research/requirements.txt
RUN if [ "$INSTALL_RESEARCH" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates \
      && python3 -m venv /app/.research-venv \
      && /app/.research-venv/bin/python -m pip install --no-cache-dir -r research/requirements.txt \
      && /app/.research-venv/bin/python -c 'from openbb import obb; assert obb.nasdaq and obb.news' \
      && rm -rf /var/lib/apt/lists/*; \
    fi
COPY research/company.py ./research/company.py
USER node
EXPOSE 3100
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.ts"]
