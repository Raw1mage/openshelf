"""Streamable HTTP MCP JSON-RPC 2.0 router and tool dispatcher."""

from __future__ import annotations

import json
import logging
from typing import Any, Awaitable, Callable, Dict, Optional

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from app.mcp.handlers_actions import (
    tool_download_book,
    tool_export_book_file,
    tool_get_download_status,
    tool_list_collections,
    tool_manage_collection,
)
from app.mcp.handlers_search import (
    tool_get_book_detail,
    tool_list_library,
    tool_read_book_content,
    tool_search_books,
    tool_search_in_book,
)
from app.mcp.tools_schema import TOOL_DEFINITIONS, ToolExecutionError

log = logging.getLogger(__name__)

SUPPORTED_PROTOCOL_VERSIONS = ("2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = "2025-03-26"

TOOL_HANDLERS: Dict[str, Callable[..., Awaitable[Dict[str, Any]]]] = {
    "search_books": tool_search_books,
    "get_book_detail": tool_get_book_detail,
    "list_library": tool_list_library,
    "read_book_content": tool_read_book_content,
    "search_in_book": tool_search_in_book,
    "download_book": tool_download_book,
    "get_download_status": tool_get_download_status,
    "export_book_file": tool_export_book_file,
    "list_collections": tool_list_collections,
    "manage_collection": tool_manage_collection,
}

router = APIRouter(tags=["MCP"])


def _jsonrpc_result(req_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_error(req_id: Any, code: int, message: str, data: Any = None) -> Dict[str, Any]:
    err: Dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


def build_initialize_result(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Negotiate MCP protocolVersion and return server capabilities."""
    requested = (params or {}).get("protocolVersion")
    negotiated = requested if requested in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
    return {
        "protocolVersion": negotiated,
        "capabilities": {
            "tools": {"listChanged": False},
        },
        "serverInfo": {
            "name": "openshelf-mcp",
            "version": "1.0.0",
        },
    }


async def dispatch_tool_call(name: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Execute a named MCP tool and wrap output in MCP CallToolResult."""
    handler = TOOL_HANDLERS.get(name)
    if handler is None:
        return {
            "content": [{"type": "text", "text": f"Unknown tool: {name}"}],
            "isError": True,
        }

    args = arguments if isinstance(arguments, dict) else {}
    try:
        result = await handler(**args)
    except ToolExecutionError as exc:
        return {
            "content": [{"type": "text", "text": exc.message}],
            "isError": True,
        }
    except (TypeError, ValueError) as exc:
        return {
            "content": [{"type": "text", "text": f"Invalid arguments for {name}: {exc}"}],
            "isError": True,
        }
    except Exception as exc:
        log.exception("Unhandled error in MCP tool %s", name)
        return {
            "content": [{"type": "text", "text": f"Internal tool error in {name}: {exc}"}],
            "isError": True,
        }

    return {
        "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
        "structuredContent": result,
        "isError": False,
    }


async def dispatch_jsonrpc(payload: Any) -> Optional[Dict[str, Any]]:
    """Process a single JSON-RPC 2.0 message. Returns None for notifications."""
    if not isinstance(payload, dict):
        return _jsonrpc_error(None, -32600, "Invalid Request: expected JSON object")

    req_id = payload.get("id")
    has_id = "id" in payload
    if payload.get("jsonrpc") != "2.0" or not isinstance(payload.get("method"), str):
        return _jsonrpc_error(req_id if has_id else None, -32600, "Invalid Request")

    method = payload["method"]
    params = payload.get("params")
    if params is not None and not isinstance(params, dict):
        return _jsonrpc_error(req_id if has_id else None, -32602, "Invalid params: expected object")

    # Notifications (no id, or notifications/*) do not return a JSON-RPC response body.
    if not has_id or method.startswith("notifications/"):
        return None

    if method == "initialize":
        return _jsonrpc_result(req_id, build_initialize_result(params))
    if method == "ping":
        return _jsonrpc_result(req_id, {})
    if method == "tools/list":
        return _jsonrpc_result(req_id, {"tools": TOOL_DEFINITIONS})
    if method == "tools/call":
        p = params or {}
        tool_name = p.get("name")
        if not isinstance(tool_name, str) or not tool_name.strip():
            return _jsonrpc_error(req_id, -32602, "Invalid params: 'name' must be a non-empty string")
        arguments = p.get("arguments")
        if arguments is not None and not isinstance(arguments, dict):
            return _jsonrpc_error(req_id, -32602, "Invalid params: 'arguments' must be an object")
        call_result = await dispatch_tool_call(tool_name.strip(), arguments)
        return _jsonrpc_result(req_id, call_result)

    return _jsonrpc_error(req_id, -32601, f"Method not found: {method}")


@router.post("/mcp")
async def handle_mcp_post(request: Request) -> Response:
    """Streamable HTTP MCP JSON-RPC 2.0 endpoint."""
    try:
        raw_body = await request.body()
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return JSONResponse(
            status_code=200,
            content=_jsonrpc_error(None, -32700, f"Parse error: {exc}"),
        )

    response_obj = await dispatch_jsonrpc(payload)
    if response_obj is None:
        return Response(status_code=202)
    return JSONResponse(status_code=200, content=response_obj)


@router.get("/mcp")
async def handle_mcp_get() -> JSONResponse:
    """Streamable HTTP discovery/status endpoint."""
    return JSONResponse(
        status_code=200,
        content={
            "status": "ok",
            "transport": "streamable-http",
            "server": "openshelf-mcp",
            "tools": len(TOOL_DEFINITIONS),
        },
    )


@router.delete("/mcp")
async def handle_mcp_delete() -> JSONResponse:
    """Stateless session close acknowledgement."""
    return JSONResponse(status_code=200, content={"status": "closed"})
