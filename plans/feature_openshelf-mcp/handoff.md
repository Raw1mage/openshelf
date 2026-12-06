# Handoff: feature_openshelf-mcp

## Execution Contract

- Deliver dual-mode OpenShelf MCP support: Streamable HTTP (`/mcp`, `/openshelf/mcp`) + stdio bridge (`app/mcp/stdio_bridge.py`) + root `mcp.json` + 10 tools + `GET /api/works/{work_id}/file`.
- Keep every module under `app/mcp/` `<= 450 LOC` and every file under `app/` `<= 800 LOC`.
- Register all new files in both `plans/feature_openshelf-mcp/idef0.json` and `plans/refactor_idef0-modularization/idef0.json` with 0 validation blockers.

## Required Reads

- `app/main.py`
- `app/api/routes.py`
- `app/api/crawler_routes.py`
- `app/api/collection_routes.py`
- `app/storage/manager.py`
- `app/static/js/app/search_dedupe.js`

## Stop Gates In Force

- Do NOT commit, push, deploy/restart CT105, or run `install_mcp_app`.
- Do NOT use `/tmp` anywhere (use `${XDG_CACHE_HOME:-$HOME/.cache}/scratch/`).
- Deliver `[BRNS-DONE task=openshelf-mcp status=ready-for-verify]` only after both `pytest -q` and `plan-validate.ts --placeholders block` pass.

## Execution-Ready Checklist

- [x] Baseline repo and `.venv` inspected (`fastapi 0.141.1`, `starlette 1.6.0`, `httpx 0.28.1`).
- [x] `plans/feature_openshelf-mcp/` scaffolded and spec/IDEF0 artifacts authored.
