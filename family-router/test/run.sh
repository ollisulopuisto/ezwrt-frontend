#!/bin/sh
# Tests the family router's software in containers. Needs Docker.
set -e
cd "$(dirname "$0")/../.."
docker build -q -f test/router/Dockerfile -t ezwrt-router .
docker build -q -f family-router/test/Dockerfile -t family-router family-router
node --test family-router/test/*.test.mjs
