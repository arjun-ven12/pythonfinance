FROM node:22-bookworm-slim AS node
FROM python:3.12-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY python-engine/requirements.txt /app/python-engine/requirements.txt
RUN pip install --no-cache-dir -r /app/python-engine/requirements.txt
COPY node-backend/package*.json /app/node-backend/
COPY node-backend/prisma /app/node-backend/prisma
RUN cd /app/node-backend && npm ci --omit=dev && npx prisma generate
COPY shared /app/shared
COPY python-engine /app/python-engine
COPY node-backend /app/node-backend
ENV NODE_ENV=production PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHON_ENGINE_RUNTIME_ROOT=/tmp/quant-runtime LIVE_TRADING_ENABLED=false
RUN useradd --uid 10001 --create-home quant && mkdir -p /tmp/quant-runtime && chown -R quant:quant /tmp/quant-runtime /app/python-engine
USER quant
WORKDIR /app/node-backend
EXPOSE 3000
CMD ["node", "server.js"]
