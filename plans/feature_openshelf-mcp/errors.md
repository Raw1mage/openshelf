# Errors: feature_openshelf-mcp

## Outcome Codomain

Every functional module declares the COMPLETE set of states it can leave behind.
Mandatory classes: `ok` / `failed` / `not-run` — these are the three a bare
status collapses. `empty` (ran, produced nothing) and `indeterminate` (ran,
cannot decide) must be ADDRESSED: give a value, or a row with
`n/a (<reason>)` stating the module cannot produce it.

| Module | Value | Class | Means | Emitted at |
| ------ | ----- | ----- | ----- | ---------- |
| `app/mcp/protocol.py` | `result` (`isError=false`) | ok | JSON-RPC request parsed and tool/method succeeded | `app/mcp/protocol.py:handle_mcp_post` |
| `app/mcp/protocol.py` | `error` / `isError=true` | failed | Malformed JSON-RPC (`-32700`/`-32600`), unknown method (`-32601`), invalid params (`-32602`), or tool exception (`isError=true`) | `app/mcp/protocol.py:handle_mcp_post` |
| `app/mcp/protocol.py` | `202 Accepted` | not-run | JSON-RPC notification (`notifications/initialized`) requires no execution response | `app/mcp/protocol.py:handle_mcp_post` |
| `app/mcp/protocol.py` | `n/a (protocol envelope)` | empty | Protocol dispatcher always returns a JSON-RPC envelope or 202 | `n/a (protocol envelope)` |
| `app/mcp/protocol.py` | `n/a (strict schema)` | indeterminate | Every JSON-RPC frame is deterministically classified | `n/a (strict schema)` |
| `app/mcp/handlers_search.py` | `remote_status="ok"` | ok | Remote search returned >=1 item | `app/mcp/handlers_search.py:tool_search_books` |
| `app/mcp/handlers_search.py` | `remote_status="empty"` | empty | Remote search completed cleanly with 0 items | `app/mcp/handlers_search.py:tool_search_books` |
| `app/mcp/handlers_search.py` | `remote_status="timeout"` | failed | Remote search exceeded timeout (`LibgenTimeoutError`) | `app/mcp/handlers_search.py:tool_search_books` |
| `app/mcp/handlers_search.py` | `remote_status="failed"` | failed | Remote search raised upstream/network error (`LibgenUpstreamError` / `RuntimeError`) | `app/mcp/handlers_search.py:tool_search_books` |
| `app/mcp/handlers_search.py` | `remote_status="not-run"` | not-run | `include_remote=False` or empty query skipped remote search | `app/mcp/handlers_search.py:tool_search_books` |
| `app/mcp/handlers_search.py` | `n/a (bounded timeout)` | indeterminate | Timeout and upstream exceptions are mapped explicitly to `timeout`/`failed` | `n/a (bounded timeout)` |
| `app/mcp/handlers_actions.py` | `status="ok"` | ok | Download enqueued, collection updated, or file exported | `app/mcp/handlers_actions.py:tool_export_book_file` |
| `app/mcp/handlers_actions.py` | `isError=true` | failed | Missing work/collection, invalid action, or path-traversal guard triggered | `app/mcp/handlers_actions.py:tool_export_book_file` |
| `app/mcp/handlers_actions.py` | `empty_list` | empty | `list_collections` or `get_download_status` ran and found 0 records | `app/mcp/handlers_actions.py:tool_get_download_status` |
| `app/mcp/handlers_actions.py` | `status="queued"` (`heartbeat=updated_at`) | not-run | Download enqueued without waiting or still in progress with `updated_at` timestamp | `app/mcp/handlers_actions.py:tool_download_book` |
| `app/mcp/handlers_actions.py` | `status="timeout"` | indeterminate | `wait_seconds > 0` elapsed before download job reached terminal state | `app/mcp/handlers_actions.py:tool_download_book` |
| `app/mcp/stdio_bridge.py` | `result` | ok | Stdio JSON-RPC request handled locally or proxied cleanly | `app/mcp/stdio_bridge.py:handle_request` |
| `app/mcp/stdio_bridge.py` | `isError=true` / JSON-RPC error | failed | Remote HTTP/network failure or unsafe local export path | `app/mcp/stdio_bridge.py:handle_request` |
| `app/mcp/stdio_bridge.py` | `empty_line_ignored` | empty | Blank stdin line skipped without emitting response | `app/mcp/stdio_bridge.py:run_stdio_loop` |
| `app/mcp/stdio_bridge.py` | `notification_no_reply` | not-run | Notification (`id` absent) processed without stdout reply | `app/mcp/stdio_bridge.py:run_stdio_loop` |
| `app/mcp/stdio_bridge.py` | `n/a (synchronous RPC)` | indeterminate | Each request yields one deterministic response | `n/a (synchronous RPC)` |

## Error Catalogue

| Code | Condition | Surface | Recovery |
| ---- | --------- | ------- | -------- |
| `-32700` | Invalid JSON body on `/mcp` or stdin | JSON-RPC error response | Send valid UTF-8 JSON-RPC 2.0 object |
| `-32600` | Missing `jsonrpc: "2.0"` or `method` | JSON-RPC error response | Include valid JSON-RPC 2.0 envelope fields |
| `-32601` | Unknown JSON-RPC method or unknown tool name | JSON-RPC error / `isError: true` | Call `tools/list` to inspect valid tool names |
| `-32602` | Missing required tool argument or invalid type/bounds | `isError: true` with field detail | Fix parameters per tool `inputSchema` |
| `PATH_TRAVERSAL_BLOCKED` | `work_id` or `local_path` escapes `storage.base_dir` | HTTP `400`/`403` or `isError: true` | Supply a valid catalog `work_id` without path separators |
| `REMOTE_SEARCH_TIMEOUT` | Live Libgen crawler timed out | `remote_status: "timeout"` in `search_books` | Retry with `include_remote=False` or increase mirror health |
