FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY viewer ./viewer
COPY server/tiff-check.js ./server/tiff-check.js
COPY vite.config.js ./
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY server ./server
COPY viewer/magnification.js ./viewer/magnification.js
COPY data/cases.json ./data/cases.json
USER node
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server/index.js"]
