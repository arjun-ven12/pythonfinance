FROM node:22-bookworm-slim AS frontend
WORKDIR /app
COPY frontend/package*.json ./frontend/
RUN npm ci --prefix frontend
COPY frontend ./frontend
COPY shared ./shared
ENV VITE_API_SAME_ORIGIN=true
RUN npm --prefix frontend run build

FROM node:22-bookworm-slim AS node
FROM python:3.12-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY python-engine/requirements.txt ./python-engine/requirements.txt
RUN pip install --no-cache-dir -r python-engine/requirements.txt

COPY node-backend/package*.json ./node-backend/
COPY node-backend/prisma ./node-backend/prisma
RUN cd node-backend && npm ci --omit=dev && npx prisma generate
COPY shared ./shared
COPY python-engine ./python-engine
RUN cd python-engine && python3 -c "from runtime.runtime_writer import write_runtime"
COPY node-backend ./node-backend
COPY --from=frontend /app/frontend/dist /app/frontend/dist

ENV NODE_ENV=production PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    PYTHON_ENGINE_RUNTIME_ROOT=/tmp/quant-runtime FRONTEND_DIST_DIR=/app/frontend/dist \
    LIVE_TRADING_ENABLED=false
RUN useradd --uid 10001 --create-home quant \
 && install -d -o quant -g quant /tmp/quant-runtime
USER quant
WORKDIR /app/node-backend
EXPOSE 3000
CMD ["node", "server.js"]
