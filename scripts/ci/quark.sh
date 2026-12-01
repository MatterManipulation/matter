#!/usr/bin/env bash
# bash scripts/ci/quark.sh <quark>: a quark repository's check, as
# .github/workflows/quark.yml runs it on a pull request, on Linux with this
# checkout's Node and pnpm and scripts/linux-deps.sh's packages.
#
# Builds this checkout's kit (`pnpm install`, `pnpm build`) into a home of its
# own (scripts/ci/kit-home.ts) where no Matter starts and no provider is
# installed: a published quark carries the contracts it uses. Then, with the
# kit's own npm (a quark's devEngines refuses an older one), the quark's
# `npm ci`, `matter-quark link`, `check`, `test` under Xvfb, Biome and
# `build`. Every command names the home's launcher or the kit's tools by path,
# so none reaches an installed Matter; the home goes when the script ends.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "bash scripts/ci/quark.sh <quark>" >&2
  exit 2
fi
matter=$(cd "$(dirname "$0")/../.." && pwd -P)
quark=$(cd "$1" && pwd -P)

# Resolved, as matter-quark compares resolved homes.
work=$(realpath "$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/matter-quark-check.XXXXXX")")
trap 'rm -rf "$work"' EXIT
home="$work/home"

section() { echo "::group::$1"; }
done_section() { echo "::endgroup::"; }

section "Build Matter's kit"
cd "$matter"
pnpm install --frozen-lockfile
pnpm build
done_section

section "Make the kit's home"
tools=$(node scripts/ci/kit-home.ts "$home" | tail -n 1)
matter_quark="$home/bin/matter-quark"
npm="$tools/npm"
export MATTER_HOME="$home"
export PATH="$home/bin:$tools:$PATH"
echo "MATTER_HOME=$MATTER_HOME"
echo "matter-quark: $matter_quark"
echo "npm: $npm ($("$npm" --version))"
# A quark's tests may commit in repositories of their own: where Git has no
# identity (a runner's), one for this run alone, leaving Git's settings be.
if ! git config user.email > /dev/null; then
  export GIT_AUTHOR_NAME="Matter CI" GIT_AUTHOR_EMAIL=ci@localhost
  export GIT_COMMITTER_NAME="Matter CI" GIT_COMMITTER_EMAIL=ci@localhost
  echo "Git identity: Matter CI, for this run"
fi
done_section

cd "$quark"
section "Install"
"$npm" ci --no-audit --no-fund
"$matter_quark" link .
done_section

section "Type check"
"$matter_quark" check .
done_section

section "Test"
xvfb-run -a "$matter_quark" test .
done_section

section "Biome"
./node_modules/.bin/biome check .
done_section

section "Build"
"$matter_quark" build . --out "$work/built/quark"
done_section

echo "The quark passed its check on Matter's kit."
