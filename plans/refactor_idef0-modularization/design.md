# Design: refactor_idef0-modularization

## Context

`/home/pkcs12/projects/openshelf` currently contains 40 `.py` and `.js` source files under `app/` totaling 13,226 LOC. While `app/api/`, `app/classification/`, `app/pipeline/`, and `app/storage/` are already cleanly split (`<= 362 LOC` per file), four files have accumulated multiple responsibilities:
- `app/static/js/app.js`: 3336 LOC (search, queue, settings/mirrors, collections, bookstall, modal wiring)
- `app/db/dao.py`: 1310 LOC (migrations/seeding/settings, works/manifestations, collections, categories/classification)
- `app/crawler/download_worker.py`: 1097 LOC (local `.part` staging/orphan sweep, JSON queue persistence/lifecycle, HTTP Range streaming executor)
- `app/static/js/reader.js`: 899 LOC (PDF/EPUB rendering engines & progress sync vs UI controls & pan/drag)

## Goals / Non-Goals

**Goals**
- Establish `idef0.json` as the SSOT code map (`A0 -> A1..A6 -> leaves`) with 1:1 module mapping for all 54 Python and JS files under `app/`.
- Reduce every facade to `<= 300 LOC` (hard `500`) and every leaf to `<= 800 LOC` (hard `1000`).
- Preserve 100% of external Python imports, FastAPI route mounts, `app.crawler.download_worker` logger name, and browser JS global function bindings.

**Non-Goals**
- Altering crawler parsing, search ranking, mirror validation, or UI behavior.
- Splitting `app/crawler/libgen_live.py` (586 LOC), which already sits comfortably inside the 300–800 LOC leaf target.

## Decisions

- **DD-1: Mixin Facade Composition for `CatalogDAO` and `DownloadWorker`**
  - `CatalogDAO` inherits `(CatalogWorksMixin, CatalogCollectionsMixin, CatalogCategoriesMixin, CatalogSettingsMixin)` in `app/db/dao.py`, and re-exports `DEFAULT_LIBGEN_MIRRORS`, `KNOWN_DEAD_MIRROR_HOSTS`, and `is_known_dead_mirror`.
  - `DownloadWorker` inherits `(DownloadStagingMixin, DownloadQueueMixin, DownloadExecutorMixin)` in `app/crawler/download_worker.py`, preserving `DownloadJob`, `_FILE_IO_LIMITER`, `_run_file_io`, and instance-level method resolution so existing `monkeypatch.setattr(worker, ...)` tests keep working unchanged.
  - Alternative rejected: standalone service objects delegated via `self._queue` / `self._staging`, which would break tests that directly call or monkeypatch `worker._save_jobs_to_disk`, `worker._execute_download_with_resume`, or `dao.apply_column_migrations`.

- **DD-2: Preserved Logger Name for Download Worker Leaves**
  - Leaf modules `download_staging.py`, `download_queue.py`, and `download_executor.py` bind `log = logging.getLogger("app.crawler.download_worker")` rather than `__name__`, preserving the log emission contract tested by `test_download_worker_start_lifecycle.py` and `test_download_worker_enqueue_autostart.py`.

- **DD-3: Classic Global Script Loading for Frontend JS Leaves**
  - `app/static/index.html` loads `modal-dialog.js`, `app.js` (facade: `BASE_PATH`, shared state, modal/escape helpers, `DOMContentLoaded` bootstrap), and then `app/{search,queue,settings_mirrors,collections,bookstall}.js` in order.
  - `app/static/reader.html` loads `modal-dialog.js`, `reader.js` (facade: `BASE_PATH`, shared reader state, `workId` guard, worker config, `DOMContentLoaded`), and then `reader/{engines,controls}.js`.
  - Alternative rejected: ES `<script type="module">`, which isolates top-level functions from HTML inline `onclick="..."` attributes (`openReader(...)`, `handleMoveMirror(...)`, `changeShelfPage(...)`) unless explicitly re-bound to `window`.
  - `tests/test_settings_mirror_renderer.py` and `tests/test_bookstall_race.py` are updated to resolve and execute the SPA `<script>` list from `app/static/index.html` inside `vm.runInContext`, matching real browser execution.

## Risks / Trade-offs

- **Cross-file JS global dependencies** — mitigation: `app.js` and `reader.js` facades load before their leaf scripts so `BASE_PATH` and shared state variables exist prior to leaf evaluation, while `DOMContentLoaded` callbacks invoke leaf initializers after all scripts load; verified via `node --check` and VM harness tests.
- **Uncommitted baseline working-tree edits** — mitigation: preserve existing diffs in `app/static/index.html`, `app/static/reader.html`, and `app/static/js/app.js` (including `/openshelf` base path and mirror renderer fixes) during extraction.

## Critical Files

IDEF0 Activity-to-Module Map (derived from `idef0.json`):
- **A1** (`app/main.py`, `app/api/*.py`, `app/logging_config.py`) — HTTP API Gateway & App Lifecycle.
- **A2** (`app/db/dao.py` facade + `dao_{works,collections,categories,settings}.py`, `engine.py`, `categories.py`, `search.py`, `remote_catalog.py`, `app/models/catalog.py`) — Catalog Persistence, Search & Domain Models.
- **A3** (`app/classification/*.py`) — Smart Book Classification.
- **A4** (`app/crawler/download_worker.py` facade + `download_{staging,queue,executor}.py`, `libgen_live.py`, `mirror_resolver.py`, `validator.py`, providers & refresher) — Remote Source Crawling & Download Execution.
- **A5** (`app/storage/*.py`, `app/pipeline/*.py`) — Storage & Document Ingestion Pipeline.
- **A6** (`app/static/js/app.js` facade + `app/*.js`, `app/static/js/reader.js` facade + `reader/*.js`, `modal-dialog.js`) — Frontend Web UI & Embedded Reader.

Key refactored files:
- `plans/refactor_idef0-modularization/idef0.json` — SSOT IDEF0 code map for all 54 modules under `app/`.
- `app/db/dao.py` — `CatalogDAO` facade composing `dao_works.py`, `dao_collections.py`, `dao_categories.py`, `dao_settings.py`.
- `app/crawler/download_worker.py` — `DownloadWorker` facade composing `download_staging.py`, `download_queue.py`, `download_executor.py`.
- `app/static/js/app.js` — SPA facade paired with `app/static/js/app/*.js` and `app/static/index.html`.
- `app/static/js/reader.js` — Reader facade paired with `app/static/js/reader/*.js` and `app/static/reader.html`.
