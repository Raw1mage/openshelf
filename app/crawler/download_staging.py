import errno
import fnmatch
import hashlib
import logging
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import anyio
import anyio.to_thread

log = logging.getLogger("app.crawler.download_worker")


# worker 側檔案 I/O 專用的執行緒頃額（BR-20260820_210000 E 節 + BR-20260821_040000）。
#
# **為何不用 `run_in_threadpool` / 預設執行緒池**：預設池只有 40 個 token
# （實測 `current_default_thread_limiter().total_tokens == 40`），而那 40 個同時是
# **每一個 HTTP 請求的 sync 相依項與 sync 路由**在用的（FastAPI 將 sync 依賴一律
# 丟進預設池，`fastapi/dependencies/utils.py:676`）。下載寫入落在
# `hard,timeo=600` 的 NFS 上，一次 stall 就是 60 秒級的持有；若共用預設池，
# 幾個同時進行的下載就能把整個站的請求路徑餓死——**把 event loop 阻塞換成
# threadpool 排隊，使用者看到的症狀完全相同**，而那正是本族上一包已記下的風險。
#
# 專用 limiter 與預設池**完全隔離**（實測：3 個工作佔住專用 limiter 時，
# `default.borrowed_tokens == 0`）。上限 4 是刻意的：下載是順序大檔寫入，
# 再多並行只會讓 NFS 隨機化、並不提升吐吐量。
#
# module-scope 建立（無 running loop 時）已實測可行，且同一個物件可跨多個
# 獨立 event loop 重用（測試每條各自 `asyncio.run` 仍正常）。
_FILE_IO_LIMITER = anyio.CapacityLimiter(4)


async def _run_file_io(func, *args):
    """將一個同步檔案 I/O 呼叫移出 event loop 執行緒，走專用頃額。

    `abandon_on_cancel` 保持預設（False）：取消時等執行緒把手邊這一步做完。
    這與改造前的行為一致（同步呼叫本來就不可中斷），且避免「取消後執行緒仍在
    寫一個已被刪除的檔案」這種難以重現的競合。
    """
    return await anyio.to_thread.run_sync(func, *args, limiter=_FILE_IO_LIMITER)


class DownloadJob:
    """下載任務實體物件。"""
    def __init__(
        self,
        job_id: str,
        md5: str,
        title: str,
        authors: Optional[str] = None,
        extension: str = "pdf",
        mirror_links: Optional[List[str]] = None,
        publication_year: Optional[int] = None,
        collection_ids: Optional[List[str]] = None
    ):
        self.job_id = job_id
        self.md5 = md5.lower()
        self.title = title
        self.authors = authors
        self.extension = extension.lower()
        self.mirror_links = mirror_links or []
        # None 代表「不知道」，與 0（已查證確無）不同。缺值一律保持 None，
        # 不得退化成 0 或空字串——那會讓「上游沒給」與「上游給了 0」共用同一個輸出。
        self.publication_year = publication_year
        # 使用者在佇列當下表達的「這本書要進哪些書單」意圖（FR-20260820_234500 R1/R2）。
        # 指定發生時 `work_id` 通常還是 None（下載完成才產生），所以這裡存的是
        # **意圖**，不是既成事實；真正寫進 DB 由 `_apply_collections()` 負責。
        self.collection_ids: List[str] = list(collection_ids or [])
        # 歸戶結果的**失敗態**專用格。三態必須互斥可辨，不得共用同一個輸出：
        #   collection_ids == []   且 error is None → 使用者根本沒指定（缺席態）
        #   collection_ids != []   且 error is None → 已指定；未完成＝待歸戶，已完成＝歸戶成功
        #   error is not None                      → 已指定但寫入失敗，字串帶「是哪幾個 cid 失敗」
        # 少了這一格，「書單被刪導致寫不進去」會與「使用者沒指定」在 to_dict()、
        # 存檔與 UI 上完全一樣——那正是本 repo 已重複踩過三次的失效類別
        # （mirror-resolver 回 None / extension 三態收斂成一個 timeout /
        #  publication_year 缺值退化成 0）。
        self.collection_sync_error: Optional[str] = None
        self.status = "queued"  # queued, downloading, paused, completed, failed
        self.progress_percent = 0
        self.downloaded_bytes = 0
        self.total_bytes = 0
        self.retry_count = 0
        self.error_message: Optional[str] = None
        self.work_id: Optional[str] = None
        self.created_at = datetime.now(timezone.utc).isoformat()
        self.updated_at = self.created_at

    def to_dict(self) -> Dict[str, Any]:
        return {
            "job_id": self.job_id,
            "md5": self.md5,
            "title": self.title,
            "authors": self.authors,
            "extension": self.extension,
            "publication_year": self.publication_year,
            # 這兩個 key 必須同時出現在 to_dict() 與 _load_jobs_from_disk()。
            # 只寫其一 = 「存了但重啟後消失」，而且不寫往返測試就看不出來
            # （BR-20260820_131500 的 publication_year 是同一條鏈上的前例）。
            "collection_ids": list(self.collection_ids),
            "collection_sync_error": self.collection_sync_error,
            "status": self.status,
            "progress_percent": self.progress_percent,
            "downloaded_bytes": self.downloaded_bytes,
            "total_bytes": self.total_bytes,
            "retry_count": self.retry_count,
            "error_message": self.error_message,
            "work_id": self.work_id,
            "created_at": self.created_at,
            "updated_at": self.updated_at
        }



class DownloadStagingMixin:
    """Local ext4 .part staging paths, legacy adoption, orphan sweep, and EXDEV-safe move."""

    def _get_part_path(self, job: DownloadJob) -> Path:
        """`.part` 斷點檔落點：**本地 ext4 暫存區，不是 NAS**（BR-20260821_040000 機制②）。

        改這一行的理由不是「NFS 比較慢」，而是**下載期間的每一次 64KB 寫入
        都是一次 NFS RPC 往返**：一個 300MB 的檔 = 約 4800 次往返，全部在
        `hard,timeo=600` 的掛載上。NAS 一 stall，專用 `_FILE_IO_LIMITER(4)`
        的 4 個 token 會被 60 秒級地佔住，佇列中的其他下載全部排隊。
        寫本地 ext4 後，NFS 只在**下載完成後的那一次搬移**被碰到——
        把「數千次曝險」壓成「一次曝險」。

        `staging_dir` 的落點選擇與 overlay 陷阱見 `StorageManager.__init__`。
        """
        return self.pipeline.storage.staging_dir / f"{job.job_id}_{job.md5}.part"

    def _legacy_part_path(self, job: DownloadJob) -> Path:
        """舊落點（NAS `raw_dir`）的 `.part` 路徑。

        存在的唯一理由是**遷移期**：本次變更前建立的 `.part` 檔還躺在 NAS 上，
        而 `_load_jobs_from_disk()` 會把 `downloading` 的 job 復原成 `queued`
        重新入列。若只認新落點，那些 job 會從 0 重下，而**舊檔會永遠留在 NAS
        上沒有任何人再引用它**——孤兒檔靜默增生，且「續傳成功」與「整檔重下」
        對使用者共用同一個輸出（都只是進度條動起來）。

        實測本次變更當下 NAS 上 `.part` 檔數為 0（控制組：同目錄 `.pdf` 為 15，
        證明列舉指令有鑑別力），所以這條路徑在本次部署不會被觸發；保留它是為了
        **不依賴「部署當下剛好沒有進行中的下載」這個時機假設**。
        """
        return self.pipeline.storage.raw_dir / f"{job.job_id}_{job.md5}.part"

    @staticmethod
    def _move_across_filesystems(src: Path, dst: Path) -> str:
        """把 `src` 搬到 `dst`，**同檔案系統與跨檔案系統都要能成功**。

        回傳實際走的路徑：`"rename"`（同裝置，一次 `rename(2)`、原子）或
        `"copy"`（跨裝置，copy+unlink、**非原子**）。回字串而非 None，是為了讓
        兩條路徑在測試裡可區分——它們的成本差三個數量級（微秒 vs 數百 MB 的
        整檔複製），共用同一個輸出就無法證明「同裝置時沒有意外走成複製」。

        **為何不直接用 `shutil.move`**：`shutil.move` 在 `dst` 已存在時，
        同裝置走 `os.rename` 會靜默覆蓋，跨裝置則走 `copy2` + `unlink`——
        行為一致，但我們拿不到「走了哪條」。這裡先試 `os.replace`（快路徑），
        只在 `EXDEV` 時才 fallback，**其他 errno 一律往上拋**：權限不足、
        目標目錄不存在、磁碟滿，全都不該被一個無條件的 fallback 吃掉而
        偽裝成「跨裝置」。

        跨裝置路徑刻意先寫到 `dst` 同目錄的 `.tmp_<pid>` 再 `os.replace` 成
        `dst`：整檔複製到 NAS 期間若失敗（NFS stall / 容器被殺），留下的是一個
        `.tmp_` 檔而**不是一個長度不足卻叫做正式檔名的半成品**。後者會被
        `process_file` 當成完整檔案算雜湊入庫——靜默的資料損毀。
        """
        import os as _os
        import shutil as _shutil

        try:
            _os.replace(src, dst)
            return "rename"
        except OSError as e:
            if e.errno != errno.EXDEV:
                raise

        tmp_dst = dst.with_name(dst.name + f".tmp_{_os.getpid()}")
        try:
            _shutil.copyfile(src, tmp_dst)
            _os.replace(tmp_dst, dst)
        except BaseException:
            # 失敗時不留半成品；清理本身失敗不得蓋掉原始例外。
            try:
                tmp_dst.unlink()
            except OSError:
                pass
            raise
        # 來源刪不掉不算搬移失敗（檔案已在 dst），但必須出聲——
        # 否則本地暫存區會靜默累積孤兒檔。
        try:
            src.unlink()
        except OSError as e:
            log.warning(
                "跨檔案系統搬移後來源刪除失敗，本地暫存可能殘留：%s: %s | src=%s",
                type(e).__name__, e, src,
            )
        return "copy"

    def _adopt_legacy_part(self, job: DownloadJob, part_file: Path) -> str:
        """把舊落點（NAS `raw_dir`）的 `.part` 檔認領到本地暫存區。

        回傳實際發生的事，四態刻意分開（不共用同一個輸出）：
          `"none"`      舊檔不存在——絕大多數情況（新流程建立的 job）
          `"adopted"`   真的搬了一個舊檔回來，續傳進度保住
          `"redundant"` 新舊落點都有檔 → 新的優先，舊的刪掉（否則它永遠是孤兒）
          `"failed"`    搬移失敗，舊檔留在 NAS，這次從 0 重下

        `"none"` 與 `"failed"` 若都回同一個值，「本來就沒有舊檔」與
        「有舊檔但搬不動」就不可區分，而後者代表 NAS 上有一個沒人再引用的檔。
        """
        legacy = self._legacy_part_path(job)
        if self._part_size(legacy) < 0:
            return "none"
        if self._part_size(part_file) >= 0:
            # 新落點已有檔（例如遷移後又下載過），舊檔沒有任何人會再讀它。
            self._remove_part_file(legacy)
            return "redundant"
        try:
            self._move_across_filesystems(legacy, part_file)
            log.info("已將舊落點的下載斷點檔認領至本地暫存區：%s -> %s", legacy, part_file)
            return "adopted"
        except OSError as e:
            log.warning(
                "舊落點斷點檔認領失敗，本次將從頭下載（舊檔仍留在 NAS）：%s: %s | legacy=%s",
                type(e).__name__, e, legacy,
            )
            return "failed"

    def sweep_orphan_parts(self) -> Dict[str, int]:
        """清掉暫存區裡**沒有任何 job 引用**的 `.part` 檔。

        為何需要（BR-20260821_040000 的新增代價，dispatcher 明確點名這格）：
        `.part` 檔的清理原本只掛在 `delete_job` / `adelete_job` 上，也就是
        **只有使用者主動刪 job 時才會刪檔**。下列路徑全都留下殘留：

          - `clear_completed()` 直接 `del self.jobs[...]`，不碰檔案
          - 程序被 SIGKILL / 容器重建時，`downloading` 的 job 若沒落盤就消失
          - `_load_jobs_from_disk` 載入失敗（JSON 壞掉）→ 整份 job 清單歸零，
            而檔案還在

        舊流程這些殘留落在 42T 的 NAS 上（23T 可用），新流程落在本地
        530G 上——**同一個既有缺陷，暴露面積變小但後果變嚴重**，所以這次
        必須一起處理，不能沿用「反正 NAS 很大」。

        回傳 `{"scanned": n, "removed": n, "kept": n}` 而非只回刪除數：
        `removed=0` 有兩種意思（沒有孤兒 / 掃不到任何檔），共用一個輸出就無法
        判斷這支掃除到底有沒有在工作。`scanned` 就是那個控制組。
        """
        staging = self.pipeline.storage.staging_dir
        live = {self._get_part_path(j).name for j in self.jobs.values()}
        scanned = removed = kept = 0
        # **為何是 `os.scandir` 而不是 `staging.glob("*.part")`**（實測）：
        # `Path('/nonexistent').glob('*.part')` 回 `[]` 且**不拋任何例外**，
        # 下方的 `except OSError` 分支因而永遠不可達。`os.scandir` 對同一個輸入
        # 拋 `FileNotFoundError(errno=2)`。
        #
        # 這不是潔癖：上方 docstring 說明 `scanned` 是用來區分 `removed=0` 兩種意思的
        # 控制組，而那個控制組只在「列舉失敗真的發得出聲」時才成立。用 `glob` 的話，
        # `scanned=0` 自己又有了兩種意思（真的沒檔 / staging 不見了或不可讀）——
        # **控制組自己也需要控制組**。
        #
        # 「目錄一定存在所以不可達」只在啟動那一瞬間成立：`ensure_directories()` 確實
        # 無條件建了 staging，但 `_ensure_directories_once` 每個 process 只建一次且
        # **刻意不做 `exists()` 複查**（見 `manager.py` 該函式的註解：目錄中途消失應該
        # 大聲失敗，而不是靜默重建）。staging 落在 `/data/db/staging`，而 `/data/db` 是
        # bind-mount：掛載掉了、remount 唯讀、或 `OPENSHELF_STAGING_DIR` 指向不存在的
        # 路徑，都會踩到這條路徑。靜默地回「一切正常，沒有孤兒」而斷點續傳檔正在
        # 無人回收地累積，正是同一個檔案既有設計立場要避免的。
        try:
            with os.scandir(staging) as it:
                entries = [
                    Path(e.path) for e in it
                    if e.is_file() and fnmatch.fnmatch(e.name, "*.part")
                ]
        except OSError as e:
            log.warning(
                "暫存區掃描失敗，孤兒斷點檔未清理：%s: %s | dir=%s",
                type(e).__name__, e, staging,
            )
            return {"scanned": 0, "removed": 0, "kept": 0}

        for entry in entries:
            scanned += 1
            if entry.name in live:
                kept += 1
                continue
            if self._remove_part_file(entry):
                removed += 1
        if removed:
            log.info(
                "已清理暫存區孤兒斷點檔：scanned=%d removed=%d kept=%d | dir=%s",
                scanned, removed, kept, staging,
            )
        return {"scanned": scanned, "removed": removed, "kept": kept}

    @staticmethod
    def _part_size(part_file: Path) -> int:
        """回傳 `.part` 檔目前大小；不存在回 **-1**。

        兩態刻意用不同的值而非都回 0：「檔案不存在」與「檔案存在但是空的」
        在斷點續傳邏輯裡意義不同（前者要從頭下載，後者代表上一次建立了檔但一個
        byte 都沒拿到），共用同一個輸出會讓兩種情境不可區分。

        **一次 `stat(2)` 取代原本的 `exists()` + `stat()`**。原寫法在 NFS 上是
        兩次 RPC 往返，且兩次之間檔案可能被刪（TOCTOU）——直接 stat 並接
        `FileNotFoundError` 兩個問題一起消掉。
        """
        try:
            return part_file.stat().st_size
        except FileNotFoundError:
            return -1

    @staticmethod
    def _remove_part_file(part_file: Path) -> bool:
        """刪除 `.part` 檔，回傳是否真的刪到了一個檔。

        同樣用一次 `unlink(2)` 取代 `exists()` + `unlink()` 兩次 NFS RPC。
        回傳 bool 而非 None，是為了讓「檔本來就不在」與「真的刪了一個數百 MB 的檔」
        可被區分——原寫法的 `except Exception: pass` 把兩者與「權限不足刪不掉」
        三態全部壓成同一個輸出。
        """
        try:
            part_file.unlink()
            return True
        except FileNotFoundError:
            return False
        except OSError as e:
            # 回退行為不變（不阻斷刪 job），但必須出聲：數百 MB 的殘留檔靜默堆在
            # NAS 上是真實成本，而原本的 `except Exception: pass` 永遠不會有人知道。
            log.warning(
                "下載斷點檔刪除失敗，檔案可能殘留於儲存區：%s: %s | file=%s",
                type(e).__name__, e, part_file,
            )
            return False
