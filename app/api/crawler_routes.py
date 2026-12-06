from typing import List, Optional, Dict, Any
from fastapi import APIRouter, HTTPException, Query, Depends
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from app.crawler.libgen_live import LibgenCrawler, LibgenTimeoutError, LibgenUpstreamError
from app.crawler.download_worker import DownloadWorker
from app.db.dao import CatalogDAO

router = APIRouter(prefix="/api/crawler")

# 延遲單例
_crawler = None
_worker = None

def get_crawler() -> LibgenCrawler:
    global _crawler
    if _crawler is None:
        _crawler = LibgenCrawler(dao=CatalogDAO())
    return _crawler

def get_worker() -> DownloadWorker:
    global _worker
    if _worker is None:
        _worker = DownloadWorker()
    return _worker

def get_dao():
    return CatalogDAO()


class DownloadRequestItem(BaseModel):
    md5: str
    title: str
    authors: Optional[str] = None
    extension: Optional[str] = "pdf"
    mirror_links: Optional[List[str]] = []
    # None 代表「不知道」。舊前端（或任何不帶這個欄位的 client）送來的 payload
    # 必須仍能通過驗證，所以這裡是 Optional 而非必填。
    publication_year: Optional[int] = None
    # FR-20260820_234500：下載請求可預先帶書單意圖。目前前端不送這個欄位
    # （使用者的指定動作發生在佇列，走 /jobs/{id}/collections），
    # 但參數鏈上不能只有這一環缺它——否則將來補要再動一次同樣的檔。
    collection_ids: Optional[List[str]] = None


class BatchDownloadRequest(BaseModel):
    items: List[DownloadRequestItem]


class AssignCollectionsRequest(BaseModel):
    """對已入列的 job 事後指定書單（FR-20260820_234500 R1/R4）。"""
    collection_ids: List[str]


@router.get("/search")
async def live_search(
    q: str = Query(..., description="公網搜尋關鍵字"),
    crawler: LibgenCrawler = Depends(get_crawler),
    dao: CatalogDAO = Depends(get_dao),
    worker: DownloadWorker = Depends(get_worker)
):
    """即時檢索公網 Libgen 書庫並標註本地落地與佇列中狀態。"""
    try:
        raw_results = await crawler.search(q)
    except LibgenTimeoutError as exc:
        raise HTTPException(status_code=504, detail=f"公網鏡像檢索逾時: {exc}")
    except (LibgenUpstreamError, RuntimeError) as exc:
        raise HTTPException(status_code=502, detail=f"公網鏡像檢索失敗: {exc}")

    # 標註工作含同步 SQLite I/O。本路由是 async def，直接跑在事件迴圈執行緒上，
    # 因此整段丟進 threadpool——否則爬蟲期間會卡住整個 process 的所有請求，
    # 包括完全不碰 DB 的端點（見 BR-20260820_200000）。
    await run_in_threadpool(_annotate_local_status, raw_results, dao, worker)

    return {
        "query": q,
        "total": len(raw_results),
        "items": raw_results
    }


def _annotate_local_status(
    raw_results: List[Dict[str, Any]],
    dao: CatalogDAO,
    worker: DownloadWorker
) -> None:
    """就地標註本地落地狀態與佇列狀態。純同步，預期在 threadpool 內執行。

    本地命中改為單次批次查詢（原本是每筆一次 DB 往返）。
    """
    md5s = []
    for item in raw_results:
        md5 = (item.get("md5") or "").lower()
        if md5:
            md5s.append(md5)

    local_map = dao.find_works_by_hashes(md5s) if md5s else {}

    for item in raw_results:
        md5 = (item.get("md5") or "").lower()
        if not md5:
            continue

        local_wid = local_map.get(md5)
        if local_wid:
            item["availability_tier"] = 0
            item["local_work_id"] = local_wid
            continue

        # 檢查是否在當前下載佇列中
        for j in worker.jobs.values():
            if j.md5 == md5:
                item["queue_status"] = j.status
                item["queue_progress"] = j.progress_percent
                item["queue_job_id"] = j.job_id
                if j.status == "completed" and j.work_id:
                    item["availability_tier"] = 0
                    item["local_work_id"] = j.work_id
                break


@router.post("/download")
async def enqueue_single_download(
    req: DownloadRequestItem,
    worker: DownloadWorker = Depends(get_worker)
):
    """將單一公網書籍加入下載與落地佇列。"""
    if not req.md5:
        raise HTTPException(status_code=400, detail="必須提供書籍之 MD5 指紋")

    job = worker.enqueue(
        md5=req.md5,
        title=req.title,
        authors=req.authors,
        extension=req.extension or "pdf",
        mirror_links=req.mirror_links,
        publication_year=req.publication_year,
        collection_ids=req.collection_ids
    )
    return job.to_dict()


@router.post("/batch-download")
async def enqueue_batch_download(
    req: BatchDownloadRequest,
    worker: DownloadWorker = Depends(get_worker)
):
    """批次加入多本書籍至下載佇列。

    BR-20260820_210000 F 節：改用 `worker.enqueue_many` 一次入列。
    逐筆呼叫 `enqueue()` 時每一筆都做兩件 O(N) 的事——線性掃描找重複、
    整份重寫 download_jobs.json——N 筆疊加成 O(N²)，且那是同步 f.write，
    整段時間事件迴圈被佔住、全站請求延後。實測 N=480 為 1.5 秒。

    ⚠ `if item.md5` 的過濾**刻意保留**：現行行為是靜默略過缺 md5 的項，
    而 `enqueue_many` 缺 md5 會拋 ValueError。在這裡過濾可讓本次改動
    **只改成本不改行為**。「送 N 筆回 N-1 筆沒有訊號」是獨立的既有缺陷，
    需要另外決策（會影響既有前端），不在本次範圍。
    """
    jobs = worker.enqueue_many([
        {
            "md5": item.md5,
            "title": item.title,
            "authors": item.authors,
            "extension": item.extension or "pdf",
            "mirror_links": item.mirror_links,
            "publication_year": item.publication_year,
            "collection_ids": item.collection_ids,
        }
        for item in req.items
        if item.md5
    ])
    enqueued_jobs = [job.to_dict() for job in jobs]

    return {
        "status": "ok",
        "enqueued_count": len(enqueued_jobs),
        "jobs": enqueued_jobs
    }


@router.get("/jobs")
async def list_download_jobs(worker: DownloadWorker = Depends(get_worker)):
    """檢視下載佇列所有任務狀態。"""
    return worker.list_jobs()


@router.get("/jobs/{job_id}")
async def get_job_status(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """查詢特定下載任務狀態。"""
    job = worker.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return job


@router.post("/jobs/clear-completed")
async def clear_completed_jobs(worker: DownloadWorker = Depends(get_worker)):
    """清除佇列中所有已完成的下載記錄。"""
    count = worker.clear_completed()
    return {"cleared_count": count, "jobs": worker.list_jobs()}


@router.post("/jobs/{job_id}/start")
async def start_download_job(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """主動啟動特定任務的下載（立即執行）。"""
    job = worker.start_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return job.to_dict()


@router.post("/jobs/{job_id}/pause")
async def pause_download_job(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """暫停正在排隊或下載中的任務。"""
    job = worker.pause_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return job.to_dict()


@router.post("/jobs/{job_id}/resume")
async def resume_download_job(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """繼續已暫停的任務。"""
    job = worker.resume_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return job.to_dict()


@router.delete("/jobs/{job_id}")
@router.post("/jobs/{job_id}/delete")
async def delete_download_job(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """刪除特定任務並清理臨時檔案。

    ⚠ 走 `adelete_job` 而非 `delete_job`：被刪的 `.part` 檔可能有數百 MB，且落在
    `hard,timeo=600` 的 NFS 上（`docker inspect`：`/nas/openshelf/raw -> /data/raw`）。
    本路由是 async def，同步 `unlink` 會卡住整個事件迴圈上的所有請求——與本檔
    `live_search` 的 `_annotate_local_status`（:69）、`assign_job_collections`（:257）
    同一個處方（BR-20260820_210000 E 節 + BR-20260821_040000）。

    刻意**不是** `await run_in_threadpool(worker.delete_job, job_id)`：`delete_job`
    內含 `task.cancel()`，而 asyncio Task 的方法不是 thread-safe。實測在 asyncio
    debug 模式下跨執行緒 cancel 會拋 `RuntimeError: Non-thread-safe operation
    invoked on an event loop other than the current one` 且 `cancelled=False`
    ——取消靜默失效。`adelete_job` 把取消留在 loop、只把 unlink 送進專用執行緒。
    """
    success = await worker.adelete_job(job_id)
    if not success:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return {"status": "ok", "deleted_job_id": job_id}


@router.post("/jobs/{job_id}/collections")
async def assign_job_collections(
    job_id: str,
    req: AssignCollectionsRequest,
    worker: DownloadWorker = Depends(get_worker)
):
    """指定某個下載任務完成後要歸入哪些自訂書單（FR-20260820_234500 R1/R4）。

    **回應必須讓兩種時機可區分**，否則前端無法分辨「已寫進 DB」與「只記下意圖」：
      - `applied=true`  → job 已完成、work_id 存在，本次呼叫已即時寫入資料庫（R4）
      - `applied=false` → job 尚未完成，意圖已持久化，待下載完成後自動歸戶（R1/R2）

    不存在的 collection_id 一律 422 **fail loud**（AC5），並指名是哪一個。

    ⚠ `assign_collections` 內含同步 SQLite I/O（驗證書單存在、寫入 collection_item）
    與同步檔案 I/O（`_save_jobs_to_disk`）。本路由是 async def，直接跑會卡住整個
    事件迴圈上的所有請求，因此整段丟進 threadpool——與本檔 `live_search` 的
    `_annotate_local_status` 同一個處方（BR-20260820_210000）。
    """
    try:
        job = await run_in_threadpool(worker.assign_collections, job_id, req.collection_ids)
    except ValueError as e:
        # 「書單不存在」與「job 不存在」必須是不同的狀態碼，不得共用同一個輸出。
        raise HTTPException(status_code=422, detail=str(e))

    if job is None:
        raise HTTPException(status_code=404, detail="找不到指定任務")

    applied = bool(job.status == "completed" and job.work_id)
    return {
        "status": "ok",
        "job_id": job.job_id,
        "collection_ids": job.collection_ids,
        # 已寫進 DB（applied=true）vs 只記下意圖待歸戶（applied=false/pending=true）
        "applied": applied,
        "pending": not applied,
        "work_id": job.work_id,
        # 歸戶失敗必須有明確訊號，不可與「沒指定」共用輸出。
        "collection_sync_error": job.collection_sync_error,
    }


@router.post("/jobs/{job_id}/retry")
async def retry_download_job(job_id: str, worker: DownloadWorker = Depends(get_worker)):
    """手動重試失敗的下載任務。"""
    job = worker.retry_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到指定任務")
    return job.to_dict()
