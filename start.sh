#!/usr/bin/env bash

# Make sure pwd is the directory of the script
cd "$(dirname "$0")" || exit 1

if ! command -v node > /dev/null || ! command -v npm > /dev/null; then
    echo "Install Node.js 26 LTS with npm from https://nodejs.org/ and start again." >&2
    exit 1
fi
node src/check-node.js || exit 1

export NODE_ENV=production
exec node --import ./src/install-dependencies.ts server.js "$@"
