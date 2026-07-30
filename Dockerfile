# syntax=docker/dockerfile:1

# ---- build stage ------------------------------------------------------------
# Compile the Vite app (and copy Cesium's runtime assets) in a full Node image,
# so the final image ships only static files and never the toolchain.
FROM node:20-alpine AS build
WORKDIR /app

# Install deps against the lockfile first for a cache-friendly layer.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# VITE_CESIUM_ION_TOKEN is optional; without it the app falls back to OSM on the
# ellipsoid. Pass it at build time: --build-arg VITE_CESIUM_ION_TOKEN=xxx
ARG VITE_CESIUM_ION_TOKEN=""
ENV VITE_CESIUM_ION_TOKEN=$VITE_CESIUM_ION_TOKEN
RUN npm run build

# ---- serve stage ------------------------------------------------------------
# nginx serving the static bundle. Tiny image, no Node runtime in production.
FROM nginx:1.27-alpine AS serve
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -q -O /dev/null http://localhost/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
