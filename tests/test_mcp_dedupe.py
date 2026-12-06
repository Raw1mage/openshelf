"""Tests for Python edition deduplication mirror (app/mcp/dedupe.py)."""

from app.mcp.dedupe import (
    are_same_book,
    extract_volume_tag,
    group_and_rank_search_results,
    score_book_edition,
)


def test_volume_guard_prevents_merging_different_volumes():
    vol1 = {"title": "The Art of Computer Programming Vol. 1", "authors_display": "Donald Knuth"}
    vol2 = {"title": "The Art of Computer Programming Vol. 2", "authors_display": "Donald Knuth"}
    zh1 = {"title": "演算法導論 第1冊", "authors_display": "Cormen"}
    zh2 = {"title": "演算法導論 第2冊", "authors_display": "Cormen"}

    assert extract_volume_tag(vol1["title"]) == "1"
    assert extract_volume_tag(vol2["title"]) == "2"
    assert are_same_book(vol1, vol2) is False
    assert are_same_book(zh1, zh2) is False


def test_same_book_matching_by_md5_isbn_and_normalized_title():
    assert are_same_book({"md5": "ABC"}, {"md5": "abc"}) is True
    assert are_same_book({"isbn": "978-0-13-110362-7"}, {"isbn": "9780131103627"}) is True
    assert (
        are_same_book(
            {"title": "Designing Data-Intensive Applications (PDF)", "authors_display": "Martin Kleppmann"},
            {"title": "Designing Data-Intensive Applications [2017]", "authors_display": "Kleppmann, Martin"},
        )
        is True
    )


def test_group_and_rank_prefers_newest_non_tiny_and_local_tiebreak():
    items = [
        {
            "work_id": "libgen_old",
            "title": "Clean Architecture",
            "authors_display": "Robert Martin",
            "publication_year": 2017,
            "extension": "pdf",
            "size_bytes": 5_000_000,
        },
        {
            "work_id": "libgen_tiny",
            "title": "Clean Architecture (PDF)",
            "authors_display": "Robert Martin",
            "publication_year": 2022,
            "extension": "pdf",
            "size_bytes": 50_000,  # < 200 KB tiny corrupt penalty
        },
        {
            "work_id": "w_local",
            "title": "Clean Architecture",
            "authors_display": "Robert Martin",
            "publication_year": 2022,
            "extension": "pdf",
            "size_bytes": 4_000_000,
            "availability_tier": 0,
            "source": "local",
        },
    ]

    assert score_book_edition(items[1])["is_tiny_corrupt"] is True
    assert score_book_edition(items[2])["is_tiny_corrupt"] is False

    groups = group_and_rank_search_results(items, current_year=2026)
    assert len(groups) == 1
    assert groups[0]["winner"]["work_id"] == "w_local"
    assert len(groups[0]["alternatives"]) == 2
    assert "2022 最新" in groups[0]["reason"]
    assert "本地已收錄" in groups[0]["reason"]
