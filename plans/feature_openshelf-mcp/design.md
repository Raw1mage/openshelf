# Design: feature_openshelf-mcp

## Context

OpenShelf runs FastAPI (`0.141.1`) + Starlette + httpx (`0.28.1`) in `.venv`, and the official `mcp` Python SDK is not installed in `.venv` or `requirements.txt`. Implementing a clean, zero-extra-dependency JSON-RPC 2.0 Streamable HTTP + stdio bridge directly over FastAPI/Starlette and `httpx` keeps `requirements.txt` and `Dockerfile` untouched while guaranteeing full control over `structuredContent`, `isError`, `protocolVersion` negotiation, and offline `tools/list`.

## Goals / Non-Goals

- **Goals**:
  - Standards-compliant MCP JSON-RPC 2.0 Streamable HTTP at `/mcp` and `/openshelf/mcp`.
  - Offline-capable stdio bridge (`app/mcp/stdio_bridge.py`) + `mcp.json` manifest at repo root.
  - 10 modular tools across `handlers_search.py` and `handlers_actions.py`, plus Python mirror `dedupe.py`.
  - Strict IDEF0 Mode A 1:1 module boundaries (`<= 450 LOC` per leaf, `<= 500 LOC` facade).
- **Non-Goals**:
  - Modifying `requirements.txt`, `Dockerfile`, `.specbase/*`, or deploying CT105.
  - Implementing stateful SSE server-push notifications (`listChanged` is `false`).

## Decisions

1. **Zero-dependency MCP Protocol Layer (`app/mcp/protocol.py`)**: Use FastAPI `APIRouter` + `httpx` instead of adding `mcp` SDK to `requirements.txt`, avoiding dependency churn and container rebuild requirements while supporting `2025-03-26` and `2024-11-05` Streamable HTTP JSON-RPC 2.0.
2. **Offline-first `tools/list` in Stdio Bridge (`app/mcp/stdio_bridge.py`)**: Serve `initialize`, `notifications/initialized`, `ping`, and `tools/list` directly from `app/mcp/tools_schema.py` so local MCP hosts can inspect tools even when `OPENSHELF_API_URL` is offline. Proxy `tools/call` to `{OPENSHELF_API_URL}/mcp` with clean REST fallback.
3. **File Export Containment (`app/api/routes.py` + `app/mcp/handlers_actions.py`)**: Validate `work_id` against `..`, `/`, `\` before DB lookup, verify `storage.resolve_path(rel_path)` stays strictly inside `storage.base_dir`, and default local stdio export directory to `${XDG_CACHE_HOME:-$HOME/.cache}/scratch/openshelf-exports/`.

## Risks / Trade-offs

- **Remote `/mcp` not yet deployed on CT105**: Until CT105 is rebuilt, `stdio_bridge.py` targeting `https://cms.thesmart.cc/openshelf` falls back to REST endpoints (`/api/search`, `/api/crawler/...`, `/api/collections/...`, `/api/works/...`) when `/mcp` returns 404/405.
- **Sync DAO/Search calls in async MCP handlers**: Wrap blocking SQLite/filesystem operations in `run_in_threadpool` so the FastAPI event loop is never blocked.

## Critical Files

IDEF0 Activity `A1` (`app/mcp/__init__.py` facade) decomposes into 6 leaf modules (`A11`–`A16`):

- `A1` [app/mcp/__init__.py](app/mcp/__init__.py) — MCP package facade
- `A11` [app/mcp/protocol.py](app/mcp/protocol.py) — Streamable HTTP JSON-RPC 2.0 router & dispatcher
- `A12` [app/mcp/tools_schema.py](app/mcp/tools_schema.py) — 10-tool JSON Schema definitions & registry
- `A13` [app/mcp/dedupe.py](app/mcp/dedupe.py) — Python mirror of `search_dedupe.js`
- `A14` [app/mcp/handlers_search.py](app/mcp/handlers_search.py) — 5 search & reading tool handlers
- `A15` [app/mcp/handlers_actions.py](app/mcp/handlers_actions.py) — 5 download, export & collection tool handlers
- `A16` [app/mcp/stdio_bridge.py](app/mcp/stdio_bridge.py) — Stdio JSON-RPC 2.0 bridge & local file export
- [app/api/routes.py](app/api/routes.py) — `GET /api/works/{work_id}/file` safe download endpoint
- [app/main.py](app/main.py) — Mount `/mcp` and `/openshelf/mcp`
- [mcp.json](mcp.json) — MCP client manifest
