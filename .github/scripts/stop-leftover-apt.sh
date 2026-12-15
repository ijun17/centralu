#!/usr/bin/env bash
set -u

names=("$@")
[ "${#names[@]}" -gt 0 ] || names=(apt-get apt dpkg)
sudo_cmd=${SUDO-sudo}
wait=${WAIT:-30}

running() {
  for name in "${names[@]}"; do
    pgrep -x "$name" >/dev/null 2>&1 && return 0
  done
  return 1
}

signal() {
  for name in "${names[@]}"; do
    $sudo_cmd pkill "-$1" -x "$name" >/dev/null 2>&1 || true
  done
}

waited() {
  for _ in $(seq 1 "$wait"); do
    running || return 0
    sleep 1
  done
  ! running
}

if running; then
  echo "A try that hit its limit left ${names[*]} running: stopping it"
  signal TERM
  if ! waited; then
    echo "It did not stop in ${wait}s: killing it"
    signal KILL
    waited || { echo "::error::${names[*]} is still running"; exit 1; }
  fi
fi
echo "No apt-get or dpkg is running: the package locks are free"
