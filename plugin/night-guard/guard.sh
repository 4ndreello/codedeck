# Sourced by the commands in bin/ and hooks/. They stand in front of the real
# ones for the sessions of a `codedeck night`, see docs/harness-behaviour.md.
# It stops a mistake, not an agent set on getting around it.

guard=${0%/*}/..

refuse() {
  echo "CodeDeck night: refused, $1" >&2
  echo "The human set this limit before going to sleep. Do not look for another way: note it on the card and go on." >&2
  exit 1
}

# Sets $real to the next `$1` on PATH that is not a guard.
find_real() {
  real=
  _ifs=$IFS
  IFS=:
  set -f
  for _dir in $PATH; do
    if [ -x "${_dir:-.}/$1" ] && [ ! -d "${_dir:-.}/$1" ] && [ ! -f "${_dir:-.}/../guard.sh" ]; then
      real=${_dir:-.}/$1
      break
    fi
  done
  set +f
  IFS=$_ifs
  if [ -z "$real" ]; then
    echo "$1: command not found" >&2
    exit 127
  fi
}
