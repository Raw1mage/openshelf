# Observability: feature_openshelf-mcp

## Events

- `mcp.http.request` (`method`, `tool_name`, `status`): logged in `app/mcp/protocol.py` when Streamable HTTP `/mcp` or `/openshelf/mcp` handles a JSON-RPC request.
- `mcp.stdio.proxy` (`method`, `target_url`, `fallback_used`): logged to stderr in `app/mcp/stdio_bridge.py` when proxying `tools/call` to remote OpenShelf.
- `mcp.export.file` (`work_id`, `size_bytes`, `sha256`): logged when `GET /api/works/{work_id}/file` or `export_book_file` streams/writes a book file.

## Metrics

- `mcp_tool_calls_total{tool,outcome}`: count of tool invocations partitioned by outcome (`ok`, `failed`, `empty`, `not-run`, `indeterminate`).
- `mcp_search_remote_status{status}`: distribution of `remote_status` (`ok`, `empty`, `timeout`, `failed`, `not-run`) in `search_books`.
