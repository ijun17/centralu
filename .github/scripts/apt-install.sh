#!/usr/bin/env bash
set -u

[ "$#" -gt 0 ] || { echo "usage: $0 PACKAGE..." >&2; exit 2; }
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
sudo_cmd=${SUDO-sudo}
tries=${TRIES:-2}
limit=${TRY_SECONDS:-180}

try() {
  timeout --kill-after=15 "$limit" $sudo_cmd env DEBIAN_FRONTEND=noninteractive sh -c '
    set -e
    net="-o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Acquire::Retries=2"
    apt-get $net update
    apt-get $net install -y "$@"
  ' apt-install "$@"
}

for n in $(seq 1 "$tries"); do
  if [ "$n" -gt 1 ]; then
    if [ -n "${RECOVER:-}" ]; then
      sh -c "$RECOVER" || true
    else
      bash "$here/stop-leftover-apt.sh" || true
      $sudo_cmd dpkg --configure -a || true
    fi
    bash "$here/apt-fallback-mirror.sh"
  fi
  echo "apt try $n of $tries (limit ${limit}s): $*"
  start=$SECONDS
  if try "$@"; then
    echo "Installed in $((SECONDS - start)) s (try $n)"
    exit 0
  fi
  echo "::warning::apt try $n of $tries failed or hit its ${limit}s limit after $((SECONDS - start)) s"
done
echo "::error::the packages could not be installed in $tries tries of ${limit}s: the package mirror is slow or down"
exit 1
