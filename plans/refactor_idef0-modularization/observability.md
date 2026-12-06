# Observability: refactor_idef0-modularization

## Events

- `app.crawler.download_worker` logger events: emitted identically across `download_staging.py`, `download_queue.py`, and `download_executor.py` using `logging.getLogger("app.crawler.download_worker")`.
- `app.db.dao` / `app.db.dao_settings` logger events: emit migration, seeding, and mirror fallback warnings during `CatalogDAO` bootstrap and mirror reads.
- `plan-sync.ts` / `plan-validate.ts` / `gate.ts plan_check`: emit `moduleContract` report including mapped file count, facade/leaf LOC checks, `CODE_MAP_DRIFT`, and `MODULE_SYMBOL_ANCHOR_DRIFT`.

## Metrics

- `files_total`: count of `.py` and `.js` files under `app/` (40 before -> 54 after).
- `total_loc`: sum of LOC across tracked files under `app/` (13,226 before).
- `max_file_loc`: maximum LOC of any single file under `app/` (3,336 before -> `<= 800` after).
- `monoliths_gt_800_loc`: count of files `> 800 LOC` (4 before -> 0 after).
- `module_contract_blockers`: gate blocker count (0 required).
- `pytest_passed` / `pytest_failed`: full regression suite pass/fail counts (baseline: 509 passed, 27 skipped, 0 failed).
- Delta ledger JSON uploaded to `gdrive:products/cmsai/metrics/`.
