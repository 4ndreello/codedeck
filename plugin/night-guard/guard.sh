# Sourced by the commands in bin/ and hooks/. They stand in front of the real
# ones for the sessions of a `codedeck night`, see docs/harness-behaviour.md.
# It stops a mistake, not an agent set on getting around it.

refuse() {
  echo "CodeDeck night: refused, $1" >&2
  echo "The human set this limit before going to sleep. If the line above does not say how to go on, note it on the card and go on with something else. Do not work around it." >&2
  exit 1
}

# Sets $real to the next `$1` on PATH after the guard. Not the first one that
# is no guard: a wrapper in front, which calls us, would be called back forever.
find_real() {
  real=
  _after=$PATH
  case $PATH in *"${0%/*}:"*) _after=${PATH#*"${0%/*}:"} ;; esac
  # The same process again: what we handed over to has called us back, as the
  # shims of rbenv do for the system's own version. Go on after it.
  _last=
  case ${CODEDECK_NIGHT_LAST-} in "$$ "*"/$1") _last=${CODEDECK_NIGHT_LAST#* } ;; esac
  _ifs=$IFS
  IFS=:
  set -f
  for _dir in $_after; do
    if [ -n "$_last" ]; then
      [ "${_dir:-.}/$1" != "$_last" ] || _last=
    elif [ -x "${_dir:-.}/$1" ] && [ ! -d "${_dir:-.}/$1" ] && [ ! -f "${_dir:-.}/../../guard.sh" ]; then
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
  export CODEDECK_NIGHT_LAST="$$ $real"
}
