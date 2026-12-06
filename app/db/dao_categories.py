import sqlite3
import time
from typing import Any, Dict, List, Optional, Set, Tuple

from app.classification.result import ClassificationOutcome, ClassificationSource, ClassificationState
from app.classification.rules import RuleClassifier
from app.classification.taxonomy import parent_of
from app.models.catalog import CategoryRead, CategoryTreeNode, SearchResultItem


class CatalogCategoriesMixin:
    """Category tree rollups, classification writes, and category work queries."""

    # === 多階層分類體系與線上書攤 (Category & Shelf) DAO 實作 ===

    # 三條讀路徑（樹統計 / 分類詳情 / 架位查詢）共用的「可信分類」子查詢。
    #
    # 為何必須只有一份：三條各自寫一次 WHERE 就是三份會漂移的副本，而漂移的
    # 症狀是「書架上看得到這本、分類徽章的數字卻不算它」——只有使用者會發現。
    #
    # 判準：一個 work_category 列只有在下列任一成立時才對使用者可見——
    #   1. 該 Work 的 classification_state = 'classified'：自動分類已判定且可信。
    #      回填前的 legacy 列全部是 'pending'，於是那些被舊 fallback 塞進 cat_850
    #      的作業系統書**從一開始就不出現在書攤上**，而不是等回填跑完才消失。
    #   2. 該列 source = 'manual'：使用者手動指定的分類永遠可見，與自動狀態無關。
    #
    # 帶兩個 ? 參數，依序為 (CLASSIFIED, MANUAL)。
    _VISIBLE_WORK_CATEGORY_SQL = """
        SELECT wc.work_id AS work_id, wc.category_id AS category_id
        FROM work_category wc
        JOIN work w_cls ON w_cls.work_id = wc.work_id
        WHERE w_cls.classification_state = ? OR wc.source = ?
    """

    @property
    def _visible_params(self) -> Tuple[str, str]:
        return (ClassificationState.CLASSIFIED, ClassificationSource.MANUAL)

    def get_category_tree(self) -> List[CategoryTreeNode]:
        """取得多階層分類樹結構與各節點藏書數量。

        每一層的 works_count 都是該子樹的 **DISTINCT work_id** 數，不是子節點
        計數的加總。同一本書命中兩個 sibling 葉節點（例：既是 cat_471 也是
        cat_472）時，加總會把它算兩次，使父分類徽章大於點進去實際看到的本數。
        """
        with self.engine.session() as conn:
            cat_rows = conn.execute(
                "SELECT * FROM category ORDER BY level ASC, sort_order ASC"
            ).fetchall()
            visible_rows = conn.execute(
                f"""
                SELECT vwc.category_id,
                       COALESCE('md5:' || lower(i.value), 'local:' || vwc.work_id) AS identity
                FROM ({self._VISIBLE_WORK_CATEGORY_SQL}) vwc
                LEFT JOIN identifier i
                  ON i.work_id = vwc.work_id AND i.scheme = 'md5'
                """,
                self._visible_params,
            ).fetchall()
            # identity 回退鏈（DD-1/DD-2，aggregator_multi-source-provider）：
            # 優先用 md5 與本地 work 對齊（既有行為）；md5=NULL 的非 libgen
            # item 回退到 catalog_id（(source, source_native_id) 複合鍵映射出的
            # 穩定唯一值）。若仍用 'md5:' || lower(NULL) 會讓所有非 libgen
            # item 共享同一個 NULL identity，在 direct set 裡被合併成一筆，使
            # works_count 靜默失真——這正是本次要修的缺席態。
            remote_rows = conn.execute(
                """
                SELECT rcc.category_id,
                       COALESCE('md5:' || lower(rci.md5), 'rc:' || rci.catalog_id) AS identity
                FROM remote_catalog_category rcc
                JOIN remote_catalog_item rci ON rci.catalog_id = rcc.catalog_id
                """
            ).fetchall()

        direct: Dict[str, Set[str]] = {}
        for r in [*visible_rows, *remote_rows]:
            direct.setdefault(r["category_id"], set()).add(r["identity"])

        node_map: Dict[str, CategoryTreeNode] = {}
        roots: List[CategoryTreeNode] = []

        for r in cat_rows:
            r_dict = dict(r)
            node = CategoryTreeNode(
                category_id=r_dict["category_id"],
                parent_id=r_dict["parent_id"],
                name=r_dict["name"],
                slug=r_dict["slug"],
                icon=r_dict["icon"],
                level=r_dict["level"],
                sort_order=r_dict["sort_order"],
                works_count=0,
                children=[]
            )
            node_map[node.category_id] = node

        for node in node_map.values():
            if node.parent_id and node.parent_id in node_map:
                node_map[node.parent_id].children.append(node)
            elif not node.parent_id:
                roots.append(node)

        for root in roots:
            self._rollup_distinct_works(root, direct)

        return roots

    def _rollup_distinct_works(
        self, node: CategoryTreeNode, direct: Dict[str, Set[str]]
    ) -> Set[str]:
        """自底向上求子樹的 work_id 聯集，把基數寫回節點。

        回傳集合而非數字，是因為「父的本數」不是「子的本數之和」——
        必須先聯集再取基數，否則跨 sibling 的重複會被算兩次。
        """
        works: Set[str] = set(direct.get(node.category_id, ()))
        for child in node.children:
            works |= self._rollup_distinct_works(child, direct)
        node.works_count = len(works)
        return works

    def _category_scope_ids(self, conn: sqlite3.Connection, category_id: str) -> List[str]:
        """取得自身與完整子樹，供列表與 distinct union 統計共用。"""
        rows = conn.execute(
            """
            WITH RECURSIVE subtree(category_id) AS (
                SELECT category_id FROM category WHERE category_id = ?
                UNION ALL
                SELECT c.category_id FROM category c
                JOIN subtree s ON c.parent_id = s.category_id
            )
            SELECT category_id FROM subtree
            """,
            (category_id,),
        ).fetchall()
        return [row["category_id"] for row in rows]

    def get_category(self, category_id: str) -> Optional[CategoryRead]:
        """取得單一分類節點（works_count 與架位查詢同範圍、同可信判準）。"""
        with self.engine.session() as conn:
            row = conn.execute(
                "SELECT * FROM category WHERE category_id = ?", (category_id,)
            ).fetchone()
            if not row:
                return None

            cat_ids = self._category_scope_ids(conn, category_id)
            placeholders = ",".join("?" for _ in cat_ids)
            count_row = conn.execute(
                f"""
                SELECT COUNT(DISTINCT identity) AS works_count FROM (
                    SELECT COALESCE('md5:' || lower(i.value), 'local:' || vwc.work_id) AS identity
                    FROM ({self._VISIBLE_WORK_CATEGORY_SQL}) vwc
                    LEFT JOIN identifier i ON i.work_id = vwc.work_id AND i.scheme = 'md5'
                    WHERE vwc.category_id IN ({placeholders})
                    UNION
                    SELECT COALESCE('md5:' || lower(rci.md5), 'rc:' || rci.catalog_id) AS identity
                    FROM remote_catalog_category rcc
                    JOIN remote_catalog_item rci ON rci.catalog_id = rcc.catalog_id
                    WHERE rcc.category_id IN ({placeholders})
                )
                """,
                tuple(self._visible_params) + tuple(cat_ids) + tuple(cat_ids),
            ).fetchone()

            data = dict(row)
            data["works_count"] = count_row["works_count"]
            return CategoryRead(**data)

    # === 智慧分類 provenance 與狀態 (Classification) ===

    def _write_classification(
        self,
        conn: sqlite3.Connection,
        work_id: str,
        outcome: ClassificationOutcome,
        now: Optional[str] = None,
    ) -> None:
        """在**已開啟的交易內**原子替換某 Work 的自動分類與狀態。

        「原子」在此有具體所指：刪除舊的自動分類（source in rule/llm/legacy）
        與寫入新分類、更新狀態三者同屬一個 transaction。分開做會出現一個中間
        態——舊分類已刪、新分類未寫——那一瞬間書會從架上消失。

        失敗態（error/disabled）**不動既有分類**：保留原資料供重試，只更新
        狀態欄。這是刻意的：把已知可能正確的 rule 分類因為一次網路逾時就清掉，
        等於用「判不出」覆蓋「判得出」。

        **manual 列完全不受本方法影響**：既不被 DELETE、也不被 UPSERT 改寫。
        自動分類器對使用者手動指定的分類沒有寫入權——否則回填一次就静默
        吃掉人工修正，而且沒有任何輸出會顯示這件事發生過。
        """
        now = now or self.current_iso()

        conn.execute(
            "UPDATE work SET classification_state = ?, classification_error = ?, "
            "classified_at = ?, updated_at = ? WHERE work_id = ?",
            (
                outcome.state,
                outcome.error,
                now if outcome.is_classified else None,
                now,
                work_id,
            ),
        )

        if outcome.state in (ClassificationState.ERROR, ClassificationState.DISABLED):
            return

        # classified / unclassified / pending 都代表「這次判定有結論」，
        # 舊的自動分類一律讓位。unclassified 與 pending 的結論就是「沒有分類」。
        # 只刪 AUTOMATIC（rule/llm/legacy）；manual 不在列。
        auto_marks = ",".join("?" * len(ClassificationSource.AUTOMATIC))
        conn.execute(
            f"DELETE FROM work_category WHERE work_id = ? AND source IN ({auto_marks})",
            (work_id,) + tuple(ClassificationSource.AUTOMATIC),
        )

        if not outcome.is_classified:
            return

        # 葉節點 + 其父節點都寫入。
        #
        # 為何不是「只寫葉節點」（推翻 design.md 的葉節點-only 契約）：
        # `get_category()` (:800) 的 works_count 只 COUNT 自身 category_id、不含
        # 子代，而該值經 CategoryWorksResponse.category 回給前端。只寫葉節點會
        # 讓所有父分類的計數變 0。父 row 的 source 沿用同一個 provenance，
        # 故回填時一併被上面的 DELETE 清掉，不會殘留。
        rows = []
        for cid in outcome.category_ids:
            rows.append(cid)
            parent = parent_of(cid)
            if parent != cid:
                rows.append(parent)

        for cid in dict.fromkeys(rows):
            # UPSERT 的 DO UPDATE 帶 WHERE：只有衝突列本身是自動來源時才改寫。
            #
            # 上面的 DELETE 已清掉所有自動列，所以這裡還會衝突的只剩一種可能：
            # 同一個 (work_id, category_id) 上存在 manual 列。若沒有 WHERE，這行會
            # 把使用者手動指定的 source 改成 rule/llm，provenance 就消失了。
            # 衝突且為 manual 時這行退化成 no-op，manual 列原封不動保留。
            auto_marks_upsert = ",".join("?" * len(ClassificationSource.AUTOMATIC))
            conn.execute(
                f"""
                INSERT INTO work_category
                    (work_id, category_id, confidence, source, model, prompt_version, assigned_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(work_id, category_id) DO UPDATE SET
                    confidence = excluded.confidence,
                    source = excluded.source,
                    model = excluded.model,
                    prompt_version = excluded.prompt_version,
                    assigned_at = excluded.assigned_at
                WHERE work_category.source IN ({auto_marks_upsert})
                """,
                (
                    work_id, cid, outcome.confidence, outcome.source,
                    outcome.model, outcome.prompt_version, now,
                ) + tuple(ClassificationSource.AUTOMATIC),
            )

    def apply_classification(self, work_id: str, outcome: ClassificationOutcome) -> None:
        """對單一 Work 套用分類結果（自帶短 transaction）。"""
        with self.engine.session() as conn:
            self._write_classification(conn, work_id, outcome)

    def get_work_classification_input(self, work_id: str) -> Optional[Dict[str, Any]]:
        """取出分類器需要的欄位。找不到回 None（呼叫端負責分辨）。"""
        with self.engine.session() as conn:
            row = conn.execute(
                "SELECT work_id, title, authors_display, language, work_type, "
                "classification_state FROM work WHERE work_id = ?",
                (work_id,),
            ).fetchone()
            return dict(row) if row else None

    # 回填的預設候選：**所有非 classified 的狀態**。
    #
    # unclassified / disabled 也在內（使用者裁決）：它們代表「用當時的 API 設定
    # 與當時的模型判不出」，而那兩者都會變——補上 API key、換更強的模型之後，
    # 這些書必須能被重試。把它們排除在預設之外，等於讓一次暫時性的環境缺陷
    # 變成永久判決，而且使用者從介面上看不出還有這批書可救。
    DEFAULT_BACKFILL_STATES: Tuple[str, ...] = tuple(
        s for s in ClassificationState.ALL if s != ClassificationState.CLASSIFIED
    )

    def list_works_for_classification(
        self, states: Optional[List[str]] = None, limit: Optional[int] = None
    ) -> List[Dict[str, Any]]:
        """列出待分類的 Work。預設抓**所有非 classified**的狀態。

        已 classified 的不入選（幂等）；其餘四種狀態都是「還沒有可信分類」，
        都應在環境改善後可重試。
        """
        states = list(states) if states else list(self.DEFAULT_BACKFILL_STATES)
        marks = ",".join("?" * len(states))
        sql = (
            "SELECT work_id, title, authors_display, language, work_type, "
            f"classification_state FROM work WHERE classification_state IN ({marks}) "
            "ORDER BY created_at ASC"
        )
        params: List[Any] = list(states)
        if limit is not None:
            sql += " LIMIT ?"
            params.append(limit)
        with self.engine.session() as conn:
            return [dict(r) for r in conn.execute(sql, tuple(params)).fetchall()]

    def get_classification_stats(self) -> Dict[str, int]:
        """各 classification_state 的筆數。零筆的狀態也會出現（值為 0）。

        缺席的 key 與 0 不得共用同一個輸出：呼叫端要能分辨「這個狀態沒有書」
        與「這個狀態名打錯了」。
        """
        stats = {s: 0 for s in ClassificationState.ALL}
        with self.engine.session() as conn:
            for r in conn.execute(
                "SELECT classification_state AS s, COUNT(*) AS c FROM work GROUP BY 1"
            ).fetchall():
                stats[r["s"]] = r["c"]
        return stats

    def get_work_categories_detail(self, work_id: str) -> List[Dict[str, Any]]:
        """某 Work 的所有分類關聯（含 provenance），供稽核與測試使用。"""
        with self.engine.session() as conn:
            rows = conn.execute(
                "SELECT category_id, confidence, source, model, prompt_version, assigned_at "
                "FROM work_category WHERE work_id = ? ORDER BY category_id",
                (work_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_category_works(
        self,
        category_id: str,
        page: int = 1,
        page_size: int = 20
    ) -> Tuple[int, List[SearchResultItem]]:
        """取得特定分類架位（含其子分類）下的所有藏書。

        只回傳**可信分類**（見 `_VISIBLE_WORK_CATEGORY_SQL`）：回填前那些被舊
        fallback 塞進 cat_850 的作業系統書不得出現在書攤上。與 `get_category`
        的徽章數字共用同一個判準與同一個範圍，否則徽章寫 1、點進去是空的。
        """
        with self.engine.session() as conn:
            cat_ids = self._category_scope_ids(conn, category_id)
            placeholders = ",".join("?" for _ in cat_ids)
            visible_params = tuple(self._visible_params)

            # 計算總數
            count_sql = f"""
                SELECT COUNT(DISTINCT vwc.work_id) AS total
                FROM ({self._VISIBLE_WORK_CATEGORY_SQL}) vwc
                WHERE vwc.category_id IN ({placeholders})
            """
            total = conn.execute(
                count_sql, visible_params + tuple(cat_ids)
            ).fetchone()["total"]

            # 分頁查詢
            offset = (page - 1) * page_size
            query_sql = f"""
                SELECT DISTINCT
                    w.work_id, w.title, w.authors_display, w.publication_year, w.language, w.availability_tier,
                    rs.progress_ratio,
                    (SELECT m.format FROM manifestation m WHERE m.work_id = w.work_id LIMIT 1) AS format,
                    (SELECT f.size_bytes FROM file_object f 
                     JOIN manifestation m ON f.manifestation_id = m.manifestation_id 
                     WHERE m.work_id = w.work_id LIMIT 1) AS size_bytes,
                    (SELECT id.value FROM identifier id WHERE id.work_id = w.work_id AND id.scheme = 'md5' LIMIT 1) AS md5
                FROM work w
                JOIN ({self._VISIBLE_WORK_CATEGORY_SQL}) vwc ON w.work_id = vwc.work_id
                LEFT JOIN reading_state rs ON w.work_id = rs.work_id
                WHERE vwc.category_id IN ({placeholders})
                ORDER BY w.created_at DESC
                LIMIT ? OFFSET ?
            """
            params = visible_params + tuple(cat_ids) + (page_size, offset)
            rows = conn.execute(query_sql, params).fetchall()

            items = [
                SearchResultItem(
                    work_id=r["work_id"],
                    title=r["title"],
                    authors_display=r["authors_display"],
                    publication_year=r["publication_year"],
                    language=r["language"],
                    format=r["format"] or "pdf",
                    size_bytes=r["size_bytes"],
                    md5=r["md5"],
                    availability_tier=r["availability_tier"],
                    progress_ratio=r["progress_ratio"]
                )
                for r in rows
            ]
            return total, items
