#!/bin/sh
set -eu

echo "Waiting for Postgres and applying migrations..."
retries=60
until npx prisma migrate deploy; do
  retries=$((retries - 1))
  if [ "$retries" -le 0 ]; then
    echo "Prisma migrate deploy failed after waiting for Postgres."
    exit 1
  fi
  echo "Postgres not ready yet — retrying in 2s..."
  sleep 2
done

echo "Starting NeighbourHelp API..."
# nest + rootDir "." emits dist/src/main.js
exec node dist/src/main.js
