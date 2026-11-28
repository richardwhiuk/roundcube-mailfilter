#!/bin/sh
# Builds tests/oracle/harness: maildrop's own lexer and parser, with stub
# headers in place of the rest of maildrop, so that tests can check our
# ports against the real thing.
#
#   tests/oracle/build.sh /path/to/maildrop-3.2.1
#
# Source: https://sourceforge.net/projects/courier/files/maildrop/
set -eu
src=${1:?usage: build.sh /path/to/maildrop-source}
here=$(cd "$(dirname "$0")" && pwd)
m="$src/libs/maildrop"
[ -f "$m/recipeparse.C" ] || { echo "no $m/recipeparse.C" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"
# The sources include "config.h" etc. from their own directory, so copy them
# next to the stubs rather than using -I.
cp "$m/lexer.C" "$m/lexer.h" "$m/token.C" "$m/token.h" \
   "$m/recipeparse.C" "$m/recipe.C" "$m/recipe.h" "$work/src/"
cp "$here"/stubs/*.h "$here/harness.C" "$work/src/"
cp "$here/dbobj.h" "$work/"   # included as "../dbobj.h"

c++ -std=c++17 -w -o "$here/harness" \
	"$work/src/harness.C" "$work/src/lexer.C" "$work/src/token.C" \
	"$work/src/recipeparse.C" "$work/src/recipe.C"
echo "built $here/harness"
