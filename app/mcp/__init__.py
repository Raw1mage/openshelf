"""OpenShelf dual-mode MCP package facade.

Uses lazy attribute resolution for ``protocol`` exports so running
``python -m app.mcp.stdio_bridge`` stays lightweight and never imports
FastAPI/PyMuPDF (which writes a deprecation notice to stdout).
"""

from typing import Any

from app.mcp.tools_schema import TOOL_DEFINITIONS, TOOL_NAMES, ToolExecutionError

__all__ = [
    "mcp_router",
    "TOOL_DEFINITIONS",
    "TOOL_NAMES",
    "ToolExecutionError",
    "dispatch_jsonrpc",
    "dispatch_tool_call",
]


def __getattr__(name: str) -> Any:
    if name == "mcp_router":
        from app.mcp.protocol import router
        return router
    if name == "dispatch_jsonrpc":
        from app.mcp.protocol import dispatch_jsonrpc
        return dispatch_jsonrpc
    if name == "dispatch_tool_call":
        from app.mcp.protocol import dispatch_tool_call
        return dispatch_tool_call
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
