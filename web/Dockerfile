# syntax=docker/dockerfile:1

# node:26.13.0
FROM node:26.13.1@sha256:f8e5d4bb28fa55c74f1345166a082a10b7c68f22304350c1ce0d18358ae94996 AS build
WORKDIR /repo

COPY package.json package-lock.json ./
COPY web/package.json web/package.json
RUN npm ci --ignore-scripts

COPY web/ web/

# Vite reads these values from the build environment, so declare and promote
# both BuildKit args; empty defaults disable analytics.
ARG VITE_POSTHOG_KEY=""
ARG VITE_POSTHOG_HOST=""
ENV VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY \
    VITE_POSTHOG_HOST=$VITE_POSTHOG_HOST

# The commit SHA tags analytics events; the app ignores anything but 40 hex.
ARG APP_REVISION=""
ENV VITE_APP_REVISION=$APP_REVISION

RUN npm run build --workspace web

# CSP connect-src must allow the PostHog host the app was built with. The app
# falls back to the default origin in the Caddyfile when the host is empty.
RUN origin="$(node -e 'const host = (process.env.VITE_POSTHOG_HOST ?? "").trim() || "https://eu.i.posthog.com"; const url = new URL(host); if (url.protocol !== "https:") throw new Error("VITE_POSTHOG_HOST must use https"); process.stdout.write(url.origin);')" \
    && grep -qF "https://eu.i.posthog.com" web/Caddyfile \
    && sed "s|https://eu\.i\.posthog\.com|${origin}|g" web/Caddyfile > web/Caddyfile.built

# caddy:2.11.9-alpine
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

RUN addgroup -S -g 10001 caddy \
    && adduser -S -D -H -u 10001 -G caddy caddy \
    && chown -R caddy:caddy /config /data

COPY --from=build /repo/web/dist /srv
COPY --from=build --chmod=644 /repo/web/Caddyfile.built /etc/caddy/Caddyfile

USER 10001:10001
