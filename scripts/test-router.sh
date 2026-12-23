#!/bin/sh
# Runs the client's contract tests and verify-on-router.sh against the real
# ubusd, rpcd and uhttpd in a container. Needs Docker; the first build compiles
# them and takes a minute or two.
#
#   npm run test:router
set -e
cd "$(dirname "$0")/.."

PORT="${PORT:-8099}"
NAME="ezwrt-router-test-$$"

docker build -f test/router/Dockerfile -t ezwrt-router .
docker run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:80" ezwrt-router >/dev/null
trap 'docker rm -f "$NAME" >/dev/null' EXIT

# The contract tests wait for the endpoint to answer before they start.
ROUTER_URL="http://127.0.0.1:$PORT/ubus" npx vitest run src/services/UbusClient.integration.test.ts
# Same container, but not at the same time: a router has one pending apply.
echo y | sh scripts/verify-on-router.sh "127.0.0.1:$PORT" root admin
