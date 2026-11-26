# Sourced by the bin/ launchers. Sets $repo and $node_bin: the Node that better-sqlite3 (a
# native module) was built for, i.e. the one the listener's LaunchAgent runs.
#
# Never trust `node` on PATH. Login shells, including the one claude -p's Bash tool uses,
# source ~/.zprofile, which can put another `node` first (on the original host, a tool's
# bundled Node 22, ABI 127). The module is built for Node 24 (ABI 137). Running it on the
# wrong Node fails with NODE_MODULE_VERSION, and macOS also prompts for file access,
# because that binary has never been granted iCloud or external-drive access.
#
# Order: $FOUNDRY_NODE (the listener passes its own process.execPath to the engine), then
# the installed plist's ProgramArguments[0], then PATH as a last resort.
self="$0"
while [ -L "$self" ]; do
  link="$(readlink "$self")"
  case "$link" in /*) self="$link" ;; *) self="$(dirname "$self")/$link" ;; esac
done
repo="$(cd "$(dirname "$self")/.." && pwd)"
. "$repo/ops/env-get.sh"

node_bin="${FOUNDRY_NODE:-}"
if [ ! -x "$node_bin" ]; then
  plist="$HOME/Library/LaunchAgents/$(env_get LAUNCHD_LABEL local.foundry-bot).plist"
  node_bin=""
  [ -f "$plist" ] && node_bin="$(plutil -extract ProgramArguments.0 raw "$plist" 2>/dev/null || true)"
fi
[ -x "$node_bin" ] || node_bin="$(command -v node)"
