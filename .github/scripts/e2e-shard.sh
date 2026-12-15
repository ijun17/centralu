#!/usr/bin/env bash
set -u
shard="${1:?usage: e2e-shard.sh <shard> <shards>}"
shards="${2:?usage: e2e-shard.sh <shard> <shards>}"
affected=()
[ "${E2E_AFFECTED:-}" = true ] && affected=(--affected)

status=0
for part in skip only; do
  name="report-$shard.zip"
  [ "$part" = only ] && name="report-$shard-replay.zip"
  E2E_REPLAY="$part" PLAYWRIGHT_BLOB_OUTPUT_DIR="blob-report/$part" PLAYWRIGHT_BLOB_OUTPUT_NAME="$name" \
    pnpm e2e "${affected[@]}" --shard="$shard/$shards" --reporter=list,blob,./e2e/flaky-report.ts --trace=retain-on-failure || status=$?
done
exit "$status"
