#!/bin/sh
# Run the tests against throwaway containers, then remove them.
cd "$(dirname "$0")" || exit 1
trap 'docker compose down --volumes --timeout 1 >/dev/null 2>&1' EXIT
docker compose build --quiet tests && docker compose run --rm tests "$@"
