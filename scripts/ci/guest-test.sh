#!/usr/bin/env bash
set -euo pipefail
source_root="/Volumes/My Shared Files/source"
results_root="/Volumes/My Shared Files/results"
export PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export npm_config_userconfig=/dev/null
test_mode="${1:-full}"
[[ "$test_mode" == full || "$test_mode" == renderer || "$test_mode" == quick || "$test_mode" == extended ]] || exit 2
task_root="$(mktemp -d /tmp/meetingnotes-ci.XXXXXX)"
trap 'printf "Guest exit: %s\n" "$?" >> "$results_root/environment.txt"' EXIT
git_source() { git -c "safe.directory=$source_root" -C "$source_root" "$@"; }
if [[ "${CI_SOURCE:-}" == "$source_root" && ! -e "$source_root/.git" ]]; then
  # Kiln mounts a read-only source snapshot and its own temporary runner.
  # Hash the exact inputs before installing dependencies. Kiln records HEAD
  # and the worktree fingerprint in the host run record.
  tar -C "$source_root" --exclude='./ci-????????????????????????????????.sh' --exclude='./.kiln-????????' -cf - . | tar -xf - -C "$task_root"
  source_index="$(mktemp -d /tmp/meetingnotes-index.XXXXXX)"
  git init --bare -q "$source_index"
  snapshot_git() { git -C "$task_root" --git-dir="$source_index" --work-tree="$task_root" "$@"; }
  snapshot_git add -f .
  source_tree="$(snapshot_git write-tree)"
  source_commit=""
  dirty=1
  source "$task_root/scripts/ci/kiln-tools.sh"
else
  git_source ls-files -z | tar -C "$source_root" -c --null -T - -f - | tar -x -f - -C "$task_root"
  source_commit="$(git_source rev-parse HEAD)"
  source_tree="$(git_source rev-parse 'HEAD^{tree}')"
  dirty=0
  if [[ -n "$(git_source status --porcelain --untracked-files=no)" ]]; then dirty=1; fi
fi
cd "$task_root"
{
  sw_vers
  uname -m
  node --version
  npm --version
  printf 'Coverage: %s\n' "$test_mode"
  printf 'Commit: %s\nTree: %s\n' "${source_commit:-see Kiln run record}" "$source_tree"
  if [[ -n "$source_commit" ]]; then git_source status --short; fi
} > "$results_root/environment.txt"
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 22 ]] || { printf 'Node 22 required\n' >&2; exit 1; }
run_check() {
  local name="$1"; shift
  "$@" 2>&1 | tee "$results_root/$name.log"
  printf '%s: PASS\n' "$name" >> "$results_root/checks.txt"
}
run_check install npm ci
# Each Kiln step runs in a fresh VM. Both need the Electron-native modules
# and built app, but only the first runs the unit tests and static checks.
if [[ "$test_mode" != renderer ]]; then
  run_check native-electron npm run rebuild:electron
fi
if [[ "$test_mode" == quick || "$test_mode" == full ]]; then
  # Serialize SQLite/native-addon tests so they do not starve watcher polls.
  run_check tests env ELECTRON_RUN_AS_NODE=1 npx electron node_modules/vitest/vitest.mjs run --pool=forks --maxWorkers=1
fi
if [[ "$test_mode" == full || "$test_mode" == extended ]]; then
  run_check audio-helper bash scripts/ci/audio-helper-smoke.sh "$task_root/native-build"
fi
run_check build npm run build
if [[ "$test_mode" != extended ]]; then
  run_check pdf-export env ELECTRON_RUN_AS_NODE= ./node_modules/.bin/electron scripts/ci/pdf-smoke.mjs "$results_root/pdf-export.pdf"
  run_check pdf-layout swift scripts/ci/pdf-layout.swift "$results_root/pdf-export.pdf"
  run_check renderer-types npx tsc --noEmit -p tsconfig.json
  run_check fixture-types npx tsc --noEmit -p scripts/library-pagination-fixture/tsconfig.json
  run_check source-launch bash scripts/ci/source-smoke.sh
  run_check main-types npx tsc --noEmit -p tsconfig.node.json
  run_check docs node scripts/ci/check-docs.mjs
fi
if [[ "$test_mode" == quick || "$test_mode" == full ]]; then
  run_check supply-chain-tests npm run test:supply-chain
  report_args=(--out "$results_root/supply-chain" --guest)
  if [[ "$test_mode" == full && -f "$source_root/.ci-package-fixture/manifest.json" ]]; then
    package_commit="$(node -p 'require(process.argv[1]).sourceCommit' "$source_root/.ci-package-fixture/manifest.json")"
    [[ -n "$source_commit" && "$package_commit" == "$source_commit" ]] || { printf 'Stale package payload\n' >&2; exit 1; }
    report_args+=(--app "$source_root/.ci-package-fixture/MeetingNotes.app")
  fi
  if [[ -z "$source_commit" ]]; then report_args+=(--snapshot); fi
  run_check supply-chain env MN_SOURCE_COMMIT="$source_commit" MN_SOURCE_TREE="$source_tree" MN_SOURCE_DIRTY="$dirty" \
    node scripts/supply-chain/report.mjs "${report_args[@]}"
fi
if [[ "$test_mode" != extended ]]; then
  run_check lint npm run lint
fi
if [[ "$test_mode" == quick ]]; then
  # Fast tier for every branch: install, native build, tests, types, build,
  # lint. It skips the audio helper, benchmark, UI fixtures and packaged app.
  printf 'Electron: ' >> "$results_root/environment.txt"
  node -p 'require("electron/package.json").version' >> "$results_root/environment.txt"
  printf 'PASS\n' > "$results_root/result.txt"
  exit 0
fi
if [[ "$test_mode" == full || "$test_mode" == extended ]]; then
  run_check browse-benchmark node --import tsx scripts/bench-browse.mjs
else
  export MN_FIXTURE_MODES=rows,selection,grouped,startup,settings,sources,capture,epic243,terminology,processing,rename,appearance
fi
run_check renderer-fixtures env MN_FIXTURE_FOCUS=1 MN_FIXTURE_RESULTS="$results_root" node scripts/library-pagination-fixture.mjs
run_check speech-beta-ui env ELECTRON_RUN_AS_NODE=1 MN_BETA_UI_RESULTS="$results_root/speech-beta-ui" ./node_modules/.bin/electron scripts/speech-benchmark/ui-smoke.mjs
# An optional task-owned package payload allows the same clean-Mac runner to
# verify the actual packaged main/preload/renderer and bundled inference. It
# is never fetched from a release or installed into /Applications.
if [[ -f "$source_root/.ci-package-fixture/manifest.json" ]]; then
  package_commit="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sourceCommit' "$source_root/.ci-package-fixture/manifest.json")"
  [[ -n "$source_commit" && "$package_commit" == "$source_commit" ]] || { printf 'Stale package payload\n' >&2; exit 1; }
  run_check packaged-runtime bash scripts/ci/package-smoke.sh "$source_root/.ci-package-fixture" "$results_root/package"
else
  printf 'Packaged runtime: not requested (no task-owned payload)\n' >> "$results_root/environment.txt"
fi
printf 'Electron: ' >> "$results_root/environment.txt"
node -p 'require("electron/package.json").version' >> "$results_root/environment.txt"
printf 'PASS\n' > "$results_root/result.txt"
