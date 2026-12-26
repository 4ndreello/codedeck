# BASH_ENV of the sessions of a `codedeck night`. A login shell, which is what
# codex runs its commands in, has read the user's profile by now, and that may
# have put other directories in front of the guard. Other shells are left as
# they are: a script under test may put its own commands first on purpose.
if shopt -q login_shell; then
  _guard=$(cd "${BASH_ENV%/*}/bin" && pwd)
  case ${PATH-} in
    "$_guard":*) ;;
    *) PATH=$_guard:${PATH-} ;;
  esac
  unset _guard
fi
if [ -n "${CODEDECK_NIGHT_BASH_ENV-}" ] && [ -r "$CODEDECK_NIGHT_BASH_ENV" ]; then
  . "$CODEDECK_NIGHT_BASH_ENV"
fi
