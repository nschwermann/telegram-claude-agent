#!/usr/bin/env bash
# Install (or reinstall) the Foundry Bot listener as a launchd LaunchAgent.
# Substitutes the plist template with the resolved node path + repo dir, then loads it.
#
# Prereqs: `pnpm build` has been run (dist/index.js exists) and .env is filled in.
set -euo pipefail

LABEL="com.futuresfoundry.foundrybot"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TEMPLATE="$SCRIPT_DIR/$LABEL.plist"
DEST="$HOME/Library/LaunchAgents/$LABEL.plist"

NODE_BIN="$(command -v node)"
if [[ -z "$NODE_BIN" ]]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi
if [[ ! -f "$REPO_DIR/dist/index.js" ]]; then
  echo "error: $REPO_DIR/dist/index.js not found — run 'pnpm build' first" >&2
  exit 1
fi

# PATH the agent runs with — include claude (~/.local/bin) and node's dir.
AGENT_PATH="$(dirname "$NODE_BIN"):$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p "$HOME/Library/LaunchAgents"
mkdir -p "$HOME/Library/Logs/foundry-bot"

sed \
  -e "s#__NODE_BIN__#$NODE_BIN#g" \
  -e "s#__REPO_DIR__#$REPO_DIR#g" \
  -e "s#__PATH__#$AGENT_PATH#g" \
  -e "s#__HOME__#$HOME#g" \
  "$TEMPLATE" > "$DEST"

echo "wrote $DEST"

# Reload cleanly.
launchctl unload "$DEST" 2>/dev/null || true
launchctl load -w "$DEST"

echo "loaded $LABEL"
echo "logs: $HOME/Library/Logs/foundry-bot/{out,err}.log"
echo "manage: launchctl list | grep $LABEL   # status"
echo "        launchctl unload $DEST          # stop"
