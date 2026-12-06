import asyncio
import logging
from typing import Dict, Optional

from app.crawler.download_executor import DownloadExecutorMixin
from app.crawler.download_queue import DownloadQueueMixin
from app.crawler.download_staging import (
    _FILE_IO_LIMITER,
    DownloadJob,
    DownloadStagingMixin,
    _run_file_io,
)
from app.crawler.mirror_resolver import MirrorResolver
from app.pipeline.ingest import IngestionPipeline

log = logging.getLogger(__name__)

__all__ = [
    "DownloadWorker",
    "DownloadJob",
    "_FILE_IO_LIMITER",
    "_run_file_io",
]


class DownloadWorker(
    DownloadStagingMixin,
    DownloadQueueMixin,
    DownloadExecutorMixin,
):
    """管理非同步鏡像下載佇列、暫停/繼續、刪除、HTTP Range 斷點續傳與自動入庫（薄門面）。"""

    def __init__(self, pipeline: IngestionPipeline = None, resolver: MirrorResolver = None):
        self.pipeline = pipeline or IngestionPipeline()
        self.resolver = resolver or MirrorResolver(dao=self.pipeline.dao if hasattr(self.pipeline, "dao") else None)
        self.jobs: Dict[str, DownloadJob] = {}
        self.queue: asyncio.Queue[DownloadJob] = asyncio.Queue()
        self._worker_task: Optional[asyncio.Task] = None
        self._active_tasks: Dict[str, asyncio.Task] = {}
        # 「關閉整個 worker」與「暫停單一 job」送出的訊號都是 CancelledError，
        # 語意卻相反（前者要結束迴圈、後者要繼續跑）。沒有這個旗標，兩種取消
        # 共用同一個輸入而處理端只實作得了其中一種——迴圈就永遠關不掉
        # （BR-20260820_230000）。
        self._stopping: bool = False
        self._jobs_file = self.pipeline.storage.db_dir / "download_jobs.json"
        self._load_jobs_from_disk()
