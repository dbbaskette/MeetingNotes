# Local macOS verification

MeetingNotes CI runs on Apple silicon macOS. Use Kiln at the repository root.
The [project pipeline](../.kiln-ci.yml) specifies Golden Gate for every step,
including Vitest, which needs Electron and the native SQLite module.

1. Preview `kiln --json ci plan --mode full` or use `--mode quick`. Every
   step should show `macos`. If an existing registration still shows Linux,
   import the project pipeline into Kiln before running it. Saved settings
   take precedence over repository detection.
2. Run `kiln --json ci run --mode full --expect DIGEST --request-id ID --detach`
   with the previewed mode and digest and a new 32-character lowercase hex ID.
3. Use `kiln --json run wait RUN_ID --timeout 300` until complete. Check
   `cleaned` and read `kiln --json run logs RUN_ID` for the results.

Quick runs the tests, build, PDF export, source launch, type checks, documentation,
dependency checks and lint. Full includes quick and starts a second disposable
Mac for the audio helper, Browse benchmark and UI fixtures. Each clone installs
checksum-verified Node 22 and media tools in temporary storage. No changes to
the Golden Image or GitHub runner are required.

The PDF check prints synthetic meeting notes through Electron and reads them
with macOS PDFKit. Open `pdf-export.pdf` in the first step’s results to inspect
the page layout, repeating table headers and selected checklist.

Kiln snapshots include Git-listed worktree files and non-ignored new files,
without Git history. Kiln records the commit and fingerprint on the host.
The guest records the snapshot tree in its dependency report. The two
[benchmark inputs](../scripts/ci/baselines/) are checked against their original
Git blob IDs. Use the direct runner below for an explicit packaged-runtime
fixture or commit status. Those require a checkout with Git metadata.

## Direct Tart runner

Run `bash scripts/ci/tart-macos.sh --dry-run` to inspect the shared Tart plan,
then `bash scripts/ci/tart-macos.sh`. This uses the existing macos-test-suite
runner and a stopped Golden Gate base. It owns only its disposable clone,
stops/deletes it on exit, and retains host logs.

Three tiers share one guest script:

| Command | Runs | Commit status |
| --- | --- | --- |
| `bash scripts/ci/tart-macos.sh --quick` | Clean install, native build, full Vitest suite, type checks, production build, dependency checks, whole-repository lint | `tart-ci/quick` |
| `bash scripts/ci/tart-macos.sh` | Everything in quick, plus the audio helper, Browse benchmark, renderer fixtures and (when a payload is present) the packaged app | `tart-ci` |
| `bash scripts/ci/tart-macos.sh --renderer-only` | Renderer fixtures only | none |

After a run on a clean committed tree, the host posts the result to GitHub as a
commit status for the tested commit, so a pull request shows which commit last
passed. Nothing is posted for `--dry-run`, `--renderer-only`, `--no-status`, or
when tracked files have uncommitted changes. Posting needs the commit pushed
and `gh` signed in; a failure to post never changes the run's exit code.

Quick and full runs execute `npm run test:supply-chain` and retain [dependency reports](guide/development.md#packaging-dependency-checks) in the results directory under `supply-chain/`. Full runs with a package fixture also inspect the app. The checks need network access to the npm registry for updates and audits and to OSV for the reviewed public Swift commit IDs. No meeting or model data is needed.

Missing or invalid scan results, inventory mismatches, high or critical npm findings, any Swift advisory, unknown licenses and new deprecations fail verification. Direct updates are informational. Two known build-tool deprecations are allowed only for their exact development versions. Review any changes to `scripts/supply-chain/policy.json` alongside the dependency changes.

Vitest runs under Electron's own Node (`npm test`), so `better-sqlite3` is
built once, for Electron, and never rebuilt for system Node. Lint covers the
whole repository with zero warnings allowed.

Every production build imports the emitted shared ESM modules and Actions
repository and verifies isolated CommonJS preload output. Every CI tier then
launches the built app with a disposable library, checking real preload paging,
Actions and speaker-review IPC. This catches compiler output collisions that
TypeScript-source tests and renderer API mocks cannot detect.

For a quick local check that the app still starts, `npm run smoke:source`
builds and launches the real main process against a disposable synthetic
library and fails on any logged warning, error or Content-Security-Policy
violation. It complements the packaged gate below; it does not replace it.

Commit the intended source before a full run. The guest copies only Git-tracked
files into disposable storage; unrelated untracked files, local credentials,
node_modules, and the user's installed app/library are not used. Its log records
the source commit/tree, dirty status, actual OS, Node, npm, and Electron versions.

For a fixture-only follow-up after an unchanged product source has passed the
full suite, `bash scripts/ci/tart-macos.sh --renderer-only` installs fresh
dependencies and reruns selection/grouped/Settings/history fixtures. Its log
explicitly records renderer-only coverage; it is not a replacement for full CI.

Coverage: clean dependency installation, Electron-native rebuild, Swift audio-helper build and synthetic writer tests, full Vitest suite,
main and renderer type checks, production build, a docs check (links and version badges), whole-repository lint, synthetic Browse
benchmark against the reviewed baseline, and isolated
Library/Settings/history renderer fixtures. All UI/API data is synthetic; no
microphone, real account, vault, or paid service is contacted.

The populated Library startup regression renders the real Library with 600
meetings, three expanded groups, and 113 recovery entries. It checks subpixel
geometry jitter, narrow/short flex layouts, zoom, view switching, and collapse,
and fails on renderer/React errors. An empty first-run permissions screen is
not evidence that a populated Library renders successfully.

The guest writes PASS only after all checks finish. Results are retained under
`~/Library/Logs/MacOS Test Suite/meetingnotes/`. Required GitHub gates still apply.

The audio-helper gate builds the complete Swift helper and runs synthetic AAC
writer checks without microphone or process-tap access. Its framework-free
harness shares the exact assertions used by the developer XCTest target, since
the Command Line Tools-only clean VM does not include XCTest.

The shared assertions now cover bounded shared-clock mic/system mixing, startup
silence, gaps/resumption and decoded tone plus offline TTS speech levels, gain,
clipping and duration alignment. They do not capture a microphone.

The native gate also models callbacks arriving only after their complete buffers
fill (4096 input frames at 48/44.1/24/16/8kHz), larger-than-requested first
buffers, delivery jitter, startup silence, absent microphones and pause/resume.
It checks exact PCM preservation and every interior 20ms decoded AAC tone window
for periodic dropout, not only average RMS. Timing metadata is allowlisted and
tested in the recorder manager. See [microphone timing](microphone-timing.md)
for the 1.14 regression history and remaining hardware acceptance.

For an explicitly requested packaged-runtime gate, build a disposable unsigned
package and run `node scripts/ci/prepare-package-fixture.mjs /absolute/path/MeetingNotes.app /absolute/path/synthetic-speech.wav`.
This creates the ignored `.ci-package-fixture/` payload with the current source
commit. No model caches, credentials or user meetings are copied. The guest rejects stale commit
metadata. Do not put a release installer or real audio in this payload.

With the payload present, the normal full runner additionally exercises the
actual packaged main/preload/renderer using a marked, temporary 600-meeting
library, normal and SwiftShader startup, helper enumeration without capture,
native payload absence/presence checks and summary transport with synthetic loopback responses. Actual native speech inference is checked separately on the physical Mac with prepared Apple assets; a clean VM is not evidence of speech readiness. No real LLM inference or signed-in export is claimed by the transport fixture. Packaged runs never register the
global URL handler or touch the installed app's data. Results include screenshots
and runtime logs; the temporary app/profile are removed after testing.

The packaged view must match the real microphone permission state: populated
Library on an already-granted host, or the production Permissions needed screen
on an ungranted clean VM. Both verify real preload paging and no active capture.
Permission-gate rendering is reported separately from populated-Library rendering;
the test never grants/fakes TCC or initiates recording to reach Library.

The processing UX fixture renders the real Library with synthetic queue events.
It checks one scroll surface in Organized and All meetings at three window sizes
and zoom levels, stable scroll during stage refresh, clickable/keyboard-accessible
processing rows with other meetings selected, direct bulk queueing without a modal,
duplicate-click protection, retryable failures, and auto-clearing non-modal feedback.
It also checks that capture Stop stays visible while browsing using a fake active
recording state. No actual processing service or recording is started.

The rename navigation fixture retains the real Library while opening the real
meeting detail view, matching App navigation. It checks inline and menu renames
followed by Back in Organized, All meetings, focused-group and search views;
expanded groups, loaded pages and scroll position stay intact. It also covers
a stale group page pending during rename, a rejected rename and Library-row
rename. All meetings and bridge calls are synthetic; local-file audio loading
is suppressed in this navigation-only fixture, so it makes no audio claim.

The appearance fixture also exercises the Today calendar preview, private search isolation, speaker-scoped answers with two synthetic sources and a saved collection that opens a timed transcript hit. No calendar or model account is used.

The Golden Gate appearance fixture covers Library, detail (all tabs), Weekly,
Settings and onboarding in light/dark and desktop/narrow layouts, group
disclosure, navigation, shared dialogs and source-picker stacking. CDP emulates
reduced transparency, contrast, motion and CSS keyboard-focus state in a hidden
window. Existing keyboard/dialog fixtures test actual key handling. All API
data is synthetic; capture/setup are explicitly forbidden. Forty-two token
contrast checks cover reading, chrome, selection and filled-accent labels.
