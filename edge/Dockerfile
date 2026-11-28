# Edge = CDN stand-in: nginx serving the React app, the public verify page, precomputed
# verification files, and routing /api/<service>/ to each service.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web/ ./
RUN npm run build

FROM nginx:1.27-alpine
ENV NGINX_MIME=/etc/nginx/mime.types NGINX_LOG_DIR=/var/log/nginx EDGE_PORT=8080 \
    EDGE_STATIC=/srv/static EDGE_DATA=/srv/data EDGE_APP=/srv/app NGINX_RESOLVER=127.0.0.11 \
    BATCH_UPSTREAM=batch-workflow:4001 CERT_UPSTREAM=certificate:4002 VERIFY_UPSTREAM=verification-api:4003 \
    NOTIFY_UPSTREAM=notification:4004 MOCKS_UPSTREAM=mocks:4100 IDENTITY_UPSTREAM=identity:4005
# shared volume mount point: owned by uid 1000 (the node services' user) whichever container creates the volume first
RUN mkdir -p /srv/data && chown 1000:1000 /srv/data
COPY edge/nginx.conf.template /tmpl/nginx.conf.template
COPY edge/static /srv/static
COPY --from=web /web/dist /srv/app
EXPOSE 8080
CMD ["/bin/sh", "-c", "envsubst '${NGINX_MIME} ${NGINX_LOG_DIR} ${EDGE_PORT} ${EDGE_STATIC} ${EDGE_DATA} ${EDGE_APP} ${NGINX_RESOLVER} ${BATCH_UPSTREAM} ${CERT_UPSTREAM} ${VERIFY_UPSTREAM} ${NOTIFY_UPSTREAM} ${MOCKS_UPSTREAM} ${IDENTITY_UPSTREAM}' < /tmpl/nginx.conf.template > /etc/nginx/nginx.conf && exec nginx -g 'daemon off;'"]
