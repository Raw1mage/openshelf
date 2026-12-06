"""Unit & VM tests for search relevance, Libgen query/timeout handling, and JS deduplication."""

import json
import subprocess
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient

from app.crawler.libgen_live import LibgenCrawler, LibgenTimeoutError, LibgenUpstreamError
from app.db.dao import CatalogDAO
from app.db.engine import DatabaseEngine
from app.db.search import SearchEngine
from app.main import app
from app.models.catalog import WorkCreate


REPO_ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# 1. Local Search Relevance & Short ASCII Word-Boundary Tests
# ---------------------------------------------------------------------------

def _seed_work(dao: CatalogDAO, work_id: str, title: str, authors: str, year: int, content: str):
    dao.create_work(
        WorkCreate(
            title=title,
            authors_display=authors,
            publication_year=year,
            language="en",
            availability_tier=0,
        ),
        work_id=work_id,
    )
    dao.update_fts_index(work_id, title, authors, content)


def test_local_search_title_ranks_above_body_and_blocks_short_ascii_false_positives(tmp_path):
    engine = DatabaseEngine(db_path=tmp_path / "search_test.sqlite")
    dao = CatalogDAO(engine=engine)
    se = SearchEngine(engine=engine)

    # Older book with actual title match
    _seed_work(
        dao,
        "wk_llm_title",
        "LLM Engineering Handbook",
        "Paul Iusztin",
        2022,
        "Practical guide to building LLM applications.",
    )
    # Newer book with body-only standalone word "LLM"
    _seed_work(
        dao,
        "wk_llm_body",
        "Modern AI Systems",
        "Jane Doe",
        2024,
        "Chapter 4 discusses LLM deployment in production.",
    )
    # Newer book with trigram substring false positive only ("Stallman", "installments")
    _seed_work(
        dao,
        "wk_false_pos",
        "Operating Systems: Three Easy Pieces",
        "Remzi Arpaci-Dusseau",
        2025,
        "Richard Stallman wrote the GNU Manifesto in three installments.",
    )
    # CJK book (must stay searchable via trigram substring)
    _seed_work(
        dao,
        "wk_cjk",
        "圖解人工智慧導論",
        "王小明",
        2023,
        "本書介紹深度學習與自然語言處理。",
    )

    res = se.search(query="LLM")
    ids = [item.work_id for item in res.items]

    # Positive control: title match first, then standalone body match
    assert ids[0] == "wk_llm_title"
    assert "wk_llm_body" in ids
    # Negative control: trigram-only substring ("Stallman"/"installments") excluded
    assert "wk_false_pos" not in ids
    assert res.total == 2

    # CJK substring search remains intact
    cjk_res = se.search(query="人工智慧")
    assert [item.work_id for item in cjk_res.items] == ["wk_cjk"]


# ---------------------------------------------------------------------------
# 2. LibgenCrawler Query Params, raw_query-First & Timeout Discrimination
# ---------------------------------------------------------------------------

def test_generate_smart_queries_keeps_raw_query_first():
    crawler = LibgenCrawler(mirrors=["https://libgen.li"])
    candidates = crawler.generate_smart_queries("Python: A Beginner's Guide")
    assert candidates[0] == "Python: A Beginner's Guide"
    assert "Python" in candidates


@pytest.mark.asyncio
async def test_libgen_li_url_params_and_error_discrimination():
    captured_urls = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_urls.append(str(request.url))
        return httpx.Response(200, text="<html><body><table><tr><th>H</th></tr></table></body></html>")

    transport = httpx.MockTransport(handler)
    crawler = LibgenCrawler(mirrors=["https://libgen.li"])
    async with httpx.AsyncClient(transport=transport) as client:
        res = await crawler._execute_single_search(client, "Fluent Python", 25, page=1, include_page_signal=True)

    assert res["items"] == []
    assert len(captured_urls) == 1
    url = captured_urls[0]
    assert "columns%5B%5D=t" in url
    assert "columns%5B%5D=a" in url
    assert "columns%5B%5D=i" in url
    assert "objects%5B%5D=f" in url
    assert "objects%5B%5D=e" in url
    assert "order=year" in url
    assert "ordermode=desc" in url

    # Timeout across mirrors -> LibgenTimeoutError
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout_handler)) as client:
        with pytest.raises(LibgenTimeoutError):
            await crawler._execute_single_search(client, "test", 25)

    # HTTP 503 across mirrors -> LibgenUpstreamError (not LibgenTimeoutError)
    def err_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    async with httpx.AsyncClient(transport=httpx.MockTransport(err_handler)) as client:
        with pytest.raises(LibgenUpstreamError) as exc_info:
            await crawler._execute_single_search(client, "test", 25)
        assert not isinstance(exc_info.value, LibgenTimeoutError)


# ---------------------------------------------------------------------------
# 3. /api/crawler/search HTTP 200 vs 504 vs 502 Discrimination
# ---------------------------------------------------------------------------

def test_crawler_route_distinguishes_empty_timeout_and_upstream_error():
    from app.api.crawler_routes import get_crawler

    fake = AsyncMock()
    app.dependency_overrides[get_crawler] = lambda: fake
    try:
        client = TestClient(app)

        # 0 results -> HTTP 200
        fake.search.return_value = []
        r_empty = client.get("/api/crawler/search?q=zzqqxxjjvvwwkk9987654")
        assert r_empty.status_code == 200
        assert r_empty.json()["total"] == 0

        # Timeout -> HTTP 504
        fake.search.side_effect = LibgenTimeoutError("mirror timeout")
        r_to = client.get("/api/crawler/search?q=2025")
        assert r_to.status_code == 504

        # Upstream error -> HTTP 502
        fake.search.side_effect = LibgenUpstreamError("mirror 503")
        r_err = client.get("/api/crawler/search?q=2025")
        assert r_err.status_code == 502
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 4. JS Mechanical Deduplication & Best-Edition Scoring (Node VM)
# ---------------------------------------------------------------------------

def test_search_dedupe_js_clustering_scoring_and_volume_guard():
    dedupe_js = (REPO_ROOT / "app/static/js/app/search_dedupe.js").read_text(encoding="utf-8")
    script = """
    const d = require('./app/static/js/app/search_dedupe.js');
    const items = [
      { work_id: 'libgen_a1', md5: 'a1', title: "Silberschatz's Operating System Concepts (9th ed)", authors_display: 'Abraham Silberschatz', publication_year: 2018, format: 'pdf_born_digital', extension: 'pdf', size_bytes: 15 * 1024 * 1024, availability_tier: 2 },
      { work_id: 'libgen_a2', md5: 'a2', title: "Silberschatz's Operating System Concepts [DJVU]", authors_display: 'Abraham Silberschatz', publication_year: 2024, format: 'djvu', extension: 'djvu', size_bytes: 20 * 1024 * 1024, availability_tier: 2 },
      { work_id: 'libgen_a3', md5: 'a3', title: "Silberschatz's Operating System Concepts (Tiny)", authors_display: 'Abraham Silberschatz', publication_year: 2024, format: 'pdf_born_digital', extension: 'pdf', size_bytes: 50 * 1024, availability_tier: 2 },
      { work_id: 'wk_local_1', md5: 'a4', title: "Silberschatz's Operating System Concepts", authors_display: 'Abraham Silberschatz', publication_year: 2024, format: 'pdf_born_digital', extension: 'pdf', size_bytes: 35 * 1024 * 1024, availability_tier: 0 },
      { work_id: 'libgen_v1', md5: 'v1', title: 'The Art of Computer Programming Vol. 1', authors_display: 'Donald Knuth', publication_year: 2011, format: 'pdf_born_digital', extension: 'pdf', size_bytes: 12 * 1024 * 1024, availability_tier: 2 },
      { work_id: 'libgen_v2', md5: 'v2', title: 'The Art of Computer Programming Vol. 2', authors_display: 'Donald Knuth', publication_year: 2011, format: 'pdf_born_digital', extension: 'pdf', size_bytes: 14 * 1024 * 1024, availability_tier: 2 }
    ];
    const groups = d.groupAndRankSearchResults(items, 2026);
    const html = d.renderGroupedSearchCard(groups[0], (it) => '<div class="card">' + it.title + '</div>');
    console.log(JSON.stringify({
      groupCount: groups.length,
      winnerId: groups[0].winner.work_id,
      altCount: groups[0].alternatives.length,
      reason: groups[0].reason,
      hasExpandBtn: html.includes('展開其餘 3 個版本'),
      hasAriaExpanded: html.includes('aria-expanded="false"'),
      hasInlineOnclick: html.includes('onclick=')
    }));
    """
    assert dedupe_js  # ensure file exists
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    out = json.loads(proc.stdout.strip())
    assert out["groupCount"] == 3  # 1 merged OS group + Vol. 1 + Vol. 2
    assert out["winnerId"] == "wk_local_1"  # 2024 + PDF 35MB + local wins over 2018, DJVU, and 50KB tiny PDF
    assert out["altCount"] == 3
    assert out["reason"].startswith("推薦")
    assert out["hasExpandBtn"] is True
    assert out["hasAriaExpanded"] is True
    assert out["hasInlineOnclick"] is False
