#!/usr/bin/env bash
# System packages Matter's Electron windows and headless tests need on Ubuntu 24.04.
set -euo pipefail

PACKAGES=(
  xauth
  xvfb
  libasound2t64
  libatk-bridge2.0-0t64
  libatk1.0-0t64
  libatspi2.0-0t64
  libcairo2
  libcups2t64
  libdrm2
  libgbm1
  libgtk-3-0t64
  libnss3
  libpango-1.0-0
  libsecret-1-0
  libxcomposite1
  libxdamage1
  libxkbcommon0
  libxrandr2
  libxss1
  libxtst6
)

if [ "${EUID:-$(id -u)}" -eq 0 ]; then
  SUDO=()
else
  SUDO=(sudo)
fi

"${SUDO[@]}" apt-get update
"${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${PACKAGES[@]}"
