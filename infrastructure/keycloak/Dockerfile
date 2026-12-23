# Keycloak with the PLAN realm and login theme inside (separate services, docs/deployment.md "Separate services on Dokploy").
# docker-compose.prod.yml mounts the same files into the stock image instead. Build context: this directory.
FROM quay.io/keycloak/keycloak:26.0@sha256:09a381c715ab0b111835b70f2905955274843a219c6f27efb348e4d9f4086858
COPY realm-prod.json /opt/keycloak/data/import/realm-prod.json
COPY themes/plan /opt/keycloak/themes/plan
CMD ["start", "--import-realm"]
