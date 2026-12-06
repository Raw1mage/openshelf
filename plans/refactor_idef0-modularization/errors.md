# Errors: refactor_idef0-modularization

## Outcome Codomain

Every functional module declares the COMPLETE set of states it can leave behind.
Mandatory classes: `ok` / `failed` / `not-run`. `empty` and `indeterminate` are explicitly declared.

| Module | Value | Class | Means | Emitted at |
| ------ | ----- | ----- | ----- | ---------- |
| `CatalogDAO._ensure_bootstrapped` | `True` | ok | Schema migrations and category seeding executed | `app/db/dao.py:_ensure_bootstrapped` |
| `CatalogDAO._ensure_bootstrapped` | `False` | not-run | Process bootstrap cache already recorded existing DB path | `app/db/dao.py:_ensure_bootstrapped` |
| `CatalogDAO._ensure_bootstrapped` | raises `sqlite3.Error` | failed | Migration or seeding SQL execution failed | `app/db/dao_settings.py:apply_column_migrations` |
| `CatalogDAO._ensure_bootstrapped` | `n/a (boolean bootstrap guard)` | empty | Guard either runs migrations or skips | `n/a (boolean bootstrap guard)` |
| `CatalogDAO._ensure_bootstrapped` | `n/a (deterministic sqlite DDL)` | indeterminate | SQLite execution succeeds or raises | `n/a (deterministic sqlite DDL)` |
| `DownloadWorker.start` | `Task` created / running | ok | Background `_process_queue` task started | `app/crawler/download_queue.py:start` |
| `DownloadWorker.start` | returns existing task | not-run | Worker loop already active | `app/crawler/download_queue.py:start` |
| `DownloadWorker.start` | `RuntimeError` | failed | Called without an active asyncio event loop | `app/crawler/download_queue.py:start` |
| `DownloadWorker.start` | `n/a (queue starts empty)` | empty | Worker waits on empty queue until enqueue | `n/a (queue starts empty)` |
| `DownloadWorker.start` | `n/a (deterministic task handle)` | indeterminate | Task state is synchronously observable | `n/a (deterministic task handle)` |
| `plan-validate --placeholders block` | exit `0` | ok | Module contract ran with 0 blockers and 0 `CODE_MAP_DRIFT` | `scripts/plan-validate.ts` |
| `plan-validate --placeholders block` | exit `1` | failed | Gate reported blocker (`MONOLITH_CEILING_EXCEEDED`, `MODULE_SOURCE_UNMAPPED`, `CODE_MAP_DRIFT`, etc.) | `scripts/plan-validate.ts` |
| `plan-validate --placeholders block` | `module contract layer DID NOT RUN` | not-run | `.state.json.module_contract` missing | `scripts/plan-validate.ts` |
| `plan-validate --placeholders block` | `n/a (40+ source files required)` | empty | Repo always has source files under `app/` | `n/a (40+ source files required)` |
| `plan-validate --placeholders block` | exit `3` | indeterminate | External registry/tool probe unavailable | `scripts/plan-validate.ts` |

## Error Catalogue

| Code | Condition | Surface | Recovery |
| ---- | --------- | ------- | -------- |
| `MONOLITH_CEILING_EXCEEDED` | Leaf file exceeds 1000 LOC | `plan-validate` / `plan_check` blocker | Decompose activity in `idef0.json` and extract sub-leaf |
| `FACADE_CEILING_EXCEEDED` | Parent facade exceeds 500 LOC | `plan-validate` / `plan_check` blocker | Move implementation logic into child leaf modules |
| `MODULE_SOURCE_UNMAPPED` | File under `app/` missing from `idef0.json` | `plan-validate` / `plan_check` blocker | Assign 1:1 leaf or facade entry in `idef0.json` |
| `MODULE_SYMBOL_ANCHOR_DRIFT` | Declared `key_symbols` line does not contain symbol | `plan-validate` / `plan_check` blocker | Re-sync `key_symbols` line numbers after edits |
| `CODE_MAP_DRIFT` | Generated README `## Code map` out of sync with `idef0.json` | `plan-validate` / `plan_check` blocker | Run `plan-sync.ts` (never hand-edit README) |
