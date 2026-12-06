"""Read and search MCP tool handlers for OpenShelf."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from fastapi.concurrency import run_in_threadpool

from app.api.crawler_routes import _annotate_local_status, get_crawler, get_worker
from app.crawler.libgen_live import LibgenTimeoutError, LibgenUpstreamError
from app.db.dao import CatalogDAO
from app.db.search import SearchEngine
from app.mcp.dedupe import group_and_rank_search_results
from app.mcp.tools_schema import ToolExecutionError
from app.storage.manager import StorageManager

HEADING_RE = re.compile(r"^(#{1,3})\s+(.+?)\s*$", re.MULTILINE)


def _extract_sections(content: str) -> List[Dict[str, Any]]:
    """Parse Markdown headings into ordered chapter/section slices."""
    if not content:
        return []
    matches = list(HEADING_RE.finditer(content))
    if not matches:
        return [{"index": 0, "level": 1, "title": "Full Text", "start_char": 0, "end_char": len(content)}]

    sections: List[Dict[str, Any]] = []
    if matches[0].start() > 0:
        sections.append(
            {
                "index": 0,
                "level": 1,
                "title": "Front Matter",
                "start_char": 0,
                "end_char": matches[0].start(),
            }
        )
    for idx, match in enumerate(matches):
        end_pos = matches[idx + 1].start() if idx + 1 < len(matches) else len(content)
        sections.append(
            {
                "index": len(sections),
                "level": len(match.group(1)),
                "title": match.group(2).strip(),
                "start_char": match.start(),
                "end_char": end_pos,
            }
        )
    return sections


async def tool_search_books(
    query: str,
    include_remote: bool = True,
    dedupe: bool = True,
    page: int = 1,
    page_size: int = 20,
) -> Dict[str, Any]:
    """Unified local + optional live remote search with mechanical deduplication."""
    cleaned_query = str(query or "").strip()
    if not cleaned_query:
        raise ToolExecutionError("query must not be empty", code="INVALID_PARAMS")

    page = max(1, int(page))
    page_size = max(1, min(100, int(page_size)))

    search_engine = SearchEngine()
    local_resp = await run_in_threadpool(
        search_engine.search,
        query=cleaned_query,
        page=page,
        page_size=page_size,
    )
    local_items: List[Dict[str, Any]] = []
    for item in local_resp.items:
        d = item.model_dump()
        d["source"] = "local"
        local_items.append(d)

    remote_items: List[Dict[str, Any]] = []
    remote_status = "not-run"
    remote_error: Optional[str] = None

    if include_remote:
        crawler = get_crawler()
        dao = CatalogDAO()
        worker = get_worker()
        try:
            raw_remote = await crawler.search(cleaned_query)
            await run_in_threadpool(_annotate_local_status, raw_remote, dao, worker)
            remote_items = [dict(r, source="remote") for r in raw_remote]
            remote_status = "ok" if remote_items else "empty"
        except LibgenTimeoutError as exc:
            remote_status = "timeout"
            remote_error = str(exc)
        except (LibgenUpstreamError, RuntimeError, Exception) as exc:
            remote_status = "failed"
            remote_error = str(exc)

    combined = local_items + remote_items
    if dedupe:
        groups = group_and_rank_search_results(combined)
        return {
            "query": cleaned_query,
            "deduped": True,
            "total_groups": len(groups),
            "local_total": local_resp.total,
            "remote_total": len(remote_items),
            "remote_status": remote_status,
            "remote_error": remote_error,
            "groups": groups,
        }

    return {
        "query": cleaned_query,
        "deduped": False,
        "total": len(combined),
        "local_total": local_resp.total,
        "remote_total": len(remote_items),
        "remote_status": remote_status,
        "remote_error": remote_error,
        "items": combined,
    }


async def tool_get_book_detail(work_id: str) -> Dict[str, Any]:
    """Return full work metadata, formats, identifiers, and parsed TOC."""
    wid = str(work_id or "").strip()
    if not wid:
        raise ToolExecutionError("work_id is required", code="INVALID_PARAMS")

    dao = CatalogDAO()
    detail = await run_in_threadpool(dao.get_work_detail, wid)
    if not detail:
        raise ToolExecutionError(f"Work not found: {wid}", code="NOT_FOUND")

    storage = StorageManager()
    content = await run_in_threadpool(storage.get_parsed_content, wid)
    sections = _extract_sections(content)
    toc = [
        {
            "section_index": s["index"],
            "level": s["level"],
            "title": s["title"],
            "char_length": s["end_char"] - s["start_char"],
        }
        for s in sections
    ]

    result = detail.model_dump()
    result["has_parsed_content"] = bool(content)
    result["parsed_char_count"] = len(content)
    result["chapters"] = toc
    return result


async def tool_list_library(
    query: Optional[str] = None,
    category_id: Optional[str] = None,
    page: int = 1,
    page_size: int = 20,
) -> Dict[str, Any]:
    """Browse local OpenShelf library with optional query or category filter."""
    page = max(1, int(page))
    page_size = max(1, min(100, int(page_size)))

    if category_id:
        dao = CatalogDAO()
        total, items = await run_in_threadpool(dao.get_category_works, category_id, page, page_size)
        return {
            "category_id": category_id,
            "query": query,
            "page": page,
            "page_size": page_size,
            "total": total,
            "items": [item.model_dump() for item in items],
        }

    search_engine = SearchEngine()
    resp = await run_in_threadpool(
        search_engine.search,
        query=(query or "").strip(),
        page=page,
        page_size=page_size,
    )
    return {
        "category_id": None,
        "query": query,
        "page": resp.page,
        "page_size": resp.page_size,
        "total": resp.total,
        "items": [item.model_dump() for item in resp.items],
    }


async def tool_read_book_content(
    work_id: str,
    section_index: Optional[int] = None,
    start_char: int = 0,
    max_chars: int = 12000,
) -> Dict[str, Any]:
    """Read parsed book content or a specific chapter with safe chunking bounds."""
    wid = str(work_id or "").strip()
    if not wid:
        raise ToolExecutionError("work_id is required", code="INVALID_PARAMS")

    dao = CatalogDAO()
    detail = await run_in_threadpool(dao.get_work_detail, wid)
    if not detail:
        raise ToolExecutionError(f"Work not found: {wid}", code="NOT_FOUND")

    storage = StorageManager()
    content = await run_in_threadpool(storage.get_parsed_content, wid)
    if not content:
        return {
            "work_id": wid,
            "title": detail.title,
            "section_index": section_index,
            "section_title": None,
            "total_chars": 0,
            "start_char": 0,
            "returned_chars": 0,
            "has_more": False,
            "next_start_char": None,
            "text": "",
        }

    sections = _extract_sections(content)
    selected_title = "Full Text"
    selected_text = content
    if section_index is not None:
        idx = int(section_index)
        if idx < 0 or idx >= len(sections):
            raise ToolExecutionError(
                f"section_index {idx} out of range (0..{len(sections) - 1})",
                code="INVALID_PARAMS",
            )
        sec = sections[idx]
        selected_title = sec["title"]
        selected_text = content[sec["start_char"] : sec["end_char"]]

    offset = max(0, int(start_char))
    limit = max(1, min(50000, int(max_chars)))
    chunk = selected_text[offset : offset + limit]
    next_offset = offset + len(chunk)
    has_more = next_offset < len(selected_text)

    return {
        "work_id": wid,
        "title": detail.title,
        "section_index": section_index,
        "section_title": selected_title,
        "chapters_count": len(sections),
        "total_chars": len(selected_text),
        "start_char": offset,
        "returned_chars": len(chunk),
        "has_more": has_more,
        "next_start_char": next_offset if has_more else None,
        "text": chunk,
    }


async def tool_search_in_book(
    work_id: str,
    query: str,
    max_matches: int = 20,
) -> Dict[str, Any]:
    """Search within a specific local book's parsed content."""
    wid = str(work_id or "").strip()
    needle = str(query or "").strip()
    if not wid or not needle:
        raise ToolExecutionError("work_id and query are required", code="INVALID_PARAMS")

    max_matches = max(1, min(100, int(max_matches)))
    dao = CatalogDAO()
    detail = await run_in_threadpool(dao.get_work_detail, wid)
    if not detail:
        raise ToolExecutionError(f"Work not found: {wid}", code="NOT_FOUND")

    storage = StorageManager()
    content = await run_in_threadpool(storage.get_parsed_content, wid)
    if not content:
        return {"work_id": wid, "query": needle, "total_matches": 0, "matches": []}

    lower_content = content.lower()
    lower_needle = needle.lower()
    matches: List[Dict[str, Any]] = []
    pos = 0
    while len(matches) < max_matches:
        idx = lower_content.find(lower_needle, pos)
        if idx == -1:
            break
        snippet_start = max(0, idx - 80)
        snippet_end = min(len(content), idx + len(needle) + 120)
        line_number = content.count("\n", 0, idx) + 1
        matches.append(
            {
                "match_index": len(matches),
                "char_offset": idx,
                "line_number": line_number,
                "snippet": content[snippet_start:snippet_end].strip(),
            }
        )
        pos = idx + max(1, len(needle))

    return {
        "work_id": wid,
        "title": detail.title,
        "query": needle,
        "total_matches": len(matches),
        "matches": matches,
    }
