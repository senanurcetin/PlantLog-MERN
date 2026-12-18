# Single-service public demo image for Render: the API also serves the built
# web app, so the session cookie is first-party and no CORS is needed.
# Build context is the repository root (see render.yaml).

FROM node:20-alpine AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
# Full (authenticated) app talking to the same origin.
ENV VITE_API_URL=/api
RUN npm run build

FROM node:20-alpine AS api
WORKDIR /api
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build

FROM node:20-alpine
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY backend/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=api /api/dist ./dist
COPY --from=web /web/dist ./web
ENV FRONTEND_DIST_DIR=/usr/src/app/web
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER appuser
EXPOSE 10000
CMD ["node", "dist/server.js"]
