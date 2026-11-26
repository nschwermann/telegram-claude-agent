# Sourced by ops/install-launchd.sh and bin/pinned-node.sh. Defines env_get, which reads one
# key from the repo's .env without executing it (the file is data, not a script):
#   env_get KEY [default]   -> the value, unquoted, inline comment stripped, ~/ expanded
# Needs $repo (or $REPO_DIR) set to the repo root.
env_get() {
  _envfile="${repo:-$REPO_DIR}/.env"
  _v=""
  if [ -f "$_envfile" ]; then
    _v="$(sed -n "s/^$1=//p" "$_envfile" | tail -n 1 | sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")"
  fi
  [ -n "$_v" ] || _v="${2:-}"
  case "$_v" in "~/"*) _v="$HOME/${_v#\~/}" ;; esac
  printf '%s' "$_v"
}
