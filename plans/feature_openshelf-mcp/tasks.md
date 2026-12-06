# Tasks: feature_openshelf-mcp

## Tasks

- [x] Scaffold `plans/feature_openshelf-mcp/` and author spec, design, errors codomain, IDEF0, GRAFCET, sequence, schema, and test vectors. artifact: plans/feature_openshelf-mcp/idef0.json
- [x] Implement `app/mcp/dedupe.py` mirroring `app/static/js/app/search_dedupe.js`. artifact: app/mcp/dedupe.py
- [x] Implement `app/mcp/tools_schema.py` with all 10 tool JSON Schemas. artifact: app/mcp/tools_schema.py
- [x] Implement `app/mcp/handlers_search.py` (`search_books`, `get_book_detail`, `list_library`, `read_book_content`, `search_in_book`). artifact: app/mcp/handlers_search.py
- [x] Implement `app/mcp/handlers_actions.py` (`download_book`, `get_download_status`, `export_book_file`, `list_collections`, `manage_collection`) and `GET /api/works/{work_id}/file` in `app/api/routes.py`. artifact: app/mcp/handlers_actions.py
- [x] Implement `app/mcp/protocol.py`, `app/mcp/__init__.py`, `app/mcp/stdio_bridge.py`, mount `/mcp` & `/openshelf/mcp` in `app/main.py`, and create `mcp.json`. artifact: app/mcp/protocol.py
- [x] Register all new `app/mcp/*.py` in `plans/refactor_idef0-modularization/idef0.json` and pass `plan-sync.ts` + `plan-validate.ts --placeholders block` on both plans. artifact: plans/refactor_idef0-modularization/idef0.json
- [x] Write comprehensive MCP tests (Streamable HTTP, stdio subprocess, dedupe, path-traversal guard, negative controls) and pass full `pytest -q`. artifact: tests/test_mcp_server_and_stdio.py
- [x] Duty Officer verification passed; commit, CT105 rebuild, and `install_mcp_app` registration authorized. artifact: mcp.json
