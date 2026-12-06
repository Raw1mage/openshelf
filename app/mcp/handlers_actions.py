"""Action and management MCP tool handlers (downloads, export, collections)."""

from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from fastapi.concurrency import run_in_threadpool

from app.api.crawler_routes import get_worker
from app.db.dao import CatalogDAO
from app.mcp.tools_schema import ToolExecutionError
from app.models.catalog import CollectionCreate, CollectionUpdate, WorkDetailRead
from app.storage.manager import StorageManager

UNSAFE_WORK_ID_RE = re.compile(r"(?:\.\.|[/\\\x00])")
SAFE_FILENAME_RE = re.compile(r"[^\w.\-\u4e00-\u9fff ]+")


def validate_safe_work_id(work_id: str) -> str:
    """Reject empty or path-traversal-like work_id values."""
    wid = str(work_id or "").strip()
    if not wid or UNSAFE_WORK_ID_RE.search(wid):
        raise ValueError(f"Invalid or unsafe work_id: {work_id!r}")
    return wid


def resolve_safe_work_file(
    work_id: str,
    storage: StorageManager,
    dao: CatalogDAO,
) -> Tuple[WorkDetailRead, Path, str, str]:
    """Resolve a local original book file with strict storage-root containment."""
    wid = validate_safe_work_id(work_id)
    detail = dao.get_work_detail(wid)
    if not detail or not detail.manifestations:
        raise FileNotFoundError(f"Work or manifestations not found: {wid}")

    target_rel_path: Optional[str] = None
    media_type = "application/pdf"
    for mf in detail.manifestations:
        if mf.origin == "local":
            for fobj in mf.files:
                if fobj.role == "original":
                    target_rel_path = fobj.local_path
                    if mf.format == "epub":
                        media_type = "application/epub+zip"
                    elif mf.format in ("mobi", "azw", "azw3"):
                        media_type = "application/x-mobipocket-ebook"
                    break
        if target_rel_path:
            break

    if not target_rel_path:
        raise FileNotFoundError(f"No local original file for work: {wid}")

    resolved = storage.resolve_path(target_rel_path)
    if not resolved.is_relative_to(storage.base_dir):
        raise ValueError(f"Resolved path escapes storage root: {target_rel_path}")
    if not resolved.exists() or not resolved.is_file():
        raise FileNotFoundError(f"Physical file missing for work: {wid}")

    ext = resolved.suffix.lstrip(".") or "pdf"
    safe_title = SAFE_FILENAME_RE.sub("_", detail.title or wid).strip(" ._") or wid
    filename = f"{safe_title}.{ext}"
    return detail, resolved, media_type, filename


def _compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while chunk := fh.read(65536):
            h.update(chunk)
    return h.hexdigest()


async def tool_download_book(
    md5: str,
    title: str = "",
    authors: str = "",
    year: Optional[int] = None,
    extension: str = "",
    size_bytes: Optional[int] = None,
    collection_id: Optional[str] = None,
    wait_seconds: float = 0,
) -> Dict[str, Any]:
    """Enqueue a remote book download with optional collection and bounded wait."""
    cleaned_md5 = str(md5 or "").strip().lower()
    if not cleaned_md5:
        raise ToolExecutionError("md5 is required", code="INVALID_PARAMS")

    dao = CatalogDAO()
    collection_ids: Optional[List[str]] = None
    if collection_id:
        col = await run_in_threadpool(dao.get_collection, collection_id)
        if not col:
            raise ToolExecutionError(f"Collection not found: {collection_id}", code="NOT_FOUND")
        collection_ids = [collection_id]

    worker = get_worker()
    job = worker.enqueue(
        md5=cleaned_md5,
        title=title or cleaned_md5,
        authors=authors or None,
        extension=extension or "pdf",
        publication_year=year,
        collection_ids=collection_ids,
    )

    wait_cap = max(0.0, min(30.0, float(wait_seconds or 0)))
    timed_out = False
    if wait_cap > 0:
        deadline = time.monotonic() + wait_cap
        while time.monotonic() < deadline:
            current = worker.get_job(job.job_id)
            if current and current.get("status") in {"completed", "failed", "paused"}:
                break
            await asyncio.sleep(0.25)
        else:
            latest = worker.get_job(job.job_id)
            if latest and latest.get("status") not in {"completed", "failed", "paused"}:
                timed_out = True

    job_dict = worker.get_job(job.job_id) or job.to_dict()
    job_dict["timed_out"] = timed_out
    if size_bytes is not None:
        job_dict["requested_size_bytes"] = size_bytes
    return job_dict


async def tool_get_download_status(job_id: Optional[str] = None) -> Dict[str, Any]:
    """Query single download job or full download queue."""
    worker = get_worker()
    if job_id:
        job = worker.get_job(job_id)
        if not job:
            raise ToolExecutionError(f"Download job not found: {job_id}", code="NOT_FOUND")
        return job
    jobs = worker.list_jobs()
    return {"total": len(jobs), "jobs": jobs}


async def tool_export_book_file(
    work_id: str,
    output_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and return export metadata + download URL for a local book file."""
    storage = StorageManager()
    dao = CatalogDAO()
    try:
        detail, resolved, media_type, filename = await run_in_threadpool(
            resolve_safe_work_file,
            work_id,
            storage,
            dao,
        )
    except ValueError as exc:
        raise ToolExecutionError(str(exc), code="PATH_TRAVERSAL_BLOCKED") from exc
    except FileNotFoundError as exc:
        raise ToolExecutionError(str(exc), code="NOT_FOUND") from exc

    sha256 = await run_in_threadpool(_compute_sha256, resolved)
    size_bytes = resolved.stat().st_size
    return {
        "work_id": detail.work_id,
        "title": detail.title,
        "filename": filename,
        "media_type": media_type,
        "size_bytes": size_bytes,
        "sha256": sha256,
        "download_url": f"/api/works/{detail.work_id}/file",
        "requested_output_path": output_path,
    }


async def tool_list_collections() -> Dict[str, Any]:
    """List all user collections with item counts."""
    dao = CatalogDAO()
    collections = await run_in_threadpool(dao.list_collections)
    return {
        "total": len(collections),
        "collections": [col.model_dump() for col in collections],
    }


async def tool_manage_collection(
    action: str,
    collection_id: Optional[str] = None,
    name: Optional[str] = None,
    description: Optional[str] = None,
    work_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Create, rename, delete, list works, add work, or remove work in a collection."""
    act = str(action or "").strip().lower()
    dao = CatalogDAO()

    if act == "create":
        if not name or not name.strip():
            raise ToolExecutionError("name is required for create", code="INVALID_PARAMS")
        cid = await run_in_threadpool(
            dao.create_collection,
            CollectionCreate(name=name.strip(), description=description),
        )
        return {"status": "ok", "action": act, "collection_id": cid}

    if not collection_id:
        raise ToolExecutionError(f"collection_id is required for {act}", code="INVALID_PARAMS")

    if act == "rename":
        if not name or not name.strip():
            raise ToolExecutionError("name is required for rename", code="INVALID_PARAMS")
        ok = await run_in_threadpool(
            dao.update_collection,
            collection_id,
            CollectionUpdate(name=name.strip(), description=description),
        )
        if not ok:
            raise ToolExecutionError(f"Failed to rename collection: {collection_id}", code="NOT_FOUND")
        return {"status": "ok", "action": act, "collection_id": collection_id, "name": name.strip()}

    if act == "delete":
        ok = await run_in_threadpool(dao.delete_collection, collection_id)
        if not ok:
            raise ToolExecutionError(
                f"Cannot delete system or missing collection: {collection_id}",
                code="DELETE_FAILED",
            )
        return {"status": "ok", "action": act, "collection_id": collection_id}

    if act == "list_works":
        col = await run_in_threadpool(dao.get_collection, collection_id)
        if not col:
            raise ToolExecutionError(f"Collection not found: {collection_id}", code="NOT_FOUND")
        return col.model_dump()

    if act in {"add_work", "remove_work"}:
        if not work_id:
            raise ToolExecutionError(f"work_id is required for {act}", code="INVALID_PARAMS")
        col = await run_in_threadpool(dao.get_collection, collection_id)
        if not col:
            raise ToolExecutionError(f"Collection not found: {collection_id}", code="NOT_FOUND")
        if act == "add_work":
            work = await run_in_threadpool(dao.get_work_detail, work_id)
            if not work:
                raise ToolExecutionError(f"Work not found: {work_id}", code="NOT_FOUND")
            added = await run_in_threadpool(dao.add_work_to_collection, collection_id, work_id)
            return {"status": "ok", "action": act, "collection_id": collection_id, "work_id": work_id, "added": added}
        removed = await run_in_threadpool(dao.remove_work_from_collection, collection_id, work_id)
        return {"status": "ok", "action": act, "collection_id": collection_id, "work_id": work_id, "removed": removed}

    raise ToolExecutionError(
        f"Unsupported action: {action!r}. Must be one of create, rename, delete, add_work, remove_work, list_works.",
        code="INVALID_PARAMS",
    )
