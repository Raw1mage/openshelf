from typing import List, Optional

from app.models.catalog import (
    CollectionCreate,
    CollectionDetailRead,
    CollectionItemRead,
    CollectionRead,
    CollectionUpdate,
    SearchResultItem,
)


class CatalogCollectionsMixin:
    """Personal collections and work-collection membership persistence."""

    def create_collection(self, col: CollectionCreate, is_system: int = 0) -> str:
        """建立新書單。"""
        cid = self.generate_id("col")
        now = self.current_iso()
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT INTO collection (collection_id, name, description, icon, is_system, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (cid, col.name, col.description, col.icon or "📚", is_system, now, now)
            )
        return cid

    def list_collections(self) -> List[CollectionRead]:
        """列出所有自訂書單及內含書籍數量。"""
        with self.engine.session() as conn:
            rows = conn.execute(
                """
                SELECT c.*, COUNT(ci.work_id) AS items_count
                FROM collection c
                LEFT JOIN collection_item ci ON c.collection_id = ci.collection_id
                GROUP BY c.collection_id
                ORDER BY c.is_system DESC, c.created_at ASC
                """
            ).fetchall()
            return [CollectionRead(**dict(r)) for r in rows]

    def get_collection(self, collection_id: str) -> Optional[CollectionDetailRead]:
        """取得單一書單詳情及內含的所有書籍。"""
        with self.engine.session() as conn:
            col_row = conn.execute(
                """
                SELECT c.*, COUNT(ci.work_id) AS items_count
                FROM collection c
                LEFT JOIN collection_item ci ON c.collection_id = ci.collection_id
                WHERE c.collection_id = ?
                GROUP BY c.collection_id
                """,
                (collection_id,)
            ).fetchone()
            if not col_row:
                return None

            item_rows = conn.execute(
                """
                SELECT 
                    ci.collection_id, ci.work_id, ci.added_at, ci.notes, ci.sort_order,
                    w.title, w.authors_display, w.publication_year, w.language, w.availability_tier,
                    rs.progress_ratio,
                    (SELECT m.format FROM manifestation m WHERE m.work_id = w.work_id LIMIT 1) AS format,
                    (SELECT f.size_bytes FROM file_object f 
                     JOIN manifestation m ON f.manifestation_id = m.manifestation_id 
                     WHERE m.work_id = w.work_id LIMIT 1) AS size_bytes,
                    (SELECT id.value FROM identifier id WHERE id.work_id = w.work_id AND id.scheme = 'md5' LIMIT 1) AS md5
                FROM collection_item ci
                JOIN work w ON ci.work_id = w.work_id
                LEFT JOIN reading_state rs ON w.work_id = rs.work_id
                WHERE ci.collection_id = ?
                ORDER BY ci.sort_order ASC, ci.added_at DESC
                """,
                (collection_id,)
            ).fetchall()

            items = []
            for ir in item_rows:
                ir_dict = dict(ir)
                work_item = SearchResultItem(
                    work_id=ir_dict["work_id"],
                    title=ir_dict["title"],
                    authors_display=ir_dict["authors_display"],
                    publication_year=ir_dict["publication_year"],
                    language=ir_dict["language"],
                    format=ir_dict["format"] or "pdf",
                    size_bytes=ir_dict["size_bytes"],
                    md5=ir_dict["md5"],
                    availability_tier=ir_dict["availability_tier"],
                    progress_ratio=ir_dict["progress_ratio"]
                )
                items.append(CollectionItemRead(
                    collection_id=ir_dict["collection_id"],
                    work_id=ir_dict["work_id"],
                    added_at=ir_dict["added_at"],
                    notes=ir_dict["notes"],
                    sort_order=ir_dict["sort_order"],
                    work=work_item
                ))

            col_dict = dict(col_row)
            col_dict["items"] = items
            return CollectionDetailRead(**col_dict)

    def update_collection(self, collection_id: str, update: CollectionUpdate) -> bool:
        """更新書單名稱、描述或圖示。"""
        now = self.current_iso()
        fields = []
        params = []
        if update.name is not None:
            fields.append("name = ?")
            params.append(update.name)
        if update.description is not None:
            fields.append("description = ?")
            params.append(update.description)
        if update.icon is not None:
            fields.append("icon = ?")
            params.append(update.icon)

        if not fields:
            return False

        fields.append("updated_at = ?")
        params.append(now)
        params.append(collection_id)

        with self.engine.session() as conn:
            cursor = conn.execute(
                f"UPDATE collection SET {', '.join(fields)} WHERE collection_id = ?",
                tuple(params)
            )
            return cursor.rowcount > 0

    def delete_collection(self, collection_id: str) -> bool:
        """刪除書單（系統預設書單不可刪除）。"""
        with self.engine.session() as conn:
            cursor = conn.execute(
                "DELETE FROM collection WHERE collection_id = ? AND is_system = 0",
                (collection_id,)
            )
            return cursor.rowcount > 0

    def add_work_to_collection(self, collection_id: str, work_id: str, notes: Optional[str] = None) -> bool:
        """將書籍加入書單。"""
        now = self.current_iso()
        with self.engine.session() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO collection_item (collection_id, work_id, added_at, notes, sort_order)
                VALUES (?, ?, ?, ?, 0)
                """,
                (collection_id, work_id, now, notes)
            )
        return True

    def remove_work_from_collection(self, collection_id: str, work_id: str) -> bool:
        """從書單中移除書籍。"""
        with self.engine.session() as conn:
            cursor = conn.execute(
                "DELETE FROM collection_item WHERE collection_id = ? AND work_id = ?",
                (collection_id, work_id)
            )
            return cursor.rowcount > 0

    def get_work_collections(self, work_id: str) -> List[str]:
        """查詢某書籍被加入的所有書單 ID。"""
        with self.engine.session() as conn:
            rows = conn.execute(
                "SELECT collection_id FROM collection_item WHERE work_id = ?",
                (work_id,)
            ).fetchall()
            return [r["collection_id"] for r in rows]
