# ---- deps stage: install production dependencies only ----
FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# ---- runtime stage: small image, non-root user ----
FROM node:22-alpine
# ffmpeg converts the videos and makes the thumbnails
RUN apk add --no-cache ffmpeg
ENV NODE_ENV=production PORT=3003
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src
USER node
EXPOSE 3003
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3003/health || exit 1
CMD ["node", "src/server.js"]
