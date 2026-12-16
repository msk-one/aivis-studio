#!/usr/bin/env bash
set -euo pipefail

# Baseline macOS / Linux installer for AIVIS Studio
# (bundled with AIVIS Stage 1 + pre-built HyperFrames Visual Studio Editor)
#
# Usage:
#   curl -fsSL https://github.com/msk-one/aivis-studio/releases/latest/download/install.sh | bash
#   ./install.sh --bundle ./aivis-studio-v0.2.0-bundle.tar.gz

REPO="msk-one/aivis-studio"
VERSION="latest"
INSTALL_DIR="${HOME}/.local/share/aivis-studio"
BIN_LINK_DIR="${HOME}/.local/bin"
BUNDLE_PATH=""
NO_PATH_UPDATE=0
SKIP_STAGE1=0
NON_INTERACTIVE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --bundle) BUNDLE_PATH="$2"; shift 2 ;;
    --no-path-update) NO_PATH_UPDATE=1; shift ;;
    --skip-stage1) SKIP_STAGE1=1; shift ;;
    --non-interactive|-y) NON_INTERACTIVE=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

info() { printf '\033[36m[aivis-studio]\033[0m %s\n' "$1"; }
ok()   { printf '\033[32m[aivis-studio]\033[0m %s\n' "$1"; }
warn() { printf '\033[33m[aivis-studio]\033[0m %s\n' "$1"; }

if ! command -v node >/dev/null 2>&1; then
  warn "Node.js 22+ is required. Install via https://nodejs.org/ or brew install node"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "Node.js 22+ is required (detected $(node -v))." >&2
  exit 1
fi
ok "Node.js $(node -v) detected."

if ! command -v ffmpeg >/dev/null 2>&1; then
  warn "FFmpeg not found on PATH. Install with 'brew install ffmpeg' or 'sudo apt install ffmpeg'."
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ARCHIVE_PATH=""
if [[ -n "$BUNDLE_PATH" ]]; then
  ARCHIVE_PATH="$(cd "$(dirname "$BUNDLE_PATH")" && pwd)/$(basename "$BUNDLE_PATH")"
  info "Installing from local bundle: $ARCHIVE_PATH"
else
  if [[ "$VERSION" == "latest" ]]; then
    API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  else
    API_URL="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
  fi
  info "Fetching release metadata from ${API_URL}..."
  RELEASE_JSON="$(curl -fsSL -H "User-Agent: aivis-studio-installer" "$API_URL")"
  ASSET_INFO="$(node -e '
    const rel = JSON.parse(process.argv[1]);
    const tar = (rel.assets || []).find(a => /^aivis-studio-v.*-bundle\.tar\.gz$/.test(a.name));
    const sums = (rel.assets || []).find(a => a.name === "SHA256SUMS.txt");
    if (!tar) process.exit(2);
    console.log(tar.name);
    console.log(tar.browser_download_url);
    console.log(sums ? sums.browser_download_url : "");
  ' "$RELEASE_JSON")"

  ASSET_NAME="$(printf '%s\n' "$ASSET_INFO" | sed -n '1p')"
  ASSET_URL="$(printf '%s\n' "$ASSET_INFO" | sed -n '2p')"
  SUMS_URL="$(printf '%s\n' "$ASSET_INFO" | sed -n '3p')"

  ARCHIVE_PATH="${TMP_DIR}/${ASSET_NAME}"
  info "Downloading ${ASSET_NAME}..."
  curl -fsSL "$ASSET_URL" -o "$ARCHIVE_PATH"

  if [[ -n "$SUMS_URL" ]]; then
    curl -fsSL "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS.txt"
    EXPECTED_HASH="$(grep -E "[[:space:]]+${ASSET_NAME}$" "${TMP_DIR}/SHA256SUMS.txt" | awk '{print $1}' | head -n 1)"
    if [[ -n "$EXPECTED_HASH" ]]; then
      ACTUAL_HASH="$(node -e 'const c=require("crypto"),f=require("fs");console.log(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"));' "$ARCHIVE_PATH")"
      if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
        echo "SHA-256 checksum mismatch for ${ASSET_NAME}" >&2
        exit 1
      fi
      ok "Verified SHA-256 checksum."
    fi
  fi
fi

mkdir -p "${TMP_DIR}/extracted"
info "Extracting bundle..."
tar -xzf "$ARCHIVE_PATH" -C "${TMP_DIR}/extracted"
BUNDLE_ROOT="$(find "${TMP_DIR}/extracted" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [[ -z "$BUNDLE_ROOT" ]]; then
  echo "Extracted archive did not contain an aivis-studio root directory." >&2
  exit 1
fi

rm -rf "$INSTALL_DIR"
mkdir -p "$(dirname "$INSTALL_DIR")"
mv "$BUNDLE_ROOT" "$INSTALL_DIR"

info "Installing runtime Node dependencies (aivis-studio)..."
(cd "$INSTALL_DIR" && npm install --omit=dev --no-audit --no-fund)

HF_CLI_DIR="${INSTALL_DIR}/submodules/hyperframes/packages/cli"
if [[ -f "${HF_CLI_DIR}/package.json" ]]; then
  info "Installing bundled HyperFrames Studio & CLI runtime dependencies..."
  (cd "$HF_CLI_DIR" && npm install --omit=dev --no-audit --no-fund)
fi

AIVIS_DIR="${INSTALL_DIR}/submodules/aivis"
if [[ "$SKIP_STAGE1" -eq 0 && -f "${AIVIS_DIR}/pyproject.toml" ]]; then
  if command -v uv >/dev/null 2>&1; then
    info "Bootstrapping bundled AIVIS Stage 1 Python environment (uv sync)..."
    (cd "$AIVIS_DIR" && uv sync) || warn "uv sync failed; rerun 'uv sync' in ${AIVIS_DIR} later."
  else
    warn "uv not found on PATH; Stage 1 AIVIS is bundled at ${AIVIS_DIR}. Install uv (https://docs.astral.sh/uv/) for Stage 1 video indexing."
  fi
fi

chmod +x "${INSTALL_DIR}/bin/aivis-studio"
if [[ "$NO_PATH_UPDATE" -eq 0 ]]; then
  mkdir -p "$BIN_LINK_DIR"
  ln -sf "${INSTALL_DIR}/bin/aivis-studio" "${BIN_LINK_DIR}/aivis-studio"
  ok "Linked ${BIN_LINK_DIR}/aivis-studio"
fi

ok "Installed AIVIS Studio to ${INSTALL_DIR}"
info "Running baseline configuration wizard..."
if [[ "$NON_INTERACTIVE" -eq 1 ]]; then
  node "${INSTALL_DIR}/dist/cli.js" setup --global --non-interactive
elif [[ ! -t 0 && -r /dev/tty ]]; then
  node "${INSTALL_DIR}/dist/cli.js" setup --global < /dev/tty
else
  node "${INSTALL_DIR}/dist/cli.js" setup --global
fi
