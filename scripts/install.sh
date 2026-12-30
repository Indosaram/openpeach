#!/bin/sh
set -eu

PACKAGE_NAME="@openpeach/cli"
MODE="install"

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Install OpenPeach CLI (@openpeach/cli) via Bun.
If Bun is not installed, it will be installed first from https://bun.sh.

Options:
  --check      Detect platform and check whether Bun is installed without making changes
  --dry-run    Print commands that would be executed without making changes
  -h, --help   Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --check)
      MODE="check"
      shift
      ;;
    --dry-run)
      MODE="dry-run"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Error: unknown option: %s\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

detect_os() {
  uname_s="$(uname -s 2>/dev/null || echo unknown)"
  case "$uname_s" in
    Darwin) echo "darwin" ;;
    Linux) echo "linux" ;;
    MINGW*|MSYS*|CYGWIN*) echo "windows" ;;
    *) echo "unknown" ;;
  esac
}

detect_arch() {
  uname_m="$(uname -m 2>/dev/null || echo unknown)"
  case "$uname_m" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64) echo "x64" ;;
    *) echo "unknown" ;;
  esac
}

OS="$(detect_os)"
ARCH="$(detect_arch)"

if [ "$OS" = "unknown" ] || [ "$ARCH" = "unknown" ]; then
  printf 'Warning: unrecognized platform (%s/%s); proceeding anyway.\n' "$OS" "$ARCH" >&2
fi

to_posix_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -u "$1"
  else
    printf '%s' "$1"
  fi
}

BUN_BIN=""
if command -v bun >/dev/null 2>&1; then
  BUN_BIN="$(command -v bun)"
elif [ "$OS" = "windows" ]; then
  WIN_HOME="$(to_posix_path "${USERPROFILE:-${HOME:-}}")"
  if [ -n "$WIN_HOME" ] && [ -x "$WIN_HOME/.bun/bin/bun.exe" ]; then
    BUN_BIN="$WIN_HOME/.bun/bin/bun.exe"
  fi
elif [ -x "${HOME:-}/.bun/bin/bun" ]; then
  BUN_BIN="${HOME}/.bun/bin/bun"
fi

printf 'Platform: %s/%s\n' "$OS" "$ARCH"
if [ -n "$BUN_BIN" ]; then
  printf 'Bun: found at %s\n' "$BUN_BIN"
else
  printf 'Bun: not found\n'
fi

if [ "$MODE" = "check" ]; then
  if [ -n "$BUN_BIN" ]; then
    printf 'Ready to run: bun add -g %s\n' "$PACKAGE_NAME"
  elif [ "$OS" = "windows" ]; then
    printf 'Would install Bun via: powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"\n'
    printf 'Then run: bun add -g %s\n' "$PACKAGE_NAME"
  else
    printf 'Would install Bun via: curl -fsSL https://bun.sh/install | bash\n'
    printf 'Then run: bun add -g %s\n' "$PACKAGE_NAME"
  fi
  exit 0
fi

if [ "$MODE" = "dry-run" ]; then
  if [ -z "$BUN_BIN" ]; then
    if [ "$OS" = "windows" ]; then
      printf '[dry-run] powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"\n'
    else
      printf '[dry-run] curl -fsSL https://bun.sh/install | bash\n'
      printf '[dry-run] export BUN_INSTALL="$HOME/.bun"\n'
      printf '[dry-run] export PATH="$BUN_INSTALL/bin:$PATH"\n'
    fi
  fi
  printf '[dry-run] bun add -g %s\n' "$PACKAGE_NAME"
  exit 0
fi

if [ -z "$BUN_BIN" ]; then
  if [ "$OS" = "windows" ]; then
    if command -v powershell.exe >/dev/null 2>&1; then
      printf 'Installing Bun for Windows via PowerShell...\n'
      powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"
    elif command -v powershell >/dev/null 2>&1; then
      printf 'Installing Bun for Windows via PowerShell...\n'
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"
    else
      printf 'Error: PowerShell is required to install Bun on Windows. Run `irm bun.sh/install.ps1 | iex` manually.\n' >&2
      exit 1
    fi
    BUN_INSTALL_POSIX="$(to_posix_path "${BUN_INSTALL:-${USERPROFILE:-$HOME}/.bun}")"
    BUN_INSTALL="$BUN_INSTALL_POSIX"
    export BUN_INSTALL
    PATH="$BUN_INSTALL/bin:$PATH"
    export PATH
    BUN_BIN="$BUN_INSTALL/bin/bun.exe"
  else
    if ! command -v curl >/dev/null 2>&1; then
      printf 'Error: curl is required to install Bun. Install Bun manually from https://bun.sh and re-run.\n' >&2
      exit 1
    fi
    printf 'Installing Bun...\n'
    curl -fsSL https://bun.sh/install | bash
    BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
    export BUN_INSTALL
    PATH="$BUN_INSTALL/bin:$PATH"
    export PATH
    BUN_BIN="$BUN_INSTALL/bin/bun"
  fi
fi

if [ ! -x "$BUN_BIN" ] && ! command -v bun >/dev/null 2>&1; then
  printf 'Error: Bun installation completed but bun binary was not found.\n' >&2
  exit 1
fi

printf 'Installing %s globally via Bun...\n' "$PACKAGE_NAME"
"$BUN_BIN" add -g "$PACKAGE_NAME"
printf 'Done. Run `openpeach --help` to get started.\n'
