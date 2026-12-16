#!/usr/bin/env bash
set -eu

sudo_cmd=${SUDO-sudo}
etc=${APT_ETC:-/etc/apt}
mirrors=${MIRRORS:-https://mirrors.ocf.berkeley.edu https://mirrors.mit.edu https://mirror.leaseweb.com}
arch=${ARCH:-$(dpkg --print-architecture)}
codename=${CODENAME:-$(. /etc/os-release && echo "${VERSION_CODENAME:-}")}
keyring=${KEYRING:-/usr/share/keyrings/ubuntu-archive-keyring.gpg}
retry="the next try asks the same mirrors again"

case "$arch" in
  amd64) archive=ubuntu ;;
  arm64) archive=ubuntu-ports ;;
  *) echo "::warning::no fallback mirror for the architecture $arch: $retry"; exit 0 ;;
esac
[ -n "$codename" ] || { echo "::warning::the Ubuntu release is not known: $retry"; exit 0; }

list="$etc/fallback-mirrors.txt"
sources="$etc/fallback-mirror.list"
write() {
  $sudo_cmd mkdir -p "$etc/apt.conf.d" || return 1
  n=0
  for base in $mirrors; do n=$((n + 1)); printf '%s/%s/\tpriority:%s\n' "$base" "$archive" "$n"; done | $sudo_cmd tee "$list" >/dev/null || return 1
  for pocket in "$codename" "$codename-updates" "$codename-backports" "$codename-security"; do
    echo "deb [signed-by=$keyring] mirror+file:$list $pocket main restricted universe multiverse"
  done | $sudo_cmd tee "$sources" >/dev/null || return 1
  printf 'Dir::Etc::sourcelist "%s";\nDir::Etc::sourceparts "-";\n' "$sources" | $sudo_cmd tee "$etc/apt.conf.d/99fallback-mirror" >/dev/null
}
write || { echo "::warning::the mirror setting could not be written to $etc: $retry"; exit 0; }
echo "apt now uses $(echo "$mirrors" | wc -w | tr -d ' ') mirror(s) for $archive ($codename), not Canonical's mirrors"
