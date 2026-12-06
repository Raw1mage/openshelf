"""Mechanical search-result deduplication, edition clustering, and quality scoring.

Python mirror of ``app/static/js/app/search_dedupe.js`` so MCP tools apply the
exact same volume guards, ISBN/MD5 matching, and edition recommendation rules.
"""

from __future__ import annotations

from datetime import datetime
from functools import cmp_to_key
import re
from typing import Any, Dict, List, Optional, Set


EDITION_TAG_RE = re.compile(
    r"[\(\[]\s*(?:\d+(?:st|nd|rd|th)\s+ed(?:ition)?|revised(?:\s+edition)?|"
    r"pdf|epub|mobi|azw3?|djvu|retail|true\s*pdf|ocr|\d{4})\s*[\)\]]",
    re.IGNORECASE,
)
EDITION_SUFFIX_RE = re.compile(r",?\s*\b\d+(?:st|nd|rd|th)\s+ed(?:ition)?\b", re.IGNORECASE)
VOLUME_PATTERNS = [
    re.compile(r"\bvol(?:ume)?\.?\s*([0-9]+|[ivx]+)\b", re.IGNORECASE),
    re.compile(r"\bpart\s*([0-9]+|[ivx]+)\b", re.IGNORECASE),
    re.compile(r"\bbook\s*([0-9]+)\b", re.IGNORECASE),
    re.compile(r"第\s*([0-9一二三四五六七八九十]+)\s*[冊卷部]"),
    re.compile(r"([上中下])\s*[冊卷]"),
    re.compile(r"#([0-9]+)\b"),
]
TITLE_PUNCT_RE = re.compile(r"[\[\]\(\){}.,:;!?'\"`~@#$%^&*_+=|\\/<>—–\-]")
AUTHOR_CLEAN_RE = re.compile(r"[.,:;()\[\]'\"`\-_/\\]+")
CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]{3,}")
ISBN_CLEAN_RE = re.compile(r"[^0-9Xx]")
PAGES_RE = re.compile(r"(\d+)")

ROMAN_MAP = {
    "i": "1",
    "ii": "2",
    "iii": "3",
    "iv": "4",
    "v": "5",
    "vi": "6",
    "vii": "7",
    "viii": "8",
    "ix": "9",
    "x": "10",
}
CJK_NUM_MAP = {
    "一": "1",
    "二": "2",
    "三": "3",
    "四": "4",
    "五": "5",
    "六": "6",
    "七": "7",
    "八": "8",
    "九": "9",
    "十": "10",
    "上": "1",
    "中": "2",
    "下": "3",
}


def _normalize_volume_value(raw: str) -> str:
    low = str(raw or "").lower().strip()
    if low in ROMAN_MAP:
        return ROMAN_MAP[low]
    if low in CJK_NUM_MAP:
        return CJK_NUM_MAP[low]
    return low


def extract_volume_tag(title: Optional[str]) -> str:
    """Extract normalized volume/part identifier from a book title."""
    text = str(title or "")
    for pattern in VOLUME_PATTERNS:
        match = pattern.search(text)
        if match and match.group(1):
            return _normalize_volume_value(match.group(1))
    return ""


def normalize_book_title(title: Optional[str]) -> str:
    """Strip edition tags, punctuation, and collapse whitespace."""
    s = str(title or "").lower()
    s = EDITION_TAG_RE.sub(" ", s)
    s = EDITION_SUFFIX_RE.sub(" ", s)
    s = TITLE_PUNCT_RE.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokenize_title(norm_title: str) -> Set[str]:
    """Tokenize normalized title, adding CJK 2-grams for unspaced CJK runs."""
    s = str(norm_title or "").strip()
    if not s:
        return set()
    tokens: Set[str] = set()
    for part in s.split():
        tokens.add(part)
        if CJK_RUN_RE.search(part):
            for idx in range(len(part) - 1):
                tokens.add(part[idx : idx + 2])
    return tokens


def jaccard_similarity(set_a: Set[str], set_b: Set[str]) -> float:
    """Compute Jaccard similarity between two token sets."""
    if not set_a or not set_b:
        return 0.0
    intersection = len(set_a & set_b)
    union = len(set_a) + len(set_b) - intersection
    return (intersection / union) if union > 0 else 0.0


def extract_author_tokens(authors: Optional[str]) -> Set[str]:
    """Extract normalized author tokens, ignoring unknown placeholders."""
    raw = str(authors or "").lower().strip()
    if not raw or raw in {"未知作者", "unknown", "未知"}:
        return set()
    cleaned = AUTHOR_CLEAN_RE.sub(" ", raw)
    return {part for part in cleaned.split() if len(part) >= 2}


def authors_compatible(auth_a: Optional[str], auth_b: Optional[str]) -> bool:
    """Return True if either author is unknown or they share at least one token."""
    tok_a = extract_author_tokens(auth_a)
    tok_b = extract_author_tokens(auth_b)
    if not tok_a or not tok_b:
        return True
    return bool(tok_a & tok_b)


def extract_normalized_isbn(item: Optional[Dict[str, Any]]) -> str:
    """Extract uppercase alphanumeric ISBN from item or its identifiers list."""
    if not item:
        return ""
    direct = item.get("isbn") or ""
    if direct:
        return ISBN_CLEAN_RE.sub("", str(direct)).upper()
    identifiers = item.get("identifiers")
    if isinstance(identifiers, list):
        for ident in identifiers:
            if isinstance(ident, dict):
                scheme = str(ident.get("scheme") or "").lower()
                val = ident.get("value")
                if "isbn" in scheme and val:
                    return ISBN_CLEAN_RE.sub("", str(val)).upper()
    return ""


def is_local_book_item(item: Optional[Dict[str, Any]]) -> bool:
    """Return True when item represents a locally landed OpenShelf work."""
    if not item:
        return False
    work_id = str(item.get("work_id") or "")
    return (
        item.get("availability_tier") == 0
        or item.get("source") == "local"
        or (bool(work_id) and not work_id.startswith("libgen_"))
    )


def are_same_book(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    """Determine if two search items represent editions of the same work."""
    if not a or not b:
        return False

    md5_a = str(a.get("md5") or "").strip().lower()
    md5_b = str(b.get("md5") or "").strip().lower()
    if md5_a and md5_b and md5_a == md5_b:
        return True

    isbn_a = extract_normalized_isbn(a)
    isbn_b = extract_normalized_isbn(b)
    if isbn_a and isbn_b and isbn_a == isbn_b:
        return True

    if extract_volume_tag(a.get("title")) != extract_volume_tag(b.get("title")):
        return False

    norm_a = normalize_book_title(a.get("title"))
    norm_b = normalize_book_title(b.get("title"))
    if not norm_a or not norm_b:
        return False

    if not authors_compatible(a.get("authors_display"), b.get("authors_display")):
        return False

    if norm_a == norm_b:
        return True

    tok_a = tokenize_title(norm_a)
    tok_b = tokenize_title(norm_b)
    if min(len(tok_a), len(tok_b)) < 2 and min(len(norm_a), len(norm_b)) < 6:
        return False

    return jaccard_similarity(tok_a, tok_b) >= 0.80


def normalize_format_key(item: Optional[Dict[str, Any]]) -> str:
    """Normalize file format / extension into canonical format key."""
    ext = str((item or {}).get("extension") or (item or {}).get("format") or "").lower()
    if "pdf" in ext:
        return "pdf"
    if "epub" in ext:
        return "epub"
    if "mobi" in ext:
        return "mobi"
    if "azw" in ext:
        return "azw3"
    for key in ("djvu", "chm", "doc", "txt", "rtf"):
        if key in ext:
            return key
    return ext or "unknown"


def get_format_tier(fmt_key: str) -> int:
    """Rank format quality tier (pdf/epub > mobi/azw3 > legacy > unknown)."""
    if fmt_key in {"pdf", "epub"}:
        return 3
    if fmt_key in {"mobi", "azw3"}:
        return 2
    if fmt_key in {"djvu", "chm", "doc", "txt", "rtf"}:
        return 1
    return 0


def _parse_pages_count(pages_raw: Any) -> int:
    match = PAGES_RE.search(str(pages_raw or ""))
    return int(match.group(1)) if match else 0


def score_book_edition(
    item: Optional[Dict[str, Any]],
    current_year: Optional[int] = None,
) -> Dict[str, Any]:
    """Compute quality dimensions for an edition candidate."""
    max_year = (current_year or datetime.now().year) + 1
    raw_year = item.get("publication_year") if item else None
    try:
        parsed_year = int(raw_year) if raw_year is not None else 0
    except (TypeError, ValueError):
        parsed_year = 0
    valid_year = parsed_year if 1400 <= parsed_year <= max_year else 0

    fmt_key = normalize_format_key(item)
    format_tier = get_format_tier(fmt_key)
    try:
        size_bytes = max(0, int((item or {}).get("size_bytes") or 0))
    except (TypeError, ValueError):
        size_bytes = 0
    pages = _parse_pages_count((item or {}).get("pages"))

    is_tiny_corrupt = (
        (fmt_key == "pdf" and 0 < size_bytes < 200 * 1024)
        or (fmt_key == "epub" and 0 < size_bytes < 30 * 1024)
    )
    bytes_per_page = (size_bytes / pages) if (pages > 0 and size_bytes > 0) else 0.0
    return {
        "valid_year": valid_year,
        "is_tiny_corrupt": is_tiny_corrupt,
        "format_tier": format_tier,
        "fmt_key": fmt_key,
        "bytes_per_page": bytes_per_page,
        "size_bytes": size_bytes,
        "is_local": is_local_book_item(item),
    }


def compare_editions(
    a: Dict[str, Any],
    b: Dict[str, Any],
    current_year: Optional[int] = None,
) -> int:
    """Comparator returning negative if ``a`` is preferred over ``b``."""
    sa = score_book_edition(a, current_year)
    sb = score_book_edition(b, current_year)

    if sa["valid_year"] != sb["valid_year"]:
        return sb["valid_year"] - sa["valid_year"]
    if sa["is_tiny_corrupt"] != sb["is_tiny_corrupt"]:
        return 1 if sa["is_tiny_corrupt"] else -1
    if sa["format_tier"] != sb["format_tier"]:
        return sb["format_tier"] - sa["format_tier"]
    if sa["bytes_per_page"] > 0 and sb["bytes_per_page"] > 0 and sa["bytes_per_page"] != sb["bytes_per_page"]:
        return -1 if sa["bytes_per_page"] > sb["bytes_per_page"] else 1
    if sa["size_bytes"] != sb["size_bytes"]:
        return sb["size_bytes"] - sa["size_bytes"]
    if sa["is_local"] != sb["is_local"]:
        return -1 if sa["is_local"] else 1
    return 0


def _format_size_label(size_bytes: int) -> str:
    if size_bytes <= 0:
        return ""
    if size_bytes >= 1024 * 1024:
        return f"{size_bytes / (1024 * 1024):.1f} MB"
    return f"{max(1, round(size_bytes / 1024))} KB"


def build_recommendation_reason(
    winner: Dict[str, Any],
    alternatives: List[Dict[str, Any]],
    current_year: Optional[int] = None,
) -> str:
    """Build human-readable recommendation reason for the winning edition."""
    score = score_book_edition(winner, current_year)
    parts = ["推薦"]
    if score["valid_year"] > 0:
        has_older = any(
            0 < score_book_edition(alt, current_year)["valid_year"] < score["valid_year"]
            for alt in (alternatives or [])
        )
        parts.append(f"{score['valid_year']} 最新" if has_older else str(score["valid_year"]))
    if score["fmt_key"] and score["fmt_key"] != "unknown":
        size_txt = _format_size_label(score["size_bytes"])
        parts.append(f"{score['fmt_key'].upper()} {size_txt}" if size_txt else score["fmt_key"].upper())
    if score["is_local"]:
        parts.append("本地已收錄")
    return " · ".join(parts)


def group_and_rank_search_results(
    items: Optional[List[Dict[str, Any]]],
    current_year: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Cluster editions of the same work and rank each cluster's best edition."""
    clusters: List[List[Dict[str, Any]]] = []
    for item in items or []:
        target: Optional[List[Dict[str, Any]]] = None
        for cluster in clusters:
            if are_same_book(cluster[0], item):
                target = cluster
                break
        if target is not None:
            target.append(item)
        else:
            clusters.append([item])

    groups: List[Dict[str, Any]] = []
    for idx, cluster in enumerate(clusters):
        ranked = sorted(
            cluster,
            key=cmp_to_key(lambda x, y: compare_editions(x, y, current_year)),
        )
        winner = ranked[0]
        alternatives = ranked[1:]
        reason = build_recommendation_reason(winner, alternatives, current_year) if alternatives else ""
        groups.append(
            {
                "group_id": f"grp-{idx}",
                "winner": winner,
                "alternatives": alternatives,
                "reason": reason,
            }
        )
    return groups
