FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    git ripgrep ca-certificates build-essential python3 \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm
USER node
WORKDIR /workspace