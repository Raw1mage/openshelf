# Spec: refactor_idef0-modularization

## Purpose

Provide an enforceable IDEF0 hierarchical functional decomposition and brownfield modularization of `/home/pkcs12/projects/openshelf` (`app/`) such that `idef0.json` serves as the sole SSOT code map, every parent facade stays `<= 500 LOC` (target `<= 300 LOC`), every leaf module stays `<= 1000 LOC` (target `300–800 LOC`), every `.py`/`.js` file under `app/` maps 1:1 to a single activity, and zero behavioral regressions occur across Python APIs, FastAPI route mounts, and browser JS execution.

## Requirements

### Requirement: IDEF0 Code Map Bijection and Ceilings

The system SHALL maintain `idef0.json` as the single source of truth mapping 100% of `.py` and `.js` source files under `app/` 1:1 to IDEF0 activities (`A0 -> A1..A6 -> leaves`) with zero unmapped files, zero shared god-files, parent facades `<= 500 LOC`, and leaf modules `<= 1000 LOC` (target `<= 800 LOC`).

#### Scenario: Module contract gate validation passes

- **WHEN** `plan-validate.ts plans/refactor_idef0-modularization --placeholders block` and `gate.ts plan_check` execute
- **THEN** the module contract layer runs with 0 module blockers, 0 `MODULE_SOURCE_UNMAPPED`, 0 `MODULE_SYMBOL_ANCHOR_DRIFT`, and 0 `CODE_MAP_DRIFT`

### Requirement: Backend Facade Composition Parity

The system SHALL decompose `app/db/dao.py` into `CatalogDAO` facade plus `dao_works.py`, `dao_collections.py`, `dao_categories.py`, and `dao_settings.py`, and `app/crawler/download_worker.py` into `DownloadWorker` facade plus `download_staging.py`, `download_queue.py`, and `download_executor.py`, preserving all public imports, method signatures, monkeypatchability on instance methods, and logger names (`app.crawler.download_worker`).

#### Scenario: Runtime instantiation and full pytest suite pass

- **WHEN** `app.main:app`, `CatalogDAO`, and `DownloadWorker` are instantiated and `.venv/bin/python -m pytest -q` executes
- **THEN** FastAPI routes mount cleanly under `/`, `/libgen`, and `/openshelf`, lifecycle methods execute without import/attribute errors, and all baseline regression tests pass (`>= 509 passed, 0 failed`)

### Requirement: Frontend SPA and Reader Script Modularization

The system SHALL decompose `app/static/js/app.js` into a thin SPA facade plus `app/static/js/app/{search,queue,settings_mirrors,collections,bookstall}.js`, and `app/static/js/reader.js` into a thin reader facade plus `app/static/js/reader/{engines,controls}.js`, wired in `app/static/index.html` and `app/static/reader.html` with classic `<script>` tags preserving global handlers and `BASE_PATH` resolution.

#### Scenario: Browser entry pages and Node JS checks pass

- **WHEN** `node --check` validates every JS file and FastAPI `TestClient` fetches `/` and `/reader` under `/`, `/libgen`, and `/openshelf`
- **THEN** every referenced `<script>` returns HTTP 200 with exact static bytes and JS syntax/VM renderer and race tests pass

## Acceptance Checks

- [ ] `plan-validate.ts plans/refactor_idef0-modularization --placeholders block` passes with 0 module blockers and 0 `CODE_MAP_DRIFT`.
- [ ] `gate.ts plan_check --repo /home/pkcs12/projects/openshelf --arg slug=refactor/idef0-modularization` reports `ready: true`.
- [ ] Every file under `app/` satisfies facade `<= 500 LOC` and leaf `<= 800 LOC`.
- [ ] `node --check` passes on all `.js` files under `app/static/js/`.
- [ ] Runtime instantiation smoke and `.venv/bin/python -m pytest -q` pass with 0 failures (`>= 509 passed`).
- [ ] Before/after delta metrics ledger uploaded to `gdrive:products/cmsai/metrics/`.
