# Relay — resumable task lab (prototype)

Relay is a judge-facing prototype for one fixed planning brief:

> Plan a two-hour open-source field session for 12 students in Roorkee starting now. Current weather chooses outdoors or indoors; public GitHub metadata supplies the case study.

A judge can run the brief, pause at a task boundary, reload the page, resume, and check that completed tasks and adapter calls were not repeated. Every external number is labelled **LIVE** or **CACHED** and carries a source and fetch time. When adapters are absent, Relay stays honest: it blocks, explains the missing setup, and offers a **local mechanism drill** that proves persistence without pretending to have weather.

This repository is a prototype, not a finished submission. It does not contain credentials, does not call GitHub/Open-Meteo directly, and does not invent model calls, benchmarks, or demo results.

## Run

Node 24+ is required. There are no npm dependencies.

```sh
PORT=4173 DATA_DIR=/tmp/relay-state npm start
# open http://localhost:4173
```

`server.mjs` binds `0.0.0.0` and serves the dependency-free app from the project root. State is persisted as JSON under `DATA_DIR`; the default is a temporary directory. `DATA_DIR` inside the project tree is refused. Run exactly one server process per `DATA_DIR`; the JSON ledger and run locks are in-process. Set `DATA_DIR` explicitly on a host that must keep runs across replacement; a temporary fallback will not survive it.

```sh
npm test        # node:test suites
npm run check   # syntax checks for server, app and library modules
```

## What is proven by this prototype

- **Server-persisted runs.** Runs, tasks, evidence, events and call counts are written atomically to `DATA_DIR/runs/*.json`; a reload or process restart reads them back.
- **Pause at a boundary.** A running run pauses between tasks. If a request is in flight, pause is recorded and applied after the result is persisted.
- **Resume skips completed work.** Completed tasks are not re-executed, and cached evidence does not spend a new adapter call. Each resume writes a checkpoint of completed task ids, end times and attempt counts; verification later compares live task state against those checkpoints and fails the artifact if a completed task was re-run.
- **Honest call accounting.** A call is added to the per-run ledger and the shared rolling-hour ledger *before* dispatch. A failed or interrupted call stays counted. The home view reads local rolling-hour usage from `/api/config`, so it shows the stored count rather than a hardcoded zero; it still does not probe an adapter.
- **Unknown-outcome handling.** If the process restarts (or the page detaches) while a dispatch is pending, the run enters `reconcile`. Relay never auto-retries. The judge must choose retry (new call), skip the source (artifact becomes INCOMPLETE), or abandon.
- **Bounded adapters.** Fixed same-origin paths, one weather and one GitHub call per live run, a 10-minute cache, a 3-attempt per-adapter cap, and a 30-calls-per-adapter-per-hour shared ledger.
- **Deterministic planning.** The venue rule, 120-minute schedule and verification are local code. No model runs at runtime.
- **Honest artifact modes.** LIVE, CACHED, REPLAY and DRILL are distinct. No replay is bundled, so the app says so; a live failure never silently falls back to a recorded fixture.
- **Offline behavior.** Missing adapter routes produce an actionable blocked state plus a local drill. No fake temperature, stars, issues, or plan is produced.

## What still needs a live test

1. **Adapter routes.** This environment did not provision `/__observer/api/weather` or `/__observer/api/github`, so the real same-origin routes were not probed. The live path is exercised in tests against a fake same-origin adapter with documented payloads. A deployment must confirm both routes, their response shape, CORS/auth behavior (none expected), and quota-exhaustion behavior.
2. **Response nesting.** The brief guarantees current `temperature_2m` and `precipitation` and repository `name`, `description`, `stars`, `language`, `issues`, but not nesting. Relay accepts Open-Meteo's documented `current`/`current_units` shape plus flat aliases, and GitHub's documented repository object. Unknown shapes fail visibly; they are not guessed. A live probe must confirm the platform's exact payload.
3. **Shared quota semantics.** Whether the 30-call-per-adapter-hour budget is per event or per app instance is not confirmed. Relay enforces a local rolling-hour ledger and displays it.
4. **Persistence across a real host restart.** Tests simulate restart by constructing a new store/service over the same `DATA_DIR`. The deployment must verify the volume survives replacement and that `DATA_DIR` is preserved.
5. **Browser matrix.** The app is designed for Chromium desktop and 360 px mobile, keyboard focus, reduced motion and 200% zoom. The offline harness exercises Chromium at desktop and 390 px. A reported 390 px horizontal overflow was repaired by letting panel heads wrap and allowing long adapter paths, route text and event text to break; the build pass could not run Chromium, so re-run the harness before filing. This pass also fixed three state-display gaps: the paused notice is now shown, a blocked run keeps the drill button available, and a config fetch failure renders an explicit unavailable state instead of leaving "checking config…". A manual keyboard, 200% zoom and reduced-motion pass is still required.
6. **Live capture for replay.** No sanitized real capture exists. Replay is intentionally empty. If one is added later, it must carry capture date, parameters and provenance and remain labelled REPLAY in UI and exports.

## Build pass (2026-12-17)

This pass closed the end-to-end gaps left by the prototype:

- **No-repeat evidence is now verified, not just displayed.** `POST /api/runs/:id/resume` writes a checkpoint of every completed task (`id`, `endedAt`, `attempts`). Both live verification and drill verification compare current state to those checkpoints and add a `resume` check; if a completed task's end time or attempts changed, the run fails verification. A run that never paused does not get a false green check.
- **Home quota honesty.** `/api/config` now returns the local rolling-hour adapter usage, and the home ledger uses it instead of a hardcoded `0 / 30`. This still costs no adapter call; it only reads `DATA_DIR/event-ledger.json`. The static HTML falls back to `loading…` until config resolves.
- **Adapter contract corrected.** The GitHub normalizer now accepts the documented top-level `stars` and `issues` fields in addition to GitHub REST's `stargazers_count` and `open_issues_count`. The earlier code would have treated a valid platform response as missing the issue count and marked the artifact INCOMPLETE; a regression test covers the exact documented shape.
- **UI state gaps fixed.** The paused notice now appears; a blocked live run keeps the mechanism-drill button visible and usable; a failed `/api/config` fetch shows a config-unavailable message instead of staying on "checking config…"; and the artifact header labels evidence as LIVE, CACHED, MIXED or absent instead of a generic adapter badge. For narrow and zoomed layouts, the schedule time column is wide enough for its non-wrapping mono timestamp and chips/status labels wrap below 320 CSS px.
- **Cross-run snapshot guard.** The browser now accepts a snapshot from a different run id even when its revision counter is lower, so starting a drill from a blocked run cannot silently keep the old snapshot.
- **Regression tests added.** `test/engine.test.mjs` covers checkpoint pass/fail; `test/service.test.mjs` covers pause → process restart → resume → verified complete and proves tampering fails; `test/server.test.mjs` runs the full pause → reload → resume journey over HTTP and checks the two-call ledger and no-repeat check in the export.

Reproduce:

```sh
npm run check
npm test
```

Expected: both exit 0. This build role had no shell, so it could not execute them; the offline harness must run `npm run check` and `npm test`. The browser harness and live adapter probes are separate checks and are not claimed as run here.

## Official API documentation checked

Checked on 2026-12-14:

- Open-Meteo forecast docs: <https://open-meteo.com/en/docs>
  - `GET /v1/forecast` with `latitude`, `longitude`.
  - Current variables are returned under `current`; units under `current_units`; errors are JSON with `{ "error": true, "reason": "..." }`.
  - `current.time` is the valid time; precipitation is a backward-looking interval sum, so the artifact calls it a snapshot, not a forecast.
  - Licence page: <https://open-meteo.com/en/licence> — data under CC BY 4.0; attribution required ("Weather data by Open-Meteo.com"); the free tier is noncommercial. Relay displays the attribution and licence in evidence and exports.
- GitHub REST docs: <https://docs.github.com/en/rest/repos/repos#get-a-repository>
  - `GET /repos/{owner}/{repo}`; public repository object includes `name`, nullable `description`, `stargazers_count`, nullable `language`, `open_issues_count`, `html_url`.
  - 404 is a valid response for a missing/inaccessible repository. Relay fails visibly and does not substitute counts.
  - Relay only requests public metadata; no token is needed by this app and none is accepted.

The adapter contract used here is the platform contract from the assignment, not a direct call to those upstream hosts. The hosted app has no outbound network.

## Adapter contract

| Adapter | Same-origin path | Fields consumed |
| --- | --- | --- |
| Weather | `GET /__observer/api/weather?latitude=29.85&longitude=77.89` | `current.temperature_2m`, `current.precipitation`, `current.time`, `current_units` |
| GitHub | `GET /__observer/api/github?owner=nodejs&repo=node` | `name`, `description`, `stargazers_count`/`stars`, `language`, `open_issues_count`/`issues`, `html_url` |

Relay never fetches an arbitrary URL. The browser calls only the path returned by the server state machine. If the route returns 404, HTML, invalid JSON, or misses required fields, the task fails and the run blocks.

**No credentials are used or requested.** If a deployment's adapter needs auth, it must be solved at the platform/proxy layer, never with a token embedded in this app.

## Data and state

- `DATA_DIR/runs/run_<id>.json` — full run, tasks, evidence, events, plan, verification and `resumeMarkers` (completed-task checkpoints written on each resume; an older run without the field is treated as having none).
- `DATA_DIR/cache.json` — 10-minute normalized evidence cache keyed by fixed parameters.
- `DATA_DIR/event-ledger.json` — rolling-hour call timestamps per adapter.
- Writes use a temp file plus rename. Run mutations are serialized per run with an in-process lock.
- Run state contains no user input. The brief is fixed; there is no text box, account, or PII.
- On startup, any `awaiting` run becomes `reconcile`; no dispatch is retried automatically.

## HTTP surface

```
GET  /api/config
GET  /api/runs
POST /api/runs                     { mode: "live" | "drill" }
GET  /api/runs/:id
POST /api/runs/:id/tick
POST /api/runs/:id/observe         { dispatchId, httpStatus, body, contentType, latencyMs }
POST /api/runs/:id/pause
POST /api/runs/:id/resume
POST /api/runs/:id/retry
POST /api/runs/:id/skip
POST /api/runs/:id/reconcile       { decision: "retry" | "skip" | "abandon" }
POST /api/runs/:id/detach
GET  /api/runs/:id/export.md
GET  /api/runs/:id/export.json
```

`/__observer/api/*` is answered by the platform in a real deployment. If it reaches this server, Relay returns a JSON 404 (`ADAPTER_ROUTE_MISSING`) instead of serving the SPA or fake data.

## The judge path (about 90 seconds)

With provisioned adapters:

1. **Run live brief** → validate task completes locally; weather is fetched; a LIVE chip shows temperature, precipitation, time and Open-Meteo attribution.
2. **Pause at boundary** while GitHub is queued.
3. **Reload** → paused state, completed tasks and the two-call ledger restore.
4. **Resume** → GitHub runs once; plan and verification finish. Ledger remains two calls. Verification includes a resume checkpoint showing the completed local task kept the same end time and attempt count.
5. Open the artifact; export Markdown/JSON.

Without adapters:

1. **Run mechanism drill**.
2. Pause after two local tasks.
3. Reload → paused state restores.
4. Resume → completed local tasks are skipped; ledger stays at zero.
5. The artifact is explicitly a DRILL with hypothetical rule cases, not weather.

If a live run blocks on a missing adapter, the offline home explains the setup and the **Run mechanism drill** button remains available so the judge can continue without leaving the page.

The "break it" check: reload while paused, or reload immediately after a dispatch. The latter must show **Needs reconciliation**, never a silent retry.

## Tests

`node --test` covers:

- brief validation and tamper rejection; inclusive 0 mm / 35 °C boundaries; contiguous 120-minute schedule;
- Open-Meteo/GitHub normalization, nullable fields, documented `stars`/`issues` aliases, missing units, HTML/invalid/error bodies, fixed paths;
- verified plan vs INCOMPLETE plan with no invented values; export labels and forecast caveat;
- cache TTL and pruning; `DATA_DIR` refusal; restart recovery; home budget reads the persisted rolling ledger without dispatching an adapter;
- resume checkpoints: completed task ids, end times and attempts are recorded on resume; live and drill verification pass when unchanged and fail when a completed task is re-executed;
- full live flow, concurrent ticks, pause/restart/resume, cache reuse, quota block, 404 skip, attempt cap, drill, drill pause/resume;
- HTTP pause → reload → resume, with the ledger staying at two calls and the no-repeat check present in the export;
- HTTP integration with fake same-origin adapters, exports, CSP, invalid input, path traversal, process-restart reconciliation, run isolation;
- static client guard: no upstream API calls, no browser storage, no external scripts/styles, and an offline setup path naming both adapter routes and `npm test`.

The offline harness runs `node --test` and the Chromium desktop/mobile check. Run `npm test`, `npm run check`, and the browser pass before submission; the live adapter probe is a separate manual step and is never part of CI.

## Security and integrity

- No secrets, tokens, parent-harness paths, transcripts, or private controls.
- No arbitrary URL input, no accounts, no file uploads, no external fonts/CDNs.
- Strict CSP (`default-src 'self'`, `connect-src 'self'`, no `unsafe-inline`), `nosniff`, no-referrer.
- Server-rendered JSON only; dynamic DOM text uses `textContent`.
- Public data only; the fixed coordinates and public repository leak no private information.
- No claim of eligibility, benchmark, metric, or successful live integration. Build evidence is marked **not yet captured**.

## Design traceability

The runtime is original dependency-free HTML/CSS/JS. Design decisions came from the earlier planning pass over the supplied catalog; those pages were not re-inspected during this implementation session.

| Source (as inspected in planning) | Decision here |
| --- | --- |
| <https://aicss.dev> — "Thinking & Reasoning", "Tool & Action States", "Structured Outputs" | Group the run log by task/evidence stage, not chat bubbles. No assets or code copied. |
| <https://beautifului.dev> — "Task Rows", "Tool Chips", "Approval Card" | Compact status rows, adapter chips, explicit pause/resume and reconciliation controls. Footer lists MIT; no code was reused. |
| <https://tabler.io/icons> — 24×24 grid, 2 px stroke, outline style | Original inline SVG subset using that grid/stroke convention; no package or icon files copied. |
| <https://good-css.com> — OKLCH tokens, fluid type, intrinsic layout, tabular numerals | Warm-paper OKLCH palette, fluid serif display, responsive two-pane grid, tabular timestamps. Techniques only. |

Not used: shadcn/ui and 21st.dev React component code, because the runtime is vanilla and dependency-free. Those pages were not re-inspected here.

The visual concept is a field notebook crossed with an instrument panel: warm paper, near-black ink, one signal orange for live/primary action, status always paired with text and an icon. Validation for narrow/wide, focus, reduced motion, loading/empty/error/success and 200% zoom remains a live browser check.

## Submission status and unresolved evidence

- Event rules: build window 2026-12-01T05:00Z to 2026-12-31T15:15Z; asynchronous judging; ~795 registrants for 3 cash prizes. Eligibility, per-place prize split, payout rail and the referenced judging rubric were not published/confirmed. The operator accepted that uncertainty. This app is not proof of eligibility.
- The public README and 2–4 minute walkthrough are treated as team assumptions, not confirmed mandatory fields.
- Required before filing: confirm eligibility/rubric/registration; attach a sanitized Observer build trace (task list, agent roles, tool calls, test output, commit hashes); record a real live adapter probe; run the Docker/browser checks; obtain a coherent replay only if a sanitized capture exists; name/trademark check.
- No registration, publication, deployment or submission was performed by this prototype.

## Attribution

- Weather data by [Open-Meteo.com](https://open-meteo.com/), CC BY 4.0, noncommercial use. Current conditions only; not a forecast.
- Repository metadata via the [GitHub REST API](https://docs.github.com/en/rest/repos/repos#get-a-repository).
- Icons and interface code are original; no external assets or fonts are loaded.
