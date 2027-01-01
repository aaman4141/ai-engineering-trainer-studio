FROM node:22-bookworm-slim

# Install Python 3, ffmpeg, and clean DejaVu fonts for HD slide rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-venv \
    ffmpeg \
    fonts-dejavu-core \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Create isolated Python virtualenv for the video engine
COPY video-engine/requirements.txt ./video-engine/requirements.txt
RUN python3 -m venv /app/video-engine/.venv \
 && /app/video-engine/.venv/bin/pip install --no-cache-dir -r /app/video-engine/requirements.txt

# Copy app source
COPY video-engine/generate_video.py ./video-engine/generate_video.py
COPY trainer-app/ ./trainer-app/

RUN mkdir -p /app/trainer-app/videos

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/trainer-app/server.js"]
