# Tasks: refactor_idef0-modularization

## 1. Specification & Contract (Owner: ◆refactor_idef0-modularization Architect)

- [x] 1.1 Run deterministic CLI symbol inventory (`symbol:Lstart-Lend`) for all `app/` files >400 LOC and record baseline pytest results — artifact: design.md
- [x] 1.2 Author `idef0.json` SSOT hierarchical decomposition (`A0 -> A1..A6 -> leaves`) and opt in `.state.json.module_contract` — artifact: idef0.json
- [x] 1.3 Author `grafcet.json`, `sequence.json`, `data-schema.json`, `test-vectors.json`, `errors.md`, `observability.md`, `proposal.md`, `spec.md` — artifact: spec.md

## 2. Implementation (Owner: ◆refactor_idef0-modularization Worker)

- [x] 2.1 Split `app/db/dao.py` (1310 LOC) into thin `CatalogDAO` facade (`<= 300 LOC`) and `dao_works.py`, `dao_collections.py`, `dao_categories.py`, `dao_settings.py` — artifact: app/db/dao.py
- [x] 2.2 Split `app/crawler/download_worker.py` (1097 LOC) into thin `DownloadWorker` facade (`<= 300 LOC`) and `download_staging.py`, `download_queue.py`, `download_executor.py` — artifact: app/crawler/download_worker.py
- [x] 2.3 Split `app/static/js/app.js` (3336 LOC) into thin SPA facade (`<= 300 LOC`) and `app/static/js/app/{search,queue,settings_mirrors,collections,bookstall}.js`, updating `app/static/index.html` and VM JS test harnesses — artifact: app/static/js/app.js
- [x] 2.4 Split `app/static/js/reader.js` (899 LOC) into thin reader facade (`<= 300 LOC`) and `app/static/js/reader/{engines,controls}.js`, updating `app/static/reader.html` — artifact: app/static/js/reader.js

## 3. Verification & Acceptance (Owner: ◆refactor_idef0-modularization QA)

- [x] 3.1 Refresh verified `key_symbols` anchors in `idef0.json`, validate diagrams via `specbase_diagram_validate`/`specbase_diagram_generate`, and pass `plan-sync.ts`, `plan-validate.ts --placeholders block`, and `gate.ts plan_check` with 0 blockers and 0 `CODE_MAP_DRIFT` — artifact: idef0.json
- [x] 3.2 Run runtime instantiation smoke (`app.main:app`, `CatalogDAO`, `DownloadWorker`), `node --check` on all JS files, and full `.venv/bin/python -m pytest -q` (`>= 509 passed, 0 failed`) — artifact: none (runtime command output reported in BRNS-DONE)
- [x] 3.3 Record measured before/after delta ledger JSON and upload to `gdrive:products/cmsai/metrics/` via `rclone` — artifact: none (remote ledger on gdrive:products/cmsai/metrics/)
