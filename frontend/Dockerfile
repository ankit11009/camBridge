FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_PRIVATE_REGISTRATION=0
RUN npm run build

# Only the public Compose overlay selects this target.
FROM caddy:2.11.9-alpine AS public
COPY --from=build /app/dist /srv
COPY Caddyfile /etc/caddy/Caddyfile

FROM nginx:stable-alpine
RUN echo "listen 80;" > /etc/nginx/cambridge-listener.conf
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80 443
