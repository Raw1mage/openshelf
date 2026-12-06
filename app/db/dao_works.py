import json
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from app.classification.rules import RuleClassifier
from app.models.catalog import (
    FileObjectRead,
    IdentifierRead,
    ManifestationRead,
    ReadingProgressUpdate,
    ReadingStateRead,
    WorkCreate,
    WorkDetailRead,
    WorkRead,
)


class CatalogWorksMixin:
    """Works, identifiers, manifestations, file objects, FTS sync, and reading state persistence."""

    @staticmethod
    def generate_id(prefix: str) -> str:
        """產生具前綴的唯一 ID。"""
        return f"{prefix}_{uuid.uuid4().hex[:16]}"

    @staticmethod
    def current_iso() -> str:
        return datetime.now(timezone.utc).isoformat()

    def create_work(self, work_data: WorkCreate, work_id: Optional[str] = None) -> str:
        """建立 Work 紀錄。"""
        wid = work_id or self.generate_id("wk")
        now = self.current_iso()

        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO work (
                    work_id, title, title_provenance, work_type, language,
                    publication_year, authors_display, availability_tier,
                    relevance_authority, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    wid, work_data.title, work_data.title_provenance, work_data.work_type,
                    work_data.language, work_data.publication_year, work_data.authors_display,
                    work_data.availability_tier, 1.0, now, now
                )
            )
            # 初始化 reading_state
            conn.execute(
                """
                INSERT OR IGNORE INTO reading_state (work_id, added_at)
                VALUES (?, ?)
                """,
                (wid, now)
            )
            # 入庫路徑只跑**零網路的規則層**。模型層不得在此呼叫：這條路徑
            # 兩個呼叫端（routes.py:169 的預設 threadpool、download_worker.py:1086 的
            # CapacityLimiter(4)）都是**共用池**，遠端 latency 會外溢到別人身上。
            # 規則零命中時寫 pending，由回填命令消化。詳見
            # app/classification/service.py 末尾的實測註解。
            outcome = RuleClassifier().classify(work_data.title, work_data.authors_display)
            self._write_classification(conn, wid, outcome, now)
        return wid

    def find_work_by_hash(self, hash_val: str) -> Optional[str]:
        """根據 SHA-256 或 MD5 查詢既有之 work_id。"""
        with self.engine.session() as conn:
            row = conn.execute(
                """
                SELECT m.work_id FROM file_object f
                JOIN manifestation m ON f.manifestation_id = m.manifestation_id
                WHERE f.sha256 = ? OR f.md5 = ?
                LIMIT 1
                """,
                (hash_val, hash_val)
            ).fetchone()
            if row:
                return row["work_id"]
            
            # 從 identifier 表查
            row_id = conn.execute(
                """
                SELECT work_id FROM identifier
                WHERE (scheme = 'sha256' OR scheme = 'md5') AND value = ?
                LIMIT 1
                """,
                (hash_val,)
            ).fetchone()
            if row_id:
                return row_id["work_id"]
        return None

    def find_works_by_hashes(self, hash_vals: List[str]) -> Dict[str, str]:
        """批次版 find_work_by_hash：一次查詢取代 N 次往返。

        回傳 {hash_val: work_id}，僅含命中者；未命中的 hash 不會出現在鍵中
        （呼叫端用 .get() 取得 None，語意與逐筆版的 Optional 回傳一致）。

        與逐筆版的等價性由 tests/test_crawler_batch_hash_lookup.py 保證，
        含空清單與全部未命中兩個邊界。
        """
        if not hash_vals:
            return {}

        # 去重但保留原始值（呼叫端傳進來的大小寫由呼叫端負責正規化，
        # 此處不再 lower()，以免與逐筆版產生行為差異）
        uniq = list(dict.fromkeys(hash_vals))
        found: Dict[str, str] = {}

        # SQLite 的變數上限預設 999（新版 32766）。分塊以免筆數成長後炸掉。
        CHUNK = 300
        with self.engine.session() as conn:
            for i in range(0, len(uniq), CHUNK):
                chunk = uniq[i:i + CHUNK]
                marks = ",".join("?" * len(chunk))

                # 第一段：file_object 的 sha256 / md5，對應逐筆版的第一個查詢
                rows = conn.execute(
                    f"""
                    SELECT f.sha256, f.md5, m.work_id FROM file_object f
                    JOIN manifestation m ON f.manifestation_id = m.manifestation_id
                    WHERE f.sha256 IN ({marks}) OR f.md5 IN ({marks})
                    """,
                    chunk + chunk
                ).fetchall()
                for r in rows:
                    for col in ("sha256", "md5"):
                        v = r[col]
                        if v and v in uniq and v not in found:
                            found[v] = r["work_id"]

                # 第二段：identifier 表，對應逐筆版的 fallback 查詢。
                # 逐筆版只在第一段未命中時才查，故此處僅補未命中者。
                missing = [h for h in chunk if h not in found]
                if missing:
                    marks2 = ",".join("?" * len(missing))
                    rows_id = conn.execute(
                        f"""
                        SELECT value, work_id FROM identifier
                        WHERE (scheme = 'sha256' OR scheme = 'md5')
                          AND value IN ({marks2})
                        """,
                        missing
                    ).fetchall()
                    for r in rows_id:
                        if r["value"] not in found:
                            found[r["value"]] = r["work_id"]

        return found

    def add_identifier(self, work_id: str, scheme: str, value: str, confidence: str = "asserted") -> None:
        """新增識別碼（如 MD5, ISBN, DOI）。"""
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO identifier (work_id, scheme, value, confidence)
                VALUES (?, ?, ?, ?)
                """,
                (work_id, scheme.lower(), value.strip(), confidence)
            )

    def add_manifestation(
        self,
        work_id: str,
        format_type: str = "unknown",
        version: str = "unknown",
        origin: str = "local",
        external_url: Optional[str] = None,
        torrent_url: Optional[str] = None,
        magnet_uri: Optional[str] = None,
        download_protocol: str = "http",
        peers_count: Optional[int] = None
    ) -> str:
        """新增 Manifestation 實體（含 Torrent / Magnet 來源屬性）。"""
        mid = self.generate_id("mf")
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO manifestation (
                    manifestation_id, work_id, version, format, origin, is_retrievable, external_url,
                    torrent_url, magnet_uri, download_protocol, peers_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    mid, work_id, version, format_type, origin, 1, external_url,
                    torrent_url, magnet_uri, download_protocol or "http", peers_count
                )
            )
        return mid

    def update_manifestation_torrent_source(
        self,
        manifestation_id: str,
        torrent_url: Optional[str] = None,
        magnet_uri: Optional[str] = None,
        download_protocol: Optional[str] = None,
        peers_count: Optional[int] = None
    ) -> bool:
        """回寫已知 Manifestation 之 Torrent / Magnet 來源（僅更新非 None 欄位）。"""
        fields = {
            "torrent_url": torrent_url,
            "magnet_uri": magnet_uri,
            "download_protocol": download_protocol,
            "peers_count": peers_count,
        }
        updates = {k: v for k, v in fields.items() if v is not None}
        if not updates:
            return False
        set_sql = ", ".join(f"{k} = ?" for k in updates)
        with self.engine.session() as conn:
            cur = conn.execute(
                f"UPDATE manifestation SET {set_sql} WHERE manifestation_id = ?",
                list(updates.values()) + [manifestation_id]
            )
            return cur.rowcount > 0

    def get_torrent_sources_for_work(self, work_id: str) -> List[Dict[str, Any]]:
        """取出某 Work 底下具備 Torrent 或 Magnet 來源的 Manifestation。"""
        with self.engine.session() as conn:
            rows = conn.execute(
                """
                SELECT manifestation_id, work_id, format, torrent_url, magnet_uri,
                       download_protocol, peers_count
                FROM manifestation
                WHERE work_id = ?
                  AND (torrent_url IS NOT NULL OR magnet_uri IS NOT NULL)
                """,
                (work_id,)
            ).fetchall()
            return [dict(r) for r in rows]

    def add_file_object(
        self,
        manifestation_id: str,
        role: str,
        local_path: str,
        sha256: str,
        size_bytes: int,
        md5: Optional[str] = None,
        produced_by: Optional[str] = None
    ) -> str:
        """新增實體檔案紀錄。"""
        fid = self.generate_id("fo")
        now = self.current_iso()
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO file_object (
                    file_id, manifestation_id, role, local_path, sha256, md5,
                    size_bytes, produced_by, produced_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (fid, manifestation_id, role, local_path, sha256, md5, size_bytes, produced_by, now)
            )
        return fid

    def update_work_tier(self, work_id: str, tier: int) -> None:
        """更新可用等級 (0=本地已解析, 1=本地未解析, etc.)。"""
        with self.engine.session() as conn:
            conn.execute(
                "UPDATE work SET availability_tier = ?, updated_at = ? WHERE work_id = ?",
                (tier, self.current_iso(), work_id)
            )

    def update_fts_index(self, work_id: str, title: str, authors: Optional[str], content: str) -> None:
        """更新或新增 FTS5 全文索引。"""
        with self.engine.session() as conn:
            # 刪除舊索引
            conn.execute("DELETE FROM work_fts WHERE work_id = ?", (work_id,))
            # 插入新索引
            conn.execute(
                "INSERT INTO work_fts (work_id, title, authors_display, content) VALUES (?, ?, ?, ?)",
                (work_id, title or "", authors or "", content or "")
            )

    def get_work_detail(self, work_id: str) -> Optional[WorkDetailRead]:
        """取得單一 Work 之完整巢狀元資料。"""
        with self.engine.session() as conn:
            w_row = conn.execute("SELECT * FROM work WHERE work_id = ?", (work_id,)).fetchone()
            if not w_row:
                return None

            # 取得 identifiers
            id_rows = conn.execute("SELECT * FROM identifier WHERE work_id = ?", (work_id,)).fetchall()
            identifiers = [IdentifierRead(**dict(r)) for r in id_rows]

            # 取得 manifestations 及 files
            mf_rows = conn.execute("SELECT * FROM manifestation WHERE work_id = ?", (work_id,)).fetchall()
            manifestations = []
            for mf_row in mf_rows:
                mf_id = mf_row["manifestation_id"]
                file_rows = conn.execute("SELECT * FROM file_object WHERE manifestation_id = ?", (mf_id,)).fetchall()
                files = [FileObjectRead(**dict(fr)) for fr in file_rows]
                mf_dict = dict(mf_row)
                mf_dict["files"] = files
                manifestations.append(ManifestationRead(**mf_dict))

            # 取得 reading_state
            rs_row = conn.execute("SELECT * FROM reading_state WHERE work_id = ?", (work_id,)).fetchone()
            reading_state = ReadingStateRead(**dict(rs_row)) if rs_row else None

            w_dict = dict(w_row)
            w_dict["identifiers"] = identifiers
            w_dict["manifestations"] = manifestations
            w_dict["reading_state"] = reading_state

            return WorkDetailRead(**w_dict)

    def update_reading_progress(self, work_id: str, progress: ReadingProgressUpdate) -> None:
        """更新閱讀進度。"""
        now = self.current_iso()
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO reading_state (
                    work_id, progress_ratio, last_page, total_pages, last_opened_at, added_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(work_id) DO UPDATE SET
                    progress_ratio = excluded.progress_ratio,
                    last_page = excluded.last_page,
                    total_pages = excluded.total_pages,
                    last_opened_at = excluded.last_opened_at
                """,
                (work_id, progress.progress_ratio, progress.last_page, progress.total_pages, now, now)
            )

