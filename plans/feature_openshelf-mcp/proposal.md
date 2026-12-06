# Proposal: feature_openshelf-mcp

## Why

OpenShelf currently exposes its local catalog, FTS5 full-text search, live Libgen crawler, download queue, and personal collections only through a FastAPI REST/SPA interface. AI agents and MCP-compatible clients cannot natively search books, inspect parsed chapters, trigger deduplicated downloads, manage collections, or export files via the Model Context Protocol (MCP).

## What Changes

- Add a standards-compliant Streamable HTTP MCP endpoint (`POST/GET/DELETE /mcp` and `/openshelf/mcp`) to the FastAPI application while preserving all existing web and REST API routes.
- Add a lightweight stdio JSON-RPC 2.0 MCP bridge (`app/mcp/stdio_bridge.py`) and repository-root `mcp.json` manifest so local MCP clients (e.g., `install_mcp_app`) can connect over stdio and proxy to `OPENSHELF_API_URL` (default `https://cms.thesmart.cc/openshelf`).
- Implement 10 modular MCP tools under `app/mcp/` covering unified search with mechanical edition deduplication, book detail & TOC inspection, library browsing, chunked content reading, in-book search, download enqueueing & status polling, safe file export (`GET /api/works/{work_id}/file`), and collection management.

## Capabilities

- **Dual-Mode MCP Transport**: Streamable HTTP JSON-RPC 2.0 (`/mcp`, `/openshelf/mcp`) + offline-capable stdio bridge (`python -m app.mcp.stdio_bridge`).
- **10-Tool OpenShelf MCP Toolset**: `search_books`, `get_book_detail`, `list_library`, `read_book_content`, `search_in_book`, `download_book`, `get_download_status`, `export_book_file`, `list_collections`, `manage_collection`.
- **Mechanical Edition Deduplication**: Python mirror of `app/static/js/app/search_dedupe.js` clustering editions and recommending the best candidate.
- **Safe File Export**: `GET /api/works/{work_id}/file` (and `/openshelf/api/works/{work_id}/file`) with strict storage-root containment and scratch export directory under `$XDG_CACHE_HOME/scratch/openshelf-exports/`.

## Impact

- New package `app/mcp/` (`__init__.py`, `protocol.py`, `tools_schema.py`, `dedupe.py`, `handlers_search.py`, `handlers_actions.py`, `stdio_bridge.py`).
- Minor additions to `app/main.py` (mount MCP routers) and `app/api/routes.py` (`GET /api/works/{work_id}/file`).
- New `mcp.json` at repository root and comprehensive tests under `tests/test_mcp_*.py`.
- Zero breaking changes to existing 514 tests, web UI, or REST API routes.
