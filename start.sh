#!/usr/bin/env bash

# Make sure pwd is the directory of the script
cd "$(dirname "$0")" || exit 1

if ! command -v node > /dev/null || ! command -v npm > /dev/null; then
    echo "Install Node.js 26 LTS with npm from https://nodejs.org/ and start again." >&2
    exit 1
fi
node src/check-node.js || exit 1

echo "Installing Node Modules..."
export NODE_ENV=production
npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --omit=dev --ignore-scripts

echo "Entering SillyTavern..."
node "server.js" "$@"
