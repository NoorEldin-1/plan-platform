# PLAN's nginx with its configuration inside (separate services, docs/deployment.md "Separate services on Dokploy"). docker-compose.prod.yml
# mounts the same files into the stock image instead. Build context: this directory.
FROM nginx:1.27.5-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
RUN apk upgrade --no-cache && apk add --no-cache openssl
COPY templates /etc/nginx/templates
COPY snippets /etc/nginx/snippets
COPY --chmod=755 self-signed.sh /docker-entrypoint.d/05-self-signed.sh
ENV NGINX_ENVSUBST_FILTER="^(PLAN_DOMAIN|AUTH_DOMAIN|FILES_DOMAIN|INTERNAL_PROXY_SECRET|UPLOAD_PROXY_MAX_BODY|EDGE_TRUSTED_PROXY|ADMIN_TRUSTED_SOURCE|EDGE_HSTS|WEB_HOST|API_HOST|KEYCLOAK_HOST|S3_HOST)$" \
    UPLOAD_PROXY_MAX_BODY=30m \
    ADMIN_TRUSTED_SOURCE=127.0.0.1 \
    EDGE_HSTS="max-age=31536000; includeSubDomains" \
    WEB_HOST=web API_HOST=api KEYCLOAK_HOST=keycloak S3_HOST=seaweedfs
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1/nginx-health"]
