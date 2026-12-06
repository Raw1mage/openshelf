import json
import logging
from typing import Any, Dict, List, Optional, Tuple

from app.db.categories import DEFAULT_CATEGORY_TREE

log = logging.getLogger("app.db.dao")


DEFAULT_LIBGEN_MIRRORS: List[Dict[str, Any]] = [
    {
        "url": "https://libgen.li",
        "enabled": True,
        "note": "Libgen.li 系列主要節點",
        "is_default": True,
        "priority": 1,
        "validation_status": "verified",
        "adapter_type": "libgen_li"
    },
    {
        "url": "https://libgen.la",
        "enabled": True,
        "note": "Libgen.li 系列分流節點",
        "is_default": True,
        "priority": 2,
        "validation_status": "verified",
        "adapter_type": "libgen_li"
    },
    # 以下四項實測已死（2026-08-20，見 BR-20260820_111523）。
    # 刻意保留條目而非刪除：使用者在設定頁仍看得到這些網域及其死因，
    # 而不是發現它們無聲無息消失；同時 enabled=False + validation_status="offline"
    # 確保它們不會進入 get_active_libgen_mirror_urls() 的輸出。
    {
        "url": "https://libgen.rocks",
        "enabled": False,
        "note": "已失效：自簽憑證 + Domain Seizure Notice（法院查封，2026-08-20 實測）",
        "is_default": True,
        "priority": 3,
        "validation_status": "offline",
        "adapter_type": "libgen_li"
    },
    {
        "url": "https://libgen.gs",
        "enabled": False,
        "note": "已失效：DNS NXDOMAIN（域名不存在，2026-08-20 實測）",
        "is_default": True,
        "priority": 4,
        "validation_status": "offline",
        "adapter_type": "libgen_li"
    },
    {
        "url": "https://libgen.pm",
        "enabled": False,
        "note": "已失效：DNS NXDOMAIN（域名不存在，2026-08-20 實測）",
        "is_default": True,
        "priority": 5,
        "validation_status": "offline",
        "adapter_type": "libgen_li"
    },
    {
        "url": "https://libgen.is",
        "enabled": True,
        "note": "Libgen.is 傳統經典鏡像（DNS 可解析但 TCP 逾時，存活狀態 UNDECIDABLE）",
        "is_default": True,
        "priority": 6,
        "validation_status": "unverified",
        "adapter_type": "libgen_is"
    },
    {
        "url": "https://libgen.rs",
        "enabled": True,
        "note": "Libgen.rs 官方鏡像（未實測）",
        "is_default": True,
        "priority": 7,
        "validation_status": "unverified",
        "adapter_type": "libgen_is"
    },
    {
        "url": "https://libgen.st",
        "enabled": True,
        "note": "Libgen.st 官方鏡像（未實測）",
        "is_default": True,
        "priority": 8,
        "validation_status": "unverified",
        "adapter_type": "libgen_is"
    },
    {
        "url": "http://library.lol",
        "enabled": False,
        "note": "已失效：HTTP 200 但內容為 Domain Seizure Notice（查封，2026-08-20 實測）",
        "is_default": True,
        "priority": 9,
        "validation_status": "offline",
        "adapter_type": "direct_gateway"
    }
]

# 實測已死的網域（2026-08-20，見 BR-20260820_111523）。
#
# 為何需要這張清單而不是只從 DEFAULT_LIBGEN_MIRRORS 刪掉：
# get_libgen_mirrors() 若讀到 DB 裡已寫入的 libgen_mirrors setting，會原樣回傳
# 那份資料，完全不經過 DEFAULT_LIBGEN_MIRRORS。改常數只能修到「尚未寫入設定」
# 的新安裝；**既存使用者的 DB 裡那四個死鏡像仍標著 verified、仍會被取用**。
# 故在讀取側以黑名單過濾，兩條路徑（常數 / DB）都生效。
#
# 刻意不在讀取時改寫 DB：默默重寫使用者資料是另一種靈異；過濾是可逆的，
# 使用者若確認某網域復活，從這張清單拿掉即可。
KNOWN_DEAD_MIRROR_HOSTS: List[str] = [
    "libgen.rocks",   # 自簽憑證 + <title>Domain Seizure Notice</title>（法院查封）
    "libgen.gs",      # DNS NXDOMAIN
    "libgen.pm",      # DNS NXDOMAIN
    "library.lol",    # HTTP 200 但 body 為 Domain Seizure Notice（查封）
]


def is_known_dead_mirror(url: str) -> bool:
    """判斷一個鏡像 URL 是否屬於實測已死的網域。"""
    low = (url or "").lower()
    return any(host in low for host in KNOWN_DEAD_MIRROR_HOSTS)



class CatalogSettingsMixin:
    """Schema migrations, category seeding, and mirror/system settings persistence."""

    # 對既有資料庫補上的新增欄位（table -> [(column, DDL type/default)]）。
    # schema.sql 走 executescript 無法搭載 ALTER TABLE（第二次啟動會 duplicate column 中斷），
    # 故新增欄位對舊 DB 的補齊在此以 PRAGMA table_info 實測後条件式執行。
    _COLUMN_MIGRATIONS: Dict[str, List[Tuple[str, str]]] = {
        "manifestation": [
            ("torrent_url", "TEXT"),
            ("magnet_uri", "TEXT"),
            ("download_protocol", "TEXT NOT NULL DEFAULT 'http'"),
            ("peers_count", "INTEGER"),
        ],
        "download_job": [
            ("torrent_url", "TEXT"),
            ("magnet_uri", "TEXT"),
            ("download_protocol", "TEXT NOT NULL DEFAULT 'http'"),
            ("peers_count", "INTEGER"),
        ],
        # feature_smart-book-classification：分類 provenance 與可判定狀態。
        #
        # 對既有 DB，work 的預設值刻意是 'pending' 而不是 'classified'：
        # 既存的 42 筆全部由舊 infer_categories_for_work() 產生，其中包含已知
        # 錯誤的 cat_800+cat_850 fallback。把它們標成 classified 等於宣稱那些
        # 錯誤分類可信；標成 pending 才會被回填命令撿起來重判。
        "work": [
            ("classification_state", "TEXT NOT NULL DEFAULT 'pending'"),
            ("classified_at", "TEXT"),
            ("classification_error", "TEXT"),
        ],
        "work_category": [
            ("source", "TEXT NOT NULL DEFAULT 'legacy'"),
            ("model", "TEXT"),
            ("prompt_version", "TEXT"),
            ("assigned_at", "TEXT"),
        ],
        # aggregator_multi-source-provider DD-1/DD-2：identity 從單一 md5 主鍵
        # 重構為 (source, source_native_id) 複合鍵。既有 DB 的 remote_catalog_item
        # 只有 catalog_id/md5/title/...，缺這兩個新欄位；新 DB 已由 schema.sql
        # 隨表建立時一併帶出，這裡的 ALTER 對它們是 no-op（PRAGMA table_info
        # 已含欄位名，迴圈內 continue 跳過）。
        # DD-4 Phase 3：Open Library 橋接欄位。全部可空、無 DEFAULT——
        # 「尚未 enrich」與「enrich 後仍無值」都是 NULL，兩者由
        # `ol_enriched_at` 區分（見 schema.sql 該欄註解）。additive-only：
        # 不動 Phase 1 的 (source, source_native_id) 複合唯一索引，也不改
        # 任何既有欄位語意。
        "remote_catalog_item": [
            ("source", "TEXT NOT NULL DEFAULT 'libgen'"),
            ("source_native_id", "TEXT"),
            ("ol_key", "TEXT"),
            ("isbn", "TEXT"),
            ("oclc", "TEXT"),
            ("lccn", "TEXT"),
            ("gutenberg_id", "TEXT"),
            ("ol_enriched_at", "TEXT"),
            # Phase 4：逐本授權。additive-only，不動 Phase 1 的複合唯一索引。
            ("license_name", "TEXT"),
        ],
    }

    # 依賴新增欄位的索引：必須在 ALTER 補完欄位之後才能建立，
    # 否則對舊 DB 會以 "no such column" 中斷啟動。
    _POST_MIGRATION_INDEXES: List[str] = [
        "CREATE INDEX IF NOT EXISTS idx_manifestation_protocol ON manifestation(download_protocol)",
        "CREATE INDEX IF NOT EXISTS idx_download_job_protocol ON download_job(download_protocol)",
        "CREATE INDEX IF NOT EXISTS idx_work_classification_state ON work(classification_state)",
        "CREATE INDEX IF NOT EXISTS idx_work_category_source ON work_category(source)",
        # DD-1 的複合唯一鍵。放在 _POST_MIGRATION_INDEXES（而非 schema.sql 的
        # CREATE TABLE 內聯 UNIQUE）是刻意的：既有 DB 的 source_native_id 剛由
        # 上面的 ALTER 補上、值還是 NULL，必須先跑過 apply_column_migrations()
        # 內的回填（見下方 _backfill_remote_catalog_identity）才能建這個索引，
        # 否則语意上「複合鍵」會在回填前的短暫窗口內對舊 libgen rows 全部
        # 呈現 NULL，索引本身仍可建立（SQLite UNIQUE 對多筆 NULL 不衝突）但
        # 那正是本次要修的缺陷——不能讓它在還沒回填時就先建好給人一種
        # 「已生效」的錯覺。回填在下方顯式先跑一次。
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_catalog_item_identity "
        "ON remote_catalog_item(source, source_native_id)",
    ]

    def apply_column_migrations(self) -> List[str]:
        """對既有 DB 補上缺少的欄位，回傳實際執行的 ALTER 清單（已是最新則為空）。

        回傳值刻意不是 bool：「無需遷移」與「遷移失敗」不得共用同一個輸出——
        失敗會拋出例外，成功則回傳可檢驗的欄位名清單。
        """
        applied: List[str] = []
        with self.engine.session() as conn:
            for table, columns in self._COLUMN_MIGRATIONS.items():
                table_exists = conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
                    (table,)
                ).fetchone()
                if not table_exists:
                    continue
                existing = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                for col_name, col_ddl in columns:
                    if col_name in existing:
                        continue
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_ddl}")
                    applied.append(f"{table}.{col_name}")

            # DD-1/DD-2 回填：既有 libgen rows 在 ALTER 之後 source_native_id
            # 為 NULL（`source` 欄位有 DEFAULT 'libgen' 故已由 ALTER 補上）。
            # 用既有 md5 回填 source_native_id，不得遺失資料——libgen 本身沒有
            # 別的原生識別碼，md5 就是它的 source_native_id。必須在下方建立
            # 複合唯一索引之前跑完，否則索引會在全 NULL 的窗口期建立，
            # 對「已生效」造成錯覺（見 _POST_MIGRATION_INDEXES 上方注記）。
            remote_catalog_exists = conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'remote_catalog_item'"
            ).fetchone()
            if remote_catalog_exists:
                backfilled = conn.execute(
                    """
                    UPDATE remote_catalog_item
                    SET source_native_id = md5
                    WHERE source_native_id IS NULL AND md5 IS NOT NULL
                    """
                ).rowcount
                if backfilled:
                    applied.append(f"remote_catalog_item.source_native_id(backfilled={backfilled})")

            # 欄位補齊、回填完成後才建立相依索引（IF NOT EXISTS，可重複執行）
            for index_ddl in self._POST_MIGRATION_INDEXES:
                conn.execute(index_ddl)
        return applied

    def seed_categories_if_needed(self) -> None:
        """初次啟動時自動寫入分類樹與預設書單種子資料。"""
        with self.engine.session() as conn:
            # 建立預設分類樹
            count = conn.execute("SELECT COUNT(*) AS c FROM category").fetchone()["c"]
            if count == 0:
                for parent in DEFAULT_CATEGORY_TREE:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO category (category_id, parent_id, name, slug, icon, level, sort_order)
                        VALUES (?, NULL, ?, ?, ?, ?, ?)
                        """,
                        (parent["id"], parent["name"], parent["slug"], parent["icon"], parent["level"], parent["sort_order"])
                    )
                    for child in parent.get("children", []):
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO category (category_id, parent_id, name, slug, icon, level, sort_order)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (child["id"], parent["id"], child["name"], child["slug"], child["icon"], child["level"], child["sort_order"])
                        )

            # 建立預設「⭐ 我的最愛」自訂書單
            col_count = conn.execute("SELECT COUNT(*) AS c FROM collection WHERE is_system = 1").fetchone()["c"]
            if col_count == 0:
                now = self.current_iso()
                conn.execute(
                    """
                    INSERT OR IGNORE INTO collection (collection_id, name, description, icon, is_system, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 1, ?, ?)
                    """,
                    ("col_favorites", "我的最愛", "預設精選書單", "⭐", now, now)
                )

            # 刻意不再於此處對既有 Work 做「自動分類補寫」。
            #
            # 這段原本每次 bootstrap 都跑一次 infer_categories_for_work()，而該函式
            # 的零命中 fallback 會把任何判不出的書塞進 cat_800+cat_850——線上
            # cat_850 的 13 筆全是作業系統與電腦架構書就是這條路徑反覆寫出來的。
            # 移除 fallback 後這段就只剩「用規則補寫」的功能，而那件事現在由
            # script/backfill_classification.py 負責（可 dry-run、可重跑、有 provenance）。
            # 保留一個沉默的自動寫入點只會讓回填結果被下次啟動悄悄覆蓋回去。

    # === 系統設定與自訂 Libgen 鏡像管理 (System Settings & Custom Libgen Mirrors) ===

    def get_setting(self, key: str, default: Optional[str] = None) -> Optional[str]:
        """讀取系統設定值。"""
        with self.engine.session() as conn:
            row = conn.execute("SELECT value FROM system_setting WHERE key = ?", (key,)).fetchone()
            if row:
                return row["value"]
            return default

    def set_setting(self, key: str, value: str) -> None:
        """寫入或更新系統設定值。"""
        now = self.current_iso()
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO system_setting (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (key, value, now)
            )

    def get_libgen_mirrors(self) -> List[Dict[str, Any]]:
        """讀取已設定之 Libgen 鏡像清單（若未設定則回傳預設清單）。"""
        raw = self.get_setting("libgen_mirrors")
        if not raw:
            # 尚未設定：正常初始態，靜默回退。
            return [dict(m) for m in DEFAULT_LIBGEN_MIRRORS]
        try:
            import json
            data = json.loads(raw)
            if isinstance(data, list) and len(data) > 0:
                return data
            # 解析成功但形狀不對（非 list 或空 list）——使用者資料實際存在卻不可用，
            # 與「尚未設定」是完全不同的狀態，不得共用同一個靜默輸出。
            log.warning(
                "libgen_mirrors 設定內容形狀不正確（type=%s len=%s），已回退至預設清單",
                type(data).__name__,
                len(data) if hasattr(data, "__len__") else "n/a",
            )
        except Exception as exc:
            # JSON 損毀：使用者的鏡像設定實際存在但讀不出來。靜默回退會讓
            # 「設定損毀」與「尚未設定」長得一模一樣，兩者都變成「預設清單全開」。
            log.warning(
                "libgen_mirrors 設定解析失敗，已回退至預設清單：%s: %s",
                type(exc).__name__, exc,
            )
        return [dict(m) for m in DEFAULT_LIBGEN_MIRRORS]

    def save_libgen_mirrors(self, mirrors: List[Dict[str, Any]]) -> None:
        """保存 Libgen 鏡像清單。"""
        import json
        self.set_setting("libgen_mirrors", json.dumps(mirrors, ensure_ascii=False))

    def reset_libgen_mirrors(self) -> List[Dict[str, Any]]:
        """重設回預設 Libgen 鏡像清單。"""
        import json
        defaults = [dict(m) for m in DEFAULT_LIBGEN_MIRRORS]
        self.set_setting("libgen_mirrors", json.dumps(defaults, ensure_ascii=False))
        return defaults

    def get_active_libgen_mirror_urls(self, adapter_types: Optional[List[str]] = None) -> List[str]:
        """
        取得「已啟用」且「通過預檢驗證 (verified)」的有效鏡像 URL 陣列，供爬蟲與下載解析器正式呼叫。
        未經驗證或解析不相容 (incompatible_layout) 者將被隔離阻擋。
        """
        mirrors = self.get_libgen_mirrors()
        active = []
        for m in sorted(mirrors, key=lambda x: x.get("priority", 999)):
            if not m.get("enabled", True):
                continue
            # 只有驗證通過者可正式參與
            status = m.get("validation_status", "unverified")
            if status != "verified":
                continue
            if adapter_types and m.get("adapter_type") not in adapter_types:
                continue
            url = m.get("url", "").rstrip("/")
            if not url:
                continue
            # 既存 DB 裡的死鏡像可能仍標著 verified（寫入時它們還活著），
            # 在此過濾才能同時覆蓋常數路徑與 DB 路徑。
            if is_known_dead_mirror(url):
                log.debug("跳過實測已死的鏡像（見 BR-20260820_111523）: %s", url)
                continue
            active.append(url)

        if not active:
            # 安全防線：若無任何通過驗證之鏡像。
            #
            # 此路徑先前回傳「所有 enabled 的預設鏡像」且**完全不看
            # validation_status**，等於繞過驗證閘：「驗證失敗」與「尚未驗證」
            # 共用同一個輸出，而且那個輸出是「全部放行」。改為仍套用
            # verified 與死鏡像過濾，並在真的走到這裡時大聲記錄。
            active = [
                m["url"].rstrip("/")
                for m in DEFAULT_LIBGEN_MIRRORS
                if m.get("enabled", True)
                and m.get("validation_status") == "verified"
                and not is_known_dead_mirror(m.get("url", ""))
            ]
            log.warning(
                "無任何通過驗證的鏡像，已回退至預設清單中已驗證且非已知死亡的鏡像：%s",
                active or "（空，無可用鏡像）",
            )
        return active

