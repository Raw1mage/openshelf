# Proposal: refactor_idef0-modularization

## Why

- Four source files under `app/` have grown beyond maintainable single-responsibility boundaries: `app/static/js/app.js` (3336 LOC), `app/db/dao.py` (1310 LOC), `app/crawler/download_worker.py` (1097 LOC), and `app/static/js/reader.js` (899 LOC, above the 800 LOC leaf target).
- Without an IDEF0 SSOT code map (`idef0.json`) and enforced `module_contract` ceilings, subsequent feature/RCA work risks cross-layer coupling, context-window bloat when reading monoliths, and unverified boundary contracts.

## Original Requirement Wording (Baseline)

- "Execute a full IDEF0 Hierarchical Codebase Modularization (Mode B — brownfield) on `/home/pkcs12/projects/openshelf` per runbook `idef0-hierarchical-modularization` and `plan-builder` §12.3–§12.4."

## Requirement Revision History

- 2026-12-06: initial draft created via plan-init.ts and decomposed via IDEF0 Mode B.

## Effective Requirement Description

1. Opt `plans/refactor_idef0-modularization` into `.state.json.module_contract` (`source_roots: ["app"]`, `source_extensions: [".py", ".js"]`, `leaf_target_lines: 800`, `max_lines: 1000`, `facade_max_lines: 500`).
2. Establish `idef0.json` as the sole SSOT code map (`A0 -> A1..A6 -> leaves`) mapping every `.py` and `.js` file under `app/` 1:1 with zero `CODE_MAP_DRIFT` and zero `MODULE_SOURCE_UNMAPPED`.
3. Split all files exceeding leaf/target ceilings (`dao.py`, `download_worker.py`, `app.js`, `reader.js`) into thin facades (`<= 500 LOC`, target `<= 300 LOC`) and cohesive leaf modules (`<= 1000 LOC`, target `300–800 LOC`).
4. Preserve 100% of Python public imports, FastAPI route mounts (`/`, `/api`, `/libgen`, `/openshelf`, `/reader`), logger names, and browser script loading/global handlers, verified by static gates, runtime instantiation smoke, `node --check`, and the full `pytest` regression suite.

## Scope

### IN
- `plans/refactor_idef0-modularization/*` specification, IDEF0/GRAFCET/sequence/schema/test-vector artifacts, and generated README code map.
- Modular decomposition of `app/db/dao.py`, `app/crawler/download_worker.py`, `app/static/js/app.js`, `app/static/js/reader.js`, and corresponding script tags in `app/static/index.html` and `app/static/reader.html`.
- Updating JS VM test harnesses (`tests/test_settings_mirror_renderer.py`, `tests/test_bookstall_race.py`) to load all SPA scripts referenced by `app/static/index.html`.

### OUT
- Crawler/search business logic bug fixes or feature changes (deferred to post-modularization RCA).
- Docker, Caddy/gateway config, live CT105 deployment restarts, git commit/push, or `.specbase/*.sqlite` edits.
- Creating `CODE_MAP.md` (strictly forbidden; `idef0.json` is SSOT).

## Non-Goals

- Changing SQLite schema, REST API paths/payloads, or visual CSS/HTML layout.
- Splitting existing cohesive modules already within target ceilings (e.g. `app/crawler/libgen_live.py` at 586 LOC).

## Constraints

- Zero behavior regression (`pytest` >= 509 passed, 0 failed; `node --check` green across all JS files).
- Preserve all existing uncommitted working-tree edits in `app/static/index.html`, `app/static/reader.html`, `app/static/js/app.js`, and test/issue files.

## What Changes

- `app/db/dao.py` (1310 LOC) → thin `CatalogDAO` facade + `dao_works.py`, `dao_collections.py`, `dao_categories.py`, `dao_settings.py`.
- `app/crawler/download_worker.py` (1097 LOC) → thin `DownloadWorker` facade + `download_staging.py`, `download_queue.py`, `download_executor.py`.
- `app/static/js/app.js` (3336 LOC) → thin SPA facade + `app/static/js/app/{search,queue,settings_mirrors,collections,bookstall}.js`.
- `app/static/js/reader.js` (899 LOC) → thin reader facade + `app/static/js/reader/{engines,controls}.js`.
- `app/static/index.html` & `app/static/reader.html` → load facade and leaf `<script>` tags in deterministic dependency order.

## Capabilities

### New Capabilities
- `idef0-module-contract`: 1:1 IDEF0 functional code map covering all 54 Python/JS modules under `app/` with machine-checked LOC ceilings and symbol anchors.

### Modified Capabilities
- `catalog-dao`: Modular mixin composition preserving `CatalogDAO` and mirror constants API.
- `download-worker`: Modular mixin composition preserving `DownloadWorker`, `DownloadJob`, `_FILE_IO_LIMITER`, `_run_file_io`, and `app.crawler.download_worker` logger identity.
- `frontend-spa-and-reader`: Modular classic-script decomposition preserving global handlers and `/`, `/libgen`, `/openshelf` static asset serving.

## Impact

- Affected code: `app/db/dao*.py`, `app/crawler/download_*.py`, `app/static/js/app*.js`, `app/static/js/reader*.js`, `app/static/index.html`, `app/static/reader.html`, `tests/test_settings_mirror_renderer.py`, `tests/test_bookstall_race.py`.
- External contracts: 100% preserved across all FastAPI routes, Python callers, and browser entrypoints.
