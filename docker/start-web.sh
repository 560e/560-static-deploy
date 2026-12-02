#!/bin/sh
set -eu

if [ -f apps/web/server.js ]; then
  exec node apps/web/server.js
fi
exec node server.js
