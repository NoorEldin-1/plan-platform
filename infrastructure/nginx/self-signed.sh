#!/bin/sh
# The 443 listener needs a certificate to start. Behind Traefik nobody uses that listener, so without a mounted
# certificate a throw-away one is made.
set -eu
[ -f /etc/nginx/tls/fullchain.pem ] && exit 0
mkdir -p /etc/nginx/tls
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=internal \
  -keyout /etc/nginx/tls/privkey.pem -out /etc/nginx/tls/fullchain.pem 2>/dev/null
