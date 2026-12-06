"""Lightweight stdio JSON-RPC 2.0 MCP bridge for OpenShelf."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, Dict, Optional, TextIO

import httpx

from app.mcp.tools_schema import TOOL_DEFINITIONS, TOOL_NAMES

DEFAULT_API_URL = "https://cms.thesmart.cc/openshelf"
SUPPORTED_PROTOCOL_VERSIONS = ("2025-03-26", "2024-11-05")
SAFE_NAME_RE = re.compile(r"[^\w.\-\u4e00-\u9fff ]+")


def get_default_export_dir() -> Path:
    """Return XDG cache scratch directory for exported books (never /tmp)."""
    xdg_cache = os.environ.get("XDG_CACHE_HOME")
    base = Path(xdg_cache).expanduser() if xdg_cache else (Path.home() / ".cache")
    export_dir = base / "scratch" / "openshelf-exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    return export_dir


def _resolve_export_path(filename: str, output_path: Optional[str]) -> Path:
    safe_name = SAFE_NAME_RE.sub("_", Path(filename).name).strip(" ._") or "book.pdf"
    if output_path:
        if "\x00" in output_path:
            raise ValueError("Invalid null byte in output_path")
        target = Path(output_path).expanduser().resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        return target
    return get_default_export_dir() / safe_name


def _tool_ok(data: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}],
        "structuredContent": data,
        "isError": False,
    }


def _tool_err(message: str) -> Dict[str, Any]:
    return {
        "content": [{"type": "text", "text": message}],
        "isError": True,
    }


class StdioMcpBridge:
    """Stdio JSON-RPC 2.0 MCP bridge proxying tool calls to OpenShelf."""

    def __init__(
        self,
        api_url: Optional[str] = None,
        client: Optional[httpx.Client] = None,
        timeout: float = 30.0,
    ) -> None:
        raw_url = api_url or os.environ.get("OPENSHELF_API_URL") or DEFAULT_API_URL
        self.api_url = raw_url.rstrip("/")
        self._owns_client = client is None
        self.client = client or httpx.Client(timeout=timeout, follow_redirects=True)

    def close(self) -> None:
        if self._owns_client:
            self.client.close()

    def handle_request(self, payload: Any) -> Optional[Dict[str, Any]]:
        """Process a single JSON-RPC 2.0 message; return None for notifications."""
        if not isinstance(payload, dict):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}

        req_id = payload.get("id")
        has_id = "id" in payload
        method = payload.get("method")
        if payload.get("jsonrpc") != "2.0" or not isinstance(method, str):
            return {
                "jsonrpc": "2.0",
                "id": req_id if has_id else None,
                "error": {"code": -32600, "message": "Invalid Request"},
            }

        params = payload.get("params")
        if params is not None and not isinstance(params, dict):
            return {
                "jsonrpc": "2.0",
                "id": req_id if has_id else None,
                "error": {"code": -32602, "message": "Invalid params"},
            }

        if not has_id or method.startswith("notifications/"):
            return None

        if method == "initialize":
            req_ver = (params or {}).get("protocolVersion")
            ver = req_ver if req_ver in SUPPORTED_PROTOCOL_VERSIONS else "2025-03-26"
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": ver,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "openshelf-mcp-stdio", "version": "1.0.0"},
                },
            }

        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOL_DEFINITIONS}}

        if method == "tools/call":
            p = params or {}
            tool_name = p.get("name")
            if not isinstance(tool_name, str) or not tool_name.strip():
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Invalid params: 'name' required"},
                }
            arguments = p.get("arguments") or {}
            if not isinstance(arguments, dict):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Invalid params: 'arguments' must be object"},
                }
            result = self._call_remote_tool(tool_name.strip(), arguments)
            return {"jsonrpc": "2.0", "id": req_id, "result": result}

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }

    def _call_remote_tool(self, tool_name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
        if tool_name not in TOOL_NAMES:
            return _tool_err(f"Unknown tool: {tool_name}")

        if tool_name == "export_book_file":
            return self._handle_export_book_file(arguments)

        mcp_url = f"{self.api_url}/mcp"
        rpc_body = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        }
        try:
            resp = self.client.post(mcp_url, json=rpc_body)
            if resp.status_code == 200:
                data = resp.json()
                if "result" in data:
                    return data["result"]
                if "error" in data:
                    return _tool_err(data["error"].get("message", "Remote MCP error"))
            if resp.status_code in {404, 405}:
                return self._rest_fallback(tool_name, arguments)
            return _tool_err(f"Remote MCP HTTP {resp.status_code}: {resp.text[:300]}")
        except httpx.HTTPError as exc:
            return _tool_err(f"Remote OpenShelf unreachable ({self.api_url}): {exc}")

    def _handle_export_book_file(self, arguments: Dict[str, Any]) -> Dict[str, Any]:
        work_id = str(arguments.get("work_id") or "").strip()
        output_path = arguments.get("output_path")
        if not work_id or any(tok in work_id for tok in ("..", "/", "\\", "\x00")):
            return _tool_err(f"Invalid or unsafe work_id: {work_id!r}")

        download_url = f"{self.api_url}/api/works/{work_id}/file"
        try:
            with self.client.stream("GET", download_url) as resp:
                if resp.status_code != 200:
                    body = resp.read().decode("utf-8", errors="replace")
                    return _tool_err(f"Export failed HTTP {resp.status_code}: {body[:200]}")

                disp = resp.headers.get("content-disposition", "")
                filename = f"{work_id}.pdf"
                match = re.search(r'filename="?([^";]+)"?', disp)
                if match:
                    filename = match.group(1)

                target = _resolve_export_path(filename, output_path)
                hasher = hashlib.sha256()
                total_bytes = 0
                with open(target, "wb") as fh:
                    for chunk in resp.iter_bytes(65536):
                        fh.write(chunk)
                        hasher.update(chunk)
                        total_bytes += len(chunk)

                return _tool_ok(
                    {
                        "work_id": work_id,
                        "local_path": str(target),
                        "filename": target.name,
                        "size_bytes": total_bytes,
                        "sha256": hasher.hexdigest(),
                        "download_url": download_url,
                    }
                )
        except (httpx.HTTPError, ValueError, OSError) as exc:
            return _tool_err(f"Export error: {exc}")

    def _rest_fallback(self, tool_name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Minimal REST fallback when remote server has not yet mounted /mcp."""
        try:
            if tool_name == "list_library":
                r = self.client.get(
                    f"{self.api_url}/api/search",
                    params={
                        "q": arguments.get("query") or "",
                        "page": arguments.get("page", 1),
                        "page_size": arguments.get("page_size", 20),
                    },
                )
                r.raise_for_status()
                return _tool_ok(r.json())
            if tool_name == "get_book_detail":
                r = self.client.get(f"{self.api_url}/api/works/{arguments['work_id']}")
                r.raise_for_status()
                return _tool_ok(r.json())
            if tool_name == "list_collections":
                r = self.client.get(f"{self.api_url}/api/collections")
                r.raise_for_status()
                cols = r.json()
                return _tool_ok({"total": len(cols), "collections": cols})
            if tool_name == "get_download_status":
                jid = arguments.get("job_id")
                url = f"{self.api_url}/api/crawler/jobs/{jid}" if jid else f"{self.api_url}/api/crawler/jobs"
                r = self.client.get(url)
                r.raise_for_status()
                return _tool_ok(r.json())
        except httpx.HTTPError as exc:
            return _tool_err(f"REST fallback failed for {tool_name}: {exc}")
        return _tool_err(f"Remote /mcp endpoint unavailable for tool: {tool_name}")


def run_stdio_loop(
    bridge: StdioMcpBridge,
    stdin: TextIO = sys.stdin,
    stdout: TextIO = sys.stdout,
) -> None:
    """Read newline-delimited JSON-RPC messages from stdin and write responses."""
    for raw_line in stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            err_resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}}
            stdout.write(json.dumps(err_resp, ensure_ascii=False) + "\n")
            stdout.flush()
            continue

        resp = bridge.handle_request(msg)
        if resp is not None:
            stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            stdout.flush()


def main() -> int:
    bridge = StdioMcpBridge()
    try:
        run_stdio_loop(bridge)
    finally:
        bridge.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
