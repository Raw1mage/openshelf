import asyncio
import logging
import os
import re
from datetime import datetime, timezone

import httpx

from app.crawler.download_staging import DownloadJob, _run_file_io

log = logging.getLogger("app.crawler.download_worker")


class DownloadExecutorMixin:
    """Queue consumer loop, HTTP Range resume downloader, and ingestion pipeline handoff."""

    async def _run_single_job(self, job: DownloadJob):
        """直接執行單一任務下載與入庫。"""
        try:
            await self._execute_download_with_resume(job)
        except asyncio.CancelledError:
            # 整個 worker 收攤時取消必須穿透（見 stop() 的說明）。
            if self._stopping:
                self._mark_interrupted_by_shutdown(job)
                raise
            if job.job_id in self.jobs and job.status != "paused":
                job.status = "paused"
                job.error_message = "已暫停"
        except Exception as e:
            job.status = "failed"
            job.error_message = str(e)
            job.updated_at = datetime.now(timezone.utc).isoformat()
        finally:
            self._active_tasks.pop(job.job_id, None)
            self._save_jobs_to_disk()

    def _mark_interrupted_by_shutdown(self, job: DownloadJob):
        """worker 收攤時，把進行中的 job 落盤成可辨識的中斷態。

        不用 `paused`：那是「使用者按了暫停」的語意，重啟後不會自動繼續。
        回 `queued` 才能讓 `_load_jobs_from_disk()` 在下次啟動時重新入列（:135）。
        兩者共用 `paused` 的話，「使用者暫停的」與「被關機掉的」會共用同一個輸出。
        """
        if job.job_id not in self.jobs:
            return
        if job.status in ("completed", "failed", "paused"):
            return
        job.status = "queued"
        job.error_message = "服務關閉中斷，將於下次啟動自動繼續"
        job.updated_at = datetime.now(timezone.utc).isoformat()


    async def _process_queue(self):
        """依序取出佇列中的任務執行下載與落地。"""
        while not self._stopping:
            job = await self.queue.get()
            if job.status == "paused" or job.job_id not in self.jobs:
                self.queue.task_done()
                continue

            current_task = asyncio.current_task()
            self._active_tasks[job.job_id] = current_task

            try:
                await self._execute_download_with_resume(job)
            except asyncio.CancelledError:
                # 兩種取消共用這個型別，必須靠 `_stopping` 區分（BR-20260820_230000）：
                #   - stop() 收攤整個 worker → re-raise，讓取消穿透、結束 while 迴圈
                #   - pause_job / delete_job 取消單一 job → 吞掉，迴圈繼續跑
                # 拿掉這個分支（一律吞）迴圈就關不掉；拿掉否定分支（一律穿透）pause 會
                # 讓整個背景迴圈陪葬。兩個方向都有測試鎖住。
                # 收尾（pop / 存檔 / task_done）一律留給下面的 finally，這裡只標狀態後
                # re-raise——在這裡重複做一次會讓 `queue.task_done()` 被呼叫兩次而
                # 拋 ValueError，把乾淨的關閉變成噪音。
                if self._stopping:
                    self._mark_interrupted_by_shutdown(job)
                    raise
                # 任務被手動暫停或刪除
                if job.job_id in self.jobs and job.status != "paused":
                    job.status = "paused"
                    job.error_message = "已暫停"
            except Exception as e:
                job.status = "failed"
                job.error_message = str(e)
                job.updated_at = datetime.now(timezone.utc).isoformat()
            finally:
                self._active_tasks.pop(job.job_id, None)
                self._save_jobs_to_disk()
                self.queue.task_done()

    async def _execute_download_with_resume(self, job: DownloadJob):
        """具備斷點續傳 (HTTP Range) 與指數退避重試的穩健下載器。"""
        job.status = "downloading"
        job.updated_at = datetime.now(timezone.utc).isoformat()

        part_file = self._get_part_path(job)
        # 遷移期認領：本次變更前留在 NAS 的 `.part` 檔搬回本地暫存區，
        # 續傳進度才不會被靜默丟棄（見 `_legacy_part_path`）。
        await _run_file_io(self._adopt_legacy_part, job, part_file)
        max_attempts = 6
        last_error = None

        for attempt in range(max_attempts):
            if job.status == "paused" or job.job_id not in self.jobs:
                return

            job.retry_count = attempt
            if attempt > 0:
                backoff_sec = min(2 ** (attempt - 1), 6)
                job.error_message = f"連線中斷，正在自動斷點續傳 (重試 {attempt}/{max_attempts})..."
                job.updated_at = datetime.now(timezone.utc).isoformat()
                await asyncio.sleep(backoff_sec)

            # 1. 解析可用直鏈
            try:
                direct_url = await self.resolver.resolve_download_url(job.md5, job.mirror_links)
            except Exception as e:
                last_error = e
                continue

            if not direct_url:
                last_error = RuntimeError("無法從可用鏡像節點取得有效直鏈下載 URL")
                continue

            # 2. 構建續傳請求標頭 (攜帶 Referer 與 Range)
            headers = {
                "User-Agent": self.resolver.USER_AGENT,
                "Referer": f"https://libgen.li/ads.php?md5={job.md5}",
                "Accept": "*/*"
            }
            # 一次 stat(2) 完成「在不在 + 多大」，並且移出 loop——原寫法是
            # `exists()` + `stat()` 兩次 NFS RPC 往返，都在 event loop 執行緒上。
            part_size = await _run_file_io(self._part_size, part_file)
            start_byte = part_size if part_size > 0 else 0
            if start_byte > 0:
                headers["Range"] = f"bytes={start_byte}-"

            try:
                # TLS 驗證維持開啟：這是真正落檔到使用者硬碟的那條連線。
                # 關閉驗證等於讓中間人決定使用者實際收到的位元組。
                async with httpx.AsyncClient(headers=headers, timeout=60.0, follow_redirects=True) as client:
                    async with client.stream("GET", direct_url) as resp:
                        if resp.status_code in (503, 429, 502, 504):
                            last_error = RuntimeError(f"鏡像節點繁忙回應 HTTP {resp.status_code}")
                            continue

                        if resp.status_code == 416:
                            # 416 Range Not Satisfiable: 檔案已經下載完整
                            if await _run_file_io(self._part_size, part_file) > 0:
                                break
                            else:
                                start_byte = 0
                                continue

                        if resp.status_code not in (200, 206):
                            last_error = RuntimeError(f"鏡像伺服器回應異常 HTTP {resp.status_code}")
                            continue

                        # 若伺服器回傳 200 (不支援 Range 續傳)，重置檔案
                        mode = "wb"
                        if resp.status_code == 206 and start_byte > 0:
                            mode = "ab"
                            content_range = resp.headers.get("content-range", "")
                            range_match = re.search(r"/(\d+)", content_range)
                            if range_match:
                                job.total_bytes = int(range_match.group(1))
                        else:
                            start_byte = 0
                            c_len = resp.headers.get("content-length")
                            if c_len and c_len.isdigit():
                                job.total_bytes = int(c_len)

                        downloaded = start_byte
                        # 開檔、每一次寫入、關檔全部走專用執行緒頃額（E 節主體）。
                        #
                        # 刻意保持**逐 chunk** 進出執行緒，而不是把整段下載包進去：
                        # 後者會讓一個數分鐘的下載**長期佔住一個 token**，把「阻塞 loop」
                        # 換成「阻塞執行緒池」——那只是把問題搬家。逐 chunk 時每次只持有
                        # 一次 64KB 寫入的時間，多個下載可以在 4 個 token 上交錯進行。
                        # 代價是每 64KB 一次執行緒往返（~數十微秒），遠小於 NFS 寫入本身。
                        f = await _run_file_io(open, part_file, mode)
                        try:
                            async for chunk in resp.aiter_bytes(chunk_size=65536):
                                if job.status == "paused" or job.job_id not in self.jobs:
                                    return
                                await _run_file_io(f.write, chunk)
                                downloaded += len(chunk)
                                job.downloaded_bytes = downloaded
                                if job.total_bytes > 0:
                                    job.progress_percent = int((downloaded / job.total_bytes) * 100)
                                job.updated_at = datetime.now(timezone.utc).isoformat()
                        finally:
                            # 不論正常結束、`return`（暫停/刪除）還是例外，檔案都必須關。
                            # 這重現了原本 `with open(...)` 的保證；拿掉就會在暫停路徑上漏 fd。
                            await _run_file_io(f.close)

                        # 下載完成
                        break
            except asyncio.CancelledError:
                raise
            except Exception as e:
                last_error = e
                continue
        else:
            raise last_error or RuntimeError("下載超過重試上限")

        # 同樣一次 stat(2)：-1（不存在）與 0（存在但空）兩態在這裡的處置相同，
        # 但 `_part_size` 仍把它們分開回傳，因為斷點續傳那邊需要區分。
        if await _run_file_io(self._part_size, part_file) <= 0:
            raise RuntimeError("下載檔案為空")

        # 3. 落地本地與觸發 IngestionPipeline
        filename = f"{job.title}.{job.extension}"
        final_dest = self.pipeline.storage.get_raw_path(job.md5, job.extension)

        # 移動暫存檔為正式原檔。**這是本次流程唯一碰到 NAS 的寫入**
        # （BR-20260821_040000 機制②）：`.part` 全程寫在本地 ext4，
        # 只有校驗通過（上面 `_part_size > 0`）之後才搬上 NAS。
        #
        # ⚠ 原註解說「`Path.replace` 會退化成整檔複製」是**錯的**，實測推翻：
        #
        #     T1 本地ext4 -> NAS nfs4  Path.replace  -> OSError errno=18 (EXDEV)
        #                                               src 仍在、dst 未建立
        #     C1 同一檔案系統內          Path.replace  -> 成功（控制組，證明測法有效）
        #     T2 本地ext4 -> NAS nfs4  shutil.move   -> 成功，dst_size 相符
        #     T3 dst 已存在時 shutil.move            -> 成功覆蓋
        #     C2 同檔案系統 os.replace 覆蓋既有       -> 成功（控制組）
        #
        # `os.replace` 跨裝置是**直接失敗**，不是降級成 copy；會 fallback 成
        # copy+unlink 的是 `shutil.move`。兩者差別在這裡是致命的：照原說法實作，
        # 每一個下載都會在最後一步拋 EXDEV 而整個 job 失敗。
        await _run_file_io(self._move_across_filesystems, part_file, final_dest)

        metadata_override = {
            "title": job.title,
            "authors_display": job.authors or "未知作者",
            "publication_year": job.publication_year
        }
        # 本檔單次阻塞最久的一格：`process_file` 同步做完 compute_file_hashes（全檔讀 NFS）
        # → PDFExtractor.extract / OCR（CPU-bound 數十秒）→ convert_to_pdf 寫 NFS
        # → save_parsed_markdown 寫 NFS → 9 次 SQLite 寫。全程在 event loop 執行緒上。
        res = await _run_file_io(self.pipeline.process_file, final_dest, metadata_override)
        job.work_id = res["work_id"]
        job.status = "completed"
        job.progress_percent = 100
        job.error_message = None
        job.updated_at = datetime.now(timezone.utc).isoformat()

        # 落地後自動歸戶（FR-20260820_234500 R3）。
        # AC6（下載失敗的 job 不得產生任何書單寫入）由**控制流**保證而非由 if 保證：
        # 上面任何一步失敗都會 raise，執行根本走不到這一行。用 `if job.status == "failed"`
        # 去擋是比較弱的寫法——那要求失敗路徑一定有人記得把狀態標對。
        self._apply_collections(job)
