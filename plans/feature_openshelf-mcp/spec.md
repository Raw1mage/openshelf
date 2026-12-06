# Specification: feature_openshelf-mcp

## Purpose

Define the wire protocol, tool schemas, deduplication semantics, security boundaries, and acceptance checks for OpenShelf dual-mode MCP support (Streamable HTTP + stdio bridge).

## Requirements

### Requirement: Dual-Mode MCP Transport
The system MUST expose an MCP JSON-RPC 2.0 Streamable HTTP endpoint at `/mcp` and `/openshelf/mcp` and a standalone stdio bridge runnable via `.venv/bin/python -m app.mcp.stdio_bridge`.

#### Scenario: Streamable HTTP Initialize and Tools List
- **WHEN** a client sends JSON-RPC `initialize` followed by `tools/list` to `POST /mcp` or `POST /openshelf/mcp`
- **THEN** the server negotiates `protocolVersion` (`2025-03-26` / `2024-11-05`), returns server capabilities `{tools: {listChanged: false}}`, and lists all 10 OpenShelf tools with valid JSON Schemas.

#### Scenario: Offline Stdio Bridge Handshake
- **WHEN** a client spawns `.venv/bin/python -m app.mcp.stdio_bridge` and sends `initialize` and `tools/list` while `OPENSHELF_API_URL` is unreachable
- **THEN** the stdio bridge responds with valid JSON-RPC 2.0 envelopes and all 10 tool definitions without failing or contacting the remote server.

### Requirement: Extended 10-Tool OpenShelf MCP Toolset
The system MUST provide 10 MCP tools covering search, reading, downloading, file export, and collection management, returning both `content` text blocks and `structuredContent` on success and `isError: true` on tool-level failures.

#### Scenario: Unified Search with Mechanical Deduplication and Explicit Remote Status
- **WHEN** `search_books(query, include_remote=True, dedupe=True, page=1, page_size=20)` is called
- **THEN** local FTS5 results and optional live remote results are clustered by `dedupe.py` with recommendation reasons, and `remote_status` explicitly distinguishes `ok`, `empty`, `timeout`, `failed`, and `not-run`.

#### Scenario: Unknown Tool Negative Control
- **WHEN** `tools/call` invokes a non-existent tool name
- **THEN** the server returns a valid error envelope (`isError: true` or JSON-RPC `-32601` / `-32602` per protocol) rather than silent success.

### Requirement: Safe File Export and Path-Traversal Prevention
The system MUST expose `GET /api/works/{work_id}/file` (and `/openshelf/api/works/{work_id}/file`) with strict storage-root containment and support local file download in the stdio bridge `export_book_file` tool without ever using `/tmp`.

#### Scenario: Valid Export vs Path-Traversal Rejection
- **WHEN** `GET /api/works/{work_id}/file` is requested for a valid local work
- **THEN** the server streams the file with `Content-Disposition` and `sha256`/size metadata; when `work_id` or resolved `local_path` attempts path traversal (`..`, `/`, `\`) or escapes `storage.base_dir`, the server rejects it with HTTP `400`/`403`/`404`.

## Acceptance Checks

- All 10 tools appear in `tools/list` via both `/mcp`, `/openshelf/mcp`, and stdio subprocess.
- `search_books` distinguishes `remote_status` across `ok`, `empty`, `timeout`, `failed`, and `not-run`.
- `export_book_file` writes to `${XDG_CACHE_HOME:-$HOME/.cache}/scratch/openshelf-exports/` by default and never touches `/tmp`.
- Full pytest suite (existing 514 tests + new MCP tests) passes with 0 failures.
