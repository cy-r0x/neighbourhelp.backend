#!/bin/sh
set -eu

echo "Waiting for Postgres and applying migrations..."
retries=60
until ./node_modules/.bin/prisma migrate deploy; do
  retries=$((retries - 1))
  if [ "$retries" -le 0 ]; then
    echo "Prisma migrate deploy failed after waiting for Postgres."
    exit 1
  fi
  echo "Postgres not ready yet — retrying in 2s..."
  sleep 2
done

echo "Starting NeighbourHelp API..."
# nest build uses tsconfig.build.json (rootDir ./src) → dist/main.js
exec node dist/main.js
