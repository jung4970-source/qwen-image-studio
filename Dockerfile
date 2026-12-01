FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server ./server
COPY public ./public

RUN mkdir -p /app/data/outputs /app/data/uploads /app/data/tmp /models

ENV NODE_ENV=production
ENV PORT=8787
ENV DATA_DIR=/app/data
ENV MODELS_DIR=/models

EXPOSE 8787

CMD ["node", "server/index.js"]
