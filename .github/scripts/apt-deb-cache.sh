#!/usr/bin/env bash
set -u

archives=${APT_ARCHIVES:-/var/cache/apt/archives}
sudo_cmd=${SUDO-sudo}
mode=${1:-}
dir=${2:-}
[ -n "$dir" ] && { [ "$mode" = install ] || [ "$mode" = restore ] || [ "$mode" = save ]; } || { echo "usage: $0 install|restore|save DIR" >&2; exit 2; }

count() { find "$1" -maxdepth 1 -name '*.deb' 2>/dev/null | wc -l | tr -d ' '; }

case "$mode" in
  install)
    [ "$(count "$dir")" -gt 0 ] || { echo "No cached packages: the install reads the package lists"; exit 1; }
    start=$SECONDS
    if $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --no-download "$dir"/*.deb; then
      echo "Installed the $(count "$dir") cached packages in $((SECONDS - start)) s, without the package lists"
      exit 0
    fi
    echo "::notice::The cached packages could not be installed by themselves; the install reads the package lists"
    exit 1
    ;;
  restore)
    if [ -e /etc/apt/apt.conf.d/docker-clean ]; then
      echo "Removing /etc/apt/apt.conf.d/docker-clean, which would delete the packages after the install"
      $sudo_cmd rm -f /etc/apt/apt.conf.d/docker-clean || true
    fi
    echo "apt keeps downloaded packages: $(apt-config dump 2>/dev/null | grep -i 'Keep-Downloaded-Packages' || echo 'default (yes)')"
    if [ "$(count "$dir")" -gt 0 ]; then
      $sudo_cmd cp -f "$dir"/*.deb "$archives"/ || echo "::warning::Could not copy the cached packages into $archives"
    fi
    echo "Cached packages: $(count "$dir"); $archives now holds $(count "$archives")"
    ;;
  save)
    mkdir -p "$dir"
    cp -f "$archives"/*.deb "$dir"/ 2>/dev/null || echo "::warning::No packages in $archives to cache"
    echo "Saved $(count "$dir") packages ($(du -sh "$dir" 2>/dev/null | cut -f1))"
    [ -z "${GITHUB_OUTPUT:-}" ] || echo "count=$(count "$dir")" >> "$GITHUB_OUTPUT"
    ;;
esac
exit 0
