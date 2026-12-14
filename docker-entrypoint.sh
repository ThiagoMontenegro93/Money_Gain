#!/bin/sh
# Inicia como root só para garantir que o disco persistente (/data) pertença ao usuário "node"
# (discos montados por provedores como o Render chegam como root); depois roda o app sem privilégios.
set -e
DATA_DIR="${STORAGE_DIR:-/data/storage}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$(dirname "$DATA_DIR")" "$DATA_DIR" 2>/dev/null || true
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
mkdir -p "$DATA_DIR" 2>/dev/null || true
exec "$@"
