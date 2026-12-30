# E2E run records and failure summary

Create one Markdown file per E2E pass, for example
`2026-10-08-<short-commit>-desktop-chromium.md`,
`2026-10-08-<short-commit>-mobile-chromium.md`, and
`2026-10-08-<short-commit>-iphone-webkit.md`. Keep logs and screenshots in the
CI artifact store or a local ignored artifact directory and link them here.
Never commit secrets or personal data. See the [local browser validation
runbook](../local-browser-validation.md) for exact engine/profile combinations
and machine preflight commands.

## HARD-04 authentication rate-limit profile runs

- [HARD-04 verification summary](2026-10-09-hard04-rate-limits.md)
- [Desktop Chromium](2026-10-09-ffe0d32-desktop-chromium-auth-rate-limit.md)
- [Mobile-size Chromium](2026-10-09-ffe0d32-mobile-chromium-auth-rate-limit.md)

Both reports use the same isolated PostgreSQL/Caddy/Tomcat stack. They are
separate browser-profile outcomes; mobile Chromium is emulation, not physical
Android-device evidence.

## HARD-05 performance reports

- [Desktop Chromium](2026-10-09-hard05-desktop-chromium.md)
- [Mobile-size Chromium](2026-10-09-hard05-mobile-chromium.md)
- [Emulated iPhone 13 WebKit](2026-10-09-hard05-iphone-webkit.md)
- [API request sampler](2026-10-09-hard05-api.md)
- [Report-only threshold proposal](2026-10-09-hard05-gate-proposal.md)
- [Environment preflight and benchmark snapshot](2026-10-09-hard05-environment-preflight.md)

## HARD-07 environment audit

- [2026-10-09 environment preflight (not a test or performance run)](2026-10-09-hard07-environment-preflight.md)
- [Required CI verification](2026-10-09-hard07-ci.md)

## Required report template

```markdown
# E2E run: <profile>

- Date (UTC):
- Start/end time (UTC):
- Commit (full SHA; note whether the worktree was clean at run start):
- Exact command and relevant environment overrides (redact generated secrets):
- Exit status:
- Suites (name and passed/failed/skipped counts for each):
- Compose project:
- Stack retained? If yes, planned window, expiry, and exact project-scoped cleanup command:
- Images (tag and immutable ID):
- Database engine/version and migration result (for stack-backed runs):
- Browser engine/version and profile (viewport and screen, user agent, touch, scale factor):
- Environment (OS/version/architecture, Node, Playwright, Docker, CPU/memory/disk limits):
- Failed cases:
- Failure classification and evidence (confirmed, suspected, or unclassified):
- Artifacts/logs (reviewer-accessible links; storage location, access, and expiry):
- Fixed-data performance (fixture/profile, journey/API, warmups, samples, median, p95, min/max, failures/timeouts, baseline):
- Performance environment (machine load, CPU/memory limits, runtime versions, cache/network state):
- Performance raw data / trace artifacts:

## Failure groups

| Suspected root cause | Case count | Suite count | Cases | Evidence / investigation |
| --- | ---: | ---: | --- | --- |
| Unclassified | 0 | 0 | None | No failures |

## Root-cause corrections

- None yet.
```

Capture actual values while the run is active. If an older transcript lacks a
value, write `Not recorded` and retain it as unknown; never copy metadata from a
nearby run. Link artifacts at a location reviewers can access and record their
retention or expiry. Local `/tmp` paths are provenance notes only until the
artifact is copied to durable ignored storage or CI artifacts.

For new failed browser runs, retain the runner output, scrubbed Playwright
trace, screenshot, browser console/request diagnostics, and scoped container
logs when available. Before sharing, inspect generated JSON and screenshots,
use the trace scrubber supplied by the real-stack runners, and remove any
unsanitized trace if scrubbing fails. Keep private local artifacts under
`harden-tests/local-artifacts/` or `frontend/harden-tests/local-artifacts/`;
these paths are ignored and are not reviewer-accessible. For a PR review, link
only an artifact uploaded to an access-controlled CI run or another explicitly
reviewer-accessible store, and include its expiry. Historical reports may link
local-only evidence or state that it is unavailable; do not imply reviewers can
open a local path.

## Disposable stack reuse and cleanup

By default, each focused runner creates a unique project and removes it on
exit; `scripts/test-run-all.sh` reuses one unique project only within that
single invocation. If a maintainer explicitly plans a longer local reuse
window, keep it within one work session and no longer than four hours. Record
the unique project, image tags and immutable IDs, start time, and expiry in the
run report. Never reuse the development project or a project with a protected
external volume. At expiry, stop only the recorded project. For the standard
smoke stack, run:

```bash
docker compose -p "$COMPOSE_PROJECT_NAME" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml down --volumes --remove-orphans --rmi local
```

For a performance stack, include its compose file in the project-scoped stop
command:

```bash
docker compose -p "$PERFORMANCE_COMPOSE_PROJECT" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml -f compose/docker-compose.performance.yml down --volumes --remove-orphans
```

Confirm the project name is the disposable test project before running either
command. Never use global prune commands or remove protected external volumes.

For a HARD-05 performance report, add these sections beneath the common run
metadata. Keep each desktop Chromium, mobile-size Chromium, and emulated iPhone
WebKit report separate. The phone-sized Chromium profile is responsive/touch
emulation and must not be labeled as a physical Android Chrome run.

```markdown
## Performance workload

- Fixture generator/version and profile:
- Fixture counts and expected result counts:
- Setup/verification/cleanup command and disposable project:
- Journey start and completion signals:
- API method/path and client/server timing source:
- Warm/cold cache and network shaping:
- Warmups / measured samples / outlier policy:
- Machine load and relevant resource limits:
- API timing definition: monotonic request start through response body download;
  state whether connection setup is included and do not call it server latency.
- Browser timing definition: navigation/action start through the semantic UI
  completion signal; retain trace/network data to separate request wait and
  render wait.
- Outlier policy (preserve raw values; any exclusion needs an observable cause):

| Journey/API | Fixture | Warmups | Samples | Median | p95 | Min/max | Failed/timeouts | Raw data |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |

The report-only API sampler is [`frontend/scripts/performance-api-baseline.mjs`](../../frontend/scripts/performance-api-baseline.mjs).
Use a private manifest copied from
[`performance-api.manifest.example.json`](../performance-api.manifest.example.json)
and set `API_BASE_URL` to an isolated local stack. Create data with
[`seed-performance-fixture.mjs`](../../frontend/scripts/seed-performance-fixture.mjs)
using the same Compose project. Fixture output contains a disposable account
token, is written with mode `0600`, and belongs under the ignored
`harden-tests/local-artifacts/` path. Tear down only that named project using
`docker compose -p "$PERFORMANCE_COMPOSE_PROJECT" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml -f compose/docker-compose.performance.yml down --volumes --remove-orphans`.
The sampler includes response
body download, does not isolate connection setup, and does not measure browser
rendering or server-only time. It is not evidence for a browser journey unless
paired with browser timing and functional assertions. Raw output should be
written under an ignored artifact directory and reviewed for secrets before
sharing.

## Baseline comparison

- Comparable run IDs and commits:
- Within-run and between-run variance:
- Proposed absolute and relative thresholds (report-only until approved):
- Rerun / baseline refresh / override policy:
```

When the same failure occurs in multiple cases or suites, count each affected case and suite under one suspected cause. Preserve an `Unclassified` row for failures without evidence. Correct the grouping here after investigation and record the evidence and correction in the detailed run report.

## Cumulative failure groups

Counts below include the initial Chromium run in [2026-10-08-fb8f96a-chromium.md](2026-10-08-fb8f96a-chromium.md), the emulated iPhone WebKit line-history, timer, and board runs, focused desktop Chromium line-history and board reruns, and the incomplete-metadata local board attempt in [2026-10-08-unclassified-board-attempt.md](2026-10-08-unclassified-board-attempt.md). The latter contributes its two unclassified signatures and one recurrence of the archive-footer hit test. These are observed failure occurrences; resolved groups remain listed so later runs can show recurrence.

| Suspected root cause | Case occurrences | Suite occurrences | Last seen | Confirmed correction |
| --- | ---: | ---: | --- | --- |
| Board setup assumes selected board remains a visible tab after overflow | 23 | 1 | 2026-10-08 | Corrected: seed fixture board via API and wait on selected route ID; focused rerun passed setup |
| Session-tracker fixture controls unavailable during keyboard/fill interactions | 9 | 1 | 2026-10-08 | Unclassified pending log/screenshot review |
| Fixed timer/shell overlaps archive footer controls | 4 | 3 | 2026-10-08 | Pending layout investigation |
| WebKit touch caret placement interacts with line-history gutter | 1 | 1 | 2026-10-08 | Pending browser trace |
| WebKit timer API CORS/access-control request | 1 | 1 | 2026-10-08 | Pending network trace and server logs |
| Detached board card locator | 2 | 2 | 2026-10-08 | Pending browser trace; signature occurred in Chromium and WebKit |
| Board menu control unavailable during phone card/view switching | 1 | 1 | 2026-10-08 | Pending responsive-state investigation |
| Unclassified | 2 | 1 | 2026-10-08 | Phone view-switch row absent and board restore selected-tab timeout in the incomplete-metadata local attempt; see report |

The historical table above reconciled to 43 observed failing case
occurrences across 11 failure-group suite occurrences: 40 cases from the six
complete dated reports and 3 from the partial transcript. The partial
transcript is included for failure history only and does not count as
browser-profile coverage.

Later focused HARD-02 runs update that initial 43-case subset to the current
tracked total of 138 case occurrences across 58 failure-group suite
occurrences, as summarized below. The 2026-10-09 HARD-04 browser reports and
HARD-05 timed profile reports report no failed cases. HARD-05 notes exploratory
collector diagnostics but does not record their run or case counts; those
attempts are therefore not folded into the 138 counted occurrences and remain
uncounted rather than being guessed.

## HARD-02 investigation update (2026-10-08)

The focused real-stack board suite was run on commit `63cf4f3` against separate
disposable PostgreSQL stacks in desktop Chromium and mobile-size Chromium. The
reports below record the observed results. Neither run retained a trace,
screenshot, browser console/request log, or server log; the failure summaries
are the only durable evidence. These fresh observations can disposition those
signatures for these runs, but cannot reconstruct the historical failures'
missing DOM/network evidence.

| Historical signature | Investigation disposition | Evidence and limit |
| --- | --- | --- |
| Board setup assumes a visible selected tab after overflow | Not reproduced | The original 23 setup failures stopped after the earlier API-seeding correction. Both HARD-02 board runs completed setup. Historical run artifacts remain unavailable. |
| Session-tracker controls unavailable during keyboard/fill | Insufficient evidence | No tracker rerun or original screenshot/DOM trace was available during this investigation. |
| Archive footer covered by fixed shell/timer | Reproduced | Current desktop run found `null covered by shell dashboard-shell`; current mobile run found the floating timer intercepted archive navigation and covered the footer hit target. Two new suite occurrences, three new case occurrences. Root cause is still suspected at the shared fixed tracker/footer interaction. |
| WebKit touch caret placement and line-history gutter | Insufficient evidence | No current WebKit rerun and no historical trace/screenshot. |
| WebKit timer current-request access-control failure | Insufficient evidence | No current WebKit rerun and no historical request or server log. |
| Detached Gantt card locator | Reproduced | The mobile-size Chromium run reproduced `Element is not attached to the DOM` during scroll. Desktop did not reproduce it. Timing versus rerender cause remains suspected pending trace. |
| More boards unavailable during phone view switching | Reproduced | The mobile-size Chromium run timed out waiting for `button.board-tab-more`; no DOM snapshot was retained, so responsive state cause remains suspected. |
| Three failures in incomplete-metadata board transcript | Insufficient evidence | Original phone view-switch and board-restore causes remain unclassifiable; the archive-footer recurrence is separately evidenced above. The transcript remains excluded from profile results. |

The first HARD-02 pair added five failing case occurrences across two suite
occurrences. Follow-up runs enabled screenshot, trace, command output, exact
image/database metadata, and project-scoped container-log capture. The latest
same-commit pair is [desktop](2026-10-08-6d29b9b-desktop-chromium-board-resilience.md)
and [mobile-size Chromium](2026-10-08-6d29b9b-mobile-chromium-board-resilience.md).
The c415565 pair and 457eff2 desktop run added six observed failures after the
d2cda77 reports; the final 6d29b9b pair added five more. The subsequent
6ebc5d9 board pair added five more failing cases across four failure-group
suite occurrences (archive overlap in both profiles, detached locator and
More boards in mobile Chromium). The f6abf77 line-history pair passed all 12
cases in each profile and added no failure occurrences. The cumulative table
has 138 case occurrences across 58 failure-group suite occurrences: 65 cases
from 17 complete dated reports with failures, 4 test-authoring failures from
exploratory attempts, and 3 from the partial transcript. The f6abf77 line-history,
941b7c4 timer, and 5bba75f search reports passed and add no failing occurrences. The current offline-recovery and keyboard-timer authoring failures and profile outcomes are documented in the [offline recovery report](2026-10-08-offline-accessibility-recovery.md).
The emulated iPhone WebKit line-history report added two reproduced failures
across two failure-group suite occurrences; tracker acceptance repair iterations
added 40 test-authoring failures across six suite occurrences, documented [here](2026-10-08-tracker-acceptance-repair.md). The board race synchronization follow-up adds two corrected test-authoring attempts and one suite occurrence.
The local board browser fixture suite added 13 failures across five failure
groups; see its [report](2026-10-08-board-fixture-suite.md). Fixture suite
failures do not count as real-stack browser-profile coverage.
The partial transcript remains
history-only. “Suite occurrences” counts one suite per failure group in that
suite, so one run can contribute to multiple groups.

The original line-history profile reports are [desktop Chromium](2026-10-08-f6abf77-desktop-chromium-line-history-resilience.md)
and [mobile-size Chromium](2026-10-08-f6abf77-mobile-chromium-line-history-resilience.md).
The latest 13/13 runs are [desktop](2026-10-08-55255ec-desktop-chromium-line-history-resilience.md)
and [mobile-size Chromium](2026-10-08-55255ec-mobile-chromium-line-history-resilience.md),
including a fresh-account empty notes state with keyboard-accessible create and
cleanup. Image/database and detailed browser environment metadata were not
captured by the line-history runner and remain unknown.

The current timer retry profile reports are [desktop Chromium](2026-10-08-941b7c4-desktop-chromium-timer-resilience.md)
and [mobile-size Chromium](2026-10-08-941b7c4-mobile-chromium-timer-resilience.md).
Both passed 3/3, including a timer draft 503 and user-initiated recovery. These
runner transcripts do not include screenshots/traces or immutable image IDs.

The search recovery profile reports are [desktop Chromium](2026-10-08-5e0cc54-desktop-chromium-search-resilience.md)
and [mobile-size Chromium](2026-10-08-5e0cc54-mobile-chromium-search-resilience.md).
Both passed 1/1 after an injected 503 and keyboard retry to the explicit empty state.
Test-authoring failures from the exploratory timer and search attempts are
reconciled in the separate [investigation report](2026-10-08-resilience-test-authoring-investigations.md)
and do not count as profile coverage.

The emulated iPhone WebKit line-history report is [here](2026-10-08-1dc2a34-iphone-webkit-line-history-resilience.md).
It passed 11/13 and reproduced the touch caret/gutter issue and timer API
access-control errors. The runner retained only passing screenshots, so both
failures remain without traces or network/server logs.

| Suspected root cause | Case occurrences | Suite occurrences | Last seen | Confirmed correction |
| --- | ---: | ---: | --- | --- |
| Board setup assumes selected board remains a visible tab after overflow | 23 | 1 | 2026-10-08 | Corrected in earlier run; no setup failure in current board runs. |
| Session-tracker fixture controls unavailable during keyboard/fill interactions | 9 | 1 | 2026-10-08 | Insufficient evidence; historical artifacts unavailable. |
| Fixed timer/shell overlaps archive footer controls | 26 | 16 | 2026-10-08 | Reproduced in real-stack desktop/mobile Chromium and the local board fixture suite; the capture-enabled follow-up again finds `.dashboard-shell` over the archive footer. The latest screenshot, scrubbed trace, and scoped stack logs are local-only; product layout investigation remains. |
| WebKit touch caret placement interacts with line-history gutter | 2 | 2 | 2026-10-08 | Reproduced by the emulated iPhone WebKit line-history report; trace unavailable. |
| WebKit timer API CORS/access-control request | 2 | 2 | 2026-10-08 | Reproduced by the emulated iPhone WebKit line-history report; network/server logs unavailable, cause remains unconfirmed. |
| Detached board card locator | 6 | 6 | 2026-10-08 | Reproduced in four mobile Chromium runs; latest trace retained locally; timing versus rerender remains suspected. |
| Board menu control unavailable during phone card/view switching | 6 | 6 | 2026-10-08 | Reproduced in five mobile Chromium runs; latest screenshot/trace retained locally; responsive state cause suspected. |
| Unclassified | 2 | 1 | 2026-10-08 | The incomplete-metadata attempt retains two unresolved signatures. |
| Test-authoring synchronization/assertion issues | 14 | 13 | 2026-10-08 | Four timer retry iterations, three search live-region/empty-state locator attempts, two board race cache/synchronization attempts, two overlong search-title fixture attempts, and three line-history overlap-helper false positives failed during authoring; corrected and documented in the exploratory investigation, [board synchronization follow-up](2026-10-08-board-race-synchronization-followup.md), [offline recovery report](2026-10-08-offline-accessibility-recovery.md), and [long-content report](2026-10-08-long-content-resilience.md). No durable traces retained for the initial attempts. |
| Line-history gutter overlaps long list/code lines on phone | 0 | 0 | 2026-10-08 | Initial failures were a false positive from the overlap helper; visual inspection and text-node measurement show the content and stamp columns are separated. See the [long-content report](2026-10-08-long-content-resilience.md). |
| Tracker acceptance fixture repair | 40 | 6 | 2026-10-08 | Repeated runs exposed stale control selectors and assumptions; repaired against the current UI and the final 10/10 fixture suite passed. Evidence and output are retained in the tracker repair report. |
| Board fixture card-label picker assumptions | 4 | 1 | 2026-10-08 | Four stale selector/measurement assumptions were updated against the shared LabelPicker and passed in a focused rerun. |
| Board fixture card-editor overflow | 2 | 1 | 2026-10-08 | Dialog/footer overflow at 1280px reproduced; focused rerun measured 373px of footer overflow. |
| Board fixture phone-landscape scroll region | 1 | 1 | 2026-10-08 | Reproduced a 31px body scroll area in compact landscape. |
| Board fixture route state synchronization | 1 | 1 | 2026-10-08 | `waitForURL` timed out after route had already reached the expected URL; fixture test synchronization issue. |

The detached Gantt locator remains classified as a suspected synchronization
or rerender issue because it recurred in the c415565 and 6d29b9b mobile runs
after not reproducing in the d2cda77 follow-up. The latest trace is retained
locally.

The earlier `Unclassified` count is preserved because the local transcript does
not support a root-cause assignment. Reproduced and insufficient-evidence
signatures remain listed so the cumulative table does not erase prior failures.
