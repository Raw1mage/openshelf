"""Comprehensive tests for OpenShelf Streamable HTTP MCP, 10 tools, export guard, and stdio bridge."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
from unittest.mock import AsyncMock, MagicMock, patch

import fitz
import pytest
from fastapi.testclient import TestClient
import uvicorn

from app.api.crawler_routes import get_worker
from app.crawler.libgen_live import LibgenTimeoutError, LibgenUpstreamError
from app.db.dao import CatalogDAO
from app.db.engine import DatabaseEngine
from app.main import app
from app.pipeline.ingest import IngestionPipeline
from app.storage.manager import StorageManager


def _make_sample_pdf(title: str, body: str) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((50, 72), f"{title}\n{body}")
    data = doc.tobytes()
    doc.close()
    return data


@pytest.fixture
def mcp_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    cache_dir = tmp_path / "cache"
    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("XDG_CACHE_HOME", str(cache_dir))

    storage = StorageManager(base_dir=data_dir)
    storage.ensure_directories()
    engine = DatabaseEngine(db_path=storage.get_db_path())
    engine.init_database()
    dao = CatalogDAO(engine=engine)
    pipeline = IngestionPipeline(storage=storage, dao=dao)

    pdf_bytes = _make_sample_pdf(
        "MCP Protocol Handbook",
        "Chapter 1 Introduction\nStreamable HTTP and stdio JSON-RPC 2.0 transport details.",
    )
    work = pipeline.ingest_bytes(
        data=pdf_bytes,
        filename="mcp_handbook.pdf",
        custom_title="MCP Protocol Handbook",
        custom_author="Ada Lovelace",
    )

    # Seed parsed markdown with explicit headings for TOC & section read tests
    parsed_path = storage.parsed_dir / f"{work.work_id}.md"
    parsed_path.write_text(
        "# Chapter 1 Overview\nOpenShelf MCP supports Streamable HTTP.\n\n"
        "## Chapter 2 Stdio Bridge\nThe stdio bridge exports files safely.\n",
        encoding="utf-8",
    )

    with TestClient(app) as client:
        yield client, work.work_id, storage, dao, cache_dir


@pytest.mark.parametrize("endpoint", ["/mcp", "/openshelf/mcp"])
def test_mcp_http_initialize_list_ping_and_errors(mcp_env, endpoint):
    client, _, _, _, _ = mcp_env

    # GET discovery & DELETE close
    assert client.get(endpoint).status_code == 200
    assert client.delete(endpoint).status_code == 200

    # initialize
    init_resp = client.post(
        endpoint,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "clientInfo": {"name": "pytest", "version": "1"}},
        },
    )
    assert init_resp.status_code == 200
    init_data = init_resp.json()["result"]
    assert init_data["protocolVersion"] == "2025-03-26"
    assert init_data["capabilities"]["tools"]["listChanged"] is False

    # notification -> 202 Accepted
    notif_resp = client.post(endpoint, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notif_resp.status_code == 202

    # ping
    assert client.post(endpoint, json={"jsonrpc": "2.0", "id": 2, "method": "ping"}).json()["result"] == {}

    # tools/list -> all 10 tools
    list_resp = client.post(endpoint, json={"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
    tools = list_resp.json()["result"]["tools"]
    names = {t["name"] for t in tools}
    assert len(tools) == 10
    assert names == {
        "search_books",
        "get_book_detail",
        "list_library",
        "read_book_content",
        "search_in_book",
        "download_book",
        "get_download_status",
        "export_book_file",
        "list_collections",
        "manage_collection",
    }

    # Negative controls: unknown tool -> isError=True; unknown method -> -32601; bad JSON -> -32700
    unk_tool = client.post(
        endpoint,
        json={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "no_such_tool", "arguments": {}}},
    ).json()
    assert unk_tool["result"]["isError"] is True

    unk_method = client.post(endpoint, json={"jsonrpc": "2.0", "id": 5, "method": "bogus/method"}).json()
    assert unk_method["error"]["code"] == -32601

    bad_json = client.post(endpoint, content="{bad-json", headers={"Content-Type": "application/json"}).json()
    assert bad_json["error"]["code"] == -32700


def test_mcp_search_books_remote_status_codomain(mcp_env):
    client, _, _, _, _ = mcp_env

    def call_search(args):
        return client.post(
            "/openshelf/mcp",
            json={"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {"name": "search_books", "arguments": args}},
        ).json()["result"]

    # not-run
    res_not_run = call_search({"query": "MCP", "include_remote": False})
    assert res_not_run["isError"] is False
    assert res_not_run["structuredContent"]["remote_status"] == "not-run"
    assert res_not_run["structuredContent"]["local_total"] >= 1

    # empty
    fake_crawler = MagicMock()
    fake_crawler.search = AsyncMock(return_value=[])
    with patch("app.mcp.handlers_search.get_crawler", return_value=fake_crawler):
        res_empty = call_search({"query": "MCP", "include_remote": True})
        assert res_empty["structuredContent"]["remote_status"] == "empty"

    # timeout
    fake_crawler.search = AsyncMock(side_effect=LibgenTimeoutError("mirror timed out"))
    with patch("app.mcp.handlers_search.get_crawler", return_value=fake_crawler):
        res_timeout = call_search({"query": "MCP", "include_remote": True})
        assert res_timeout["structuredContent"]["remote_status"] == "timeout"

    # failed
    fake_crawler.search = AsyncMock(side_effect=LibgenUpstreamError("502 bad gateway"))
    with patch("app.mcp.handlers_search.get_crawler", return_value=fake_crawler):
        res_failed = call_search({"query": "MCP", "include_remote": True})
        assert res_failed["structuredContent"]["remote_status"] == "failed"

    # ok with dedupe
    fake_crawler.search = AsyncMock(
        return_value=[
            {
                "work_id": "libgen_1",
                "md5": "deadbeef1234567890abcdef12345678",
                "title": "MCP Protocol Handbook",
                "authors_display": "Ada Lovelace",
                "publication_year": 2024,
                "extension": "pdf",
                "size_bytes": 1_200_000,
            }
        ]
    )
    with patch("app.mcp.handlers_search.get_crawler", return_value=fake_crawler):
        res_ok = call_search({"query": "MCP", "include_remote": True, "dedupe": True})
        sc = res_ok["structuredContent"]
        assert sc["remote_status"] == "ok"
        assert sc["remote_total"] == 1
        assert sc["total_groups"] >= 1


def test_mcp_read_search_in_book_collections_and_downloads(mcp_env):
    client, work_id, _, _, _ = mcp_env

    def call_tool(name, args=None):
        return client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 20, "method": "tools/call", "params": {"name": name, "arguments": args or {}}},
        ).json()["result"]

    # get_book_detail + TOC
    detail = call_tool("get_book_detail", {"work_id": work_id})["structuredContent"]
    assert detail["work_id"] == work_id
    assert len(detail["chapters"]) == 2

    # list_library
    lib = call_tool("list_library", {"query": "MCP"})["structuredContent"]
    assert lib["total"] >= 1

    # read_book_content
    sec1 = call_tool("read_book_content", {"work_id": work_id, "section_index": 1, "max_chars": 500})["structuredContent"]
    assert "stdio bridge" in sec1["text"].lower()
    bad_sec = call_tool("read_book_content", {"work_id": work_id, "section_index": 99})
    assert bad_sec["isError"] is True

    # search_in_book
    sib = call_tool("search_in_book", {"work_id": work_id, "query": "Streamable"})["structuredContent"]
    assert sib["total_matches"] == 1
    sib_empty = call_tool("search_in_book", {"work_id": work_id, "query": "NonexistentTokenXYZ"})["structuredContent"]
    assert sib_empty["total_matches"] == 0

    # list_collections + manage_collection lifecycle
    cols0 = call_tool("list_collections")["structuredContent"]
    assert cols0["total"] >= 0

    created = call_tool("manage_collection", {"action": "create", "name": "MCP Test Shelf"})["structuredContent"]
    cid = created["collection_id"]
    assert call_tool("manage_collection", {"action": "rename", "collection_id": cid, "name": "Renamed Shelf"})["isError"] is False
    assert call_tool("manage_collection", {"action": "add_work", "collection_id": cid, "work_id": work_id})["structuredContent"]["added"] is True
    listed = call_tool("manage_collection", {"action": "list_works", "collection_id": cid})["structuredContent"]
    assert any(w["work_id"] == work_id for w in listed["items"])
    assert call_tool("manage_collection", {"action": "remove_work", "collection_id": cid, "work_id": work_id})["structuredContent"]["removed"] is True
    assert call_tool("manage_collection", {"action": "delete", "collection_id": cid})["isError"] is False
    assert call_tool("manage_collection", {"action": "bad_op"})["isError"] is True

    # download_book & get_download_status
    worker = get_worker()
    fake_job = MagicMock()
    fake_job.job_id = "job-test-1"
    fake_job.to_dict.return_value = {"job_id": "job-test-1", "md5": "0123456789abcdef0123456789abcdef", "status": "queued"}
    with patch.object(worker, "enqueue", return_value=fake_job), patch.object(worker, "get_job", return_value=fake_job.to_dict()):
        dl = call_tool("download_book", {"md5": "0123456789abcdef0123456789abcdef", "title": "Test"})["structuredContent"]
        assert dl["job_id"] == "job-test-1"
        st = call_tool("get_download_status", {"job_id": "job-test-1"})["structuredContent"]
        assert st["status"] == "queued"

    missing_st = call_tool("get_download_status", {"job_id": "does-not-exist"})
    assert missing_st["isError"] is True


def test_export_endpoint_and_path_traversal_guard(mcp_env):
    client, work_id, _, _, _ = mcp_env

    # Valid export on both /api/works/{id}/file and /openshelf/api/works/{id}/file
    r1 = client.get(f"/api/works/{work_id}/file")
    assert r1.status_code == 200
    assert r1.content.startswith(b"%PDF")

    r2 = client.get(f"/openshelf/api/works/{work_id}/file")
    assert r2.status_code == 200
    assert r2.content == r1.content

    # MCP export_book_file tool
    mcp_res = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 30, "method": "tools/call", "params": {"name": "export_book_file", "arguments": {"work_id": work_id}}},
    ).json()["result"]
    assert mcp_res["isError"] is False
    sc = mcp_res["structuredContent"]
    assert sc["size_bytes"] == len(r1.content)
    assert sc["sha256"] == hashlib.sha256(r1.content).hexdigest()

    # Negative controls: missing work and path traversal
    assert client.get("/api/works/nonexistent_work_999/file").status_code == 404
    assert client.get("/api/works/..%2F..%2Fetc%2Fpasswd/file").status_code in {400, 403, 404}
    traversal_mcp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 31, "method": "tools/call", "params": {"name": "export_book_file", "arguments": {"work_id": "../../etc/passwd"}}},
    ).json()["result"]
    assert traversal_mcp["isError"] is True


def test_stdio_bridge_offline_handshake_and_tools_list(tmp_path):
    env = dict(os.environ)
    env["OPENSHELF_API_URL"] = "http://127.0.0.1:19999/offline"
    env["XDG_CACHE_HOME"] = str(tmp_path / "cache")

    messages = "\n".join(
        [
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}),
            json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
            json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "unknown_tool", "arguments": {}}}),
        ]
    ) + "\n"

    proc = subprocess.run(
        [sys.executable, "-m", "app.mcp.stdio_bridge"],
        input=messages,
        text=True,
        capture_output=True,
        env=env,
        timeout=15,
        check=True,
    )
    lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
    assert len(lines) == 3  # notification emits no line
    assert lines[0]["result"]["protocolVersion"] == "2025-03-26"
    assert len(lines[1]["result"]["tools"]) == 10
    assert lines[2]["result"]["isError"] is True


def test_stdio_bridge_live_local_server_and_export_file(mcp_env):
    _, work_id, _, _, cache_dir = mcp_env

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10.0
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)

        env = dict(os.environ)
        env["OPENSHELF_API_URL"] = f"http://127.0.0.1:{port}/openshelf"
        env["XDG_CACHE_HOME"] = str(cache_dir)

        messages = "\n".join(
            [
                json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "list_library", "arguments": {"query": "MCP"}}}),
                json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "export_book_file", "arguments": {"work_id": work_id}}}),
            ]
        ) + "\n"

        proc = subprocess.run(
            [sys.executable, "-m", "app.mcp.stdio_bridge"],
            input=messages,
            text=True,
            capture_output=True,
            env=env,
            timeout=15,
            check=True,
        )
        lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
        assert len(lines) == 3
        assert lines[1]["result"]["isError"] is False
        assert lines[1]["result"]["structuredContent"]["total"] >= 1

        exp = lines[2]["result"]["structuredContent"]
        exported_path = Path(exp["local_path"])
        assert exported_path.exists()
        assert str(cache_dir / "scratch" / "openshelf-exports") in str(exported_path)
        assert exp["size_bytes"] == exported_path.stat().st_size
        assert exp["sha256"] == hashlib.sha256(exported_path.read_bytes()).hexdigest()
    finally:
        server.should_exit = True
        thread.join(timeout=5)
