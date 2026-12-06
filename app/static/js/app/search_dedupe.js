// 搜尋結果機械去重、版本聚類、最佳版本評分推薦與展開元件

(function (root) {
  const EDITION_TAG_RE = /[\(\[]\s*(?:\d+(?:st|nd|rd|th)\s+ed(?:ition)?|revised(?:\s+edition)?|pdf|epub|mobi|azw3?|djvu|retail|true\s*pdf|ocr|\d{4})\s*[\)\]]/gi;
  const EDITION_SUFFIX_RE = /,?\s*\b\d+(?:st|nd|rd|th)\s+ed(?:ition)?\b/gi;
  const VOLUME_PATTERNS = [
    /\bvol(?:ume)?\.?\s*([0-9]+|[ivx]+)\b/i,
    /\bpart\s*([0-9]+|[ivx]+)\b/i,
    /\bbook\s*([0-9]+)\b/i,
    /第\s*([0-9一二三四五六七八九十]+)\s*[冊卷部]/,
    /([上中下])\s*[冊卷]/,
    /#([0-9]+)\b/
  ];

  const ROMAN_MAP = {
    i: "1", ii: "2", iii: "3", iv: "4", v: "5",
    vi: "6", vii: "7", viii: "8", ix: "9", x: "10"
  };
  const CJK_NUM_MAP = {
    "一": "1", "二": "2", "三": "3", "四": "4", "五": "5",
    "六": "6", "七": "7", "八": "8", "九": "9", "十": "10",
    "上": "1", "中": "2", "下": "3"
  };

  function normalizeVolumeValue(raw) {
    const low = String(raw || "").toLowerCase().trim();
    if (ROMAN_MAP[low]) return ROMAN_MAP[low];
    if (CJK_NUM_MAP[low]) return CJK_NUM_MAP[low];
    return low;
  }

  function extractVolumeTag(title) {
    const text = String(title || "");
    for (const re of VOLUME_PATTERNS) {
      const m = text.match(re);
      if (m && m[1]) {
        return normalizeVolumeValue(m[1]);
      }
    }
    return "";
  }

  function normalizeBookTitle(title) {
    let s = String(title || "").toLowerCase();
    s = s.replace(EDITION_TAG_RE, " ");
    s = s.replace(EDITION_SUFFIX_RE, " ");
    s = s.replace(/[\[\]\(\){}.,:;!?'"`~@#$%^&*_+=|\\/<>—–\-]/g, " ");
    return s.replace(/\s+/g, " ").trim();
  }

  function tokenizeTitle(normTitle) {
    const s = String(normTitle || "").trim();
    if (!s) return new Set();
    const parts = s.split(/\s+/).filter(Boolean);
    const tokens = new Set();
    for (const p of parts) {
      tokens.add(p);
      // CJK 無空白連寫詞補 2-gram，避免整句當成單一 token
      if (/[\u4e00-\u9fff]{3,}/.test(p)) {
        for (let i = 0; i < p.length - 1; i++) {
          tokens.add(p.slice(i, i + 2));
        }
      }
    }
    return tokens;
  }

  function jaccardSimilarity(setA, setB) {
    if (!setA.size || !setB.size) return 0;
    let intersection = 0;
    for (const t of setA) {
      if (setB.has(t)) intersection++;
    }
    const union = setA.size + setB.size - intersection;
    return union > 0 ? intersection / union : 0;
  }

  function extractAuthorTokens(authors) {
    const raw = String(authors || "").toLowerCase().trim();
    if (!raw || raw === "未知作者" || raw === "unknown" || raw === "未知") {
      return new Set();
    }
    const cleaned = raw.replace(/[.,:;()\[\]'"`\-_/\\]+/g, " ");
    const tokens = new Set();
    for (const part of cleaned.split(/\s+/)) {
      if (part.length >= 2) tokens.add(part);
    }
    return tokens;
  }

  function authorsCompatible(authA, authB) {
    const tokA = extractAuthorTokens(authA);
    const tokB = extractAuthorTokens(authB);
    if (!tokA.size || !tokB.size) return true;
    for (const t of tokA) {
      if (tokB.has(t)) return true;
    }
    return false;
  }

  function extractNormalizedIsbn(item) {
    if (!item) return "";
    const direct = item.isbn || "";
    if (direct) return String(direct).replace(/[^0-9Xx]/g, "").toUpperCase();
    if (Array.isArray(item.identifiers)) {
      for (const id of item.identifiers) {
        if (id && String(id.scheme || "").toLowerCase().includes("isbn") && id.value) {
          return String(id.value).replace(/[^0-9Xx]/g, "").toUpperCase();
        }
      }
    }
    return "";
  }

  function isLocalBookItem(item) {
    if (!item) return false;
    return item.availability_tier === 0 ||
      item.source === "local" ||
      (item.work_id && !String(item.work_id).startsWith("libgen_"));
  }

  function areSameBook(a, b) {
    if (!a || !b) return false;

    const md5A = String(a.md5 || "").trim().toLowerCase();
    const md5B = String(b.md5 || "").trim().toLowerCase();
    if (md5A && md5B && md5A === md5B) return true;

    const isbnA = extractNormalizedIsbn(a);
    const isbnB = extractNormalizedIsbn(b);
    if (isbnA && isbnB && isbnA === isbnB) return true;

    const volA = extractVolumeTag(a.title);
    const volB = extractVolumeTag(b.title);
    if (volA !== volB) return false;

    const normA = normalizeBookTitle(a.title);
    const normB = normalizeBookTitle(b.title);
    if (!normA || !normB) return false;

    if (!authorsCompatible(a.authors_display, b.authors_display)) return false;

    if (normA === normB) return true;

    const tokA = tokenizeTitle(normA);
    const tokB = tokenizeTitle(normB);
    const minTokens = Math.min(tokA.size, tokB.size);
    const minLen = Math.min(normA.length, normB.length);
    if (minTokens < 2 && minLen < 6) return false;

    return jaccardSimilarity(tokA, tokB) >= 0.80;
  }

  function normalizeFormatKey(item) {
    const ext = String((item && (item.extension || item.format)) || "").toLowerCase();
    if (ext.includes("pdf")) return "pdf";
    if (ext.includes("epub")) return "epub";
    if (ext.includes("mobi")) return "mobi";
    if (ext.includes("azw")) return "azw3";
    if (ext.includes("djvu")) return "djvu";
    if (ext.includes("chm")) return "chm";
    if (ext.includes("doc")) return "doc";
    if (ext.includes("txt")) return "txt";
    if (ext.includes("rtf")) return "rtf";
    return ext || "unknown";
  }

  function getFormatTier(fmtKey) {
    if (fmtKey === "pdf" || fmtKey === "epub") return 3;
    if (fmtKey === "mobi" || fmtKey === "azw3") return 2;
    if (["djvu", "chm", "doc", "txt", "rtf"].includes(fmtKey)) return 1;
    return 0;
  }

  function parsePagesCount(pagesRaw) {
    const m = String(pagesRaw || "").match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function scoreBookEdition(item, currentYear) {
    const maxYear = (currentYear || new Date().getFullYear()) + 1;
    const rawYear = parseInt(item && item.publication_year, 10);
    const validYear = (!Number.isNaN(rawYear) && rawYear >= 1400 && rawYear <= maxYear) ? rawYear : 0;

    const fmtKey = normalizeFormatKey(item);
    const formatTier = getFormatTier(fmtKey);
    const sizeBytes = Math.max(0, Number(item && item.size_bytes) || 0);
    const pages = parsePagesCount(item && item.pages);

    const isTinyCorrupt = (
      (fmtKey === "pdf" && sizeBytes > 0 && sizeBytes < 200 * 1024) ||
      (fmtKey === "epub" && sizeBytes > 0 && sizeBytes < 30 * 1024)
    );
    const bytesPerPage = (pages > 0 && sizeBytes > 0) ? (sizeBytes / pages) : 0;
    const isLocal = isLocalBookItem(item);

    return {
      validYear,
      isTinyCorrupt,
      formatTier,
      fmtKey,
      bytesPerPage,
      sizeBytes,
      isLocal
    };
  }

  function compareEditions(a, b, currentYear) {
    const sa = scoreBookEdition(a, currentYear);
    const sb = scoreBookEdition(b, currentYear);

    if (sa.validYear !== sb.validYear) return sb.validYear - sa.validYear;
    if (sa.isTinyCorrupt !== sb.isTinyCorrupt) return sa.isTinyCorrupt ? 1 : -1;
    if (sa.formatTier !== sb.formatTier) return sb.formatTier - sa.formatTier;

    if (sa.bytesPerPage > 0 && sb.bytesPerPage > 0 && sa.bytesPerPage !== sb.bytesPerPage) {
      return sb.bytesPerPage - sa.bytesPerPage;
    }
    if (sa.sizeBytes !== sb.sizeBytes) return sb.sizeBytes - sa.sizeBytes;
    if (sa.isLocal !== sb.isLocal) return sa.isLocal ? -1 : 1;
    return 0;
  }

  function formatSizeLabel(sizeBytes) {
    const bytes = Number(sizeBytes) || 0;
    if (bytes <= 0) return "";
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    return Math.max(1, Math.round(bytes / 1024)) + " KB";
  }

  function buildRecommendationReason(winner, alternatives, currentYear) {
    const score = scoreBookEdition(winner, currentYear);
    const parts = ["推薦"];
    if (score.validYear > 0) {
      const hasOlder = (alternatives || []).some(alt => {
        const altScore = scoreBookEdition(alt, currentYear);
        return altScore.validYear > 0 && altScore.validYear < score.validYear;
      });
      parts.push(hasOlder ? `${score.validYear} 最新` : String(score.validYear));
    }
    if (score.fmtKey && score.fmtKey !== "unknown") {
      const sizeTxt = formatSizeLabel(score.sizeBytes);
      parts.push(sizeTxt ? `${score.fmtKey.toUpperCase()} ${sizeTxt}` : score.fmtKey.toUpperCase());
    }
    if (score.isLocal) {
      parts.push("本地已收錄");
    }
    return parts.join(" · ");
  }

  function groupAndRankSearchResults(items, currentYear) {
    const clusters = [];
    for (const item of items || []) {
      let target = null;
      for (const cluster of clusters) {
        if (areSameBook(cluster[0], item)) {
          target = cluster;
          break;
        }
      }
      if (target) {
        target.push(item);
      } else {
        clusters.push([item]);
      }
    }

    return clusters.map((cluster, idx) => {
      const ranked = [...cluster].sort((a, b) => compareEditions(a, b, currentYear));
      const winner = ranked[0];
      const alternatives = ranked.slice(1);
      const reason = alternatives.length > 0
        ? buildRecommendationReason(winner, alternatives, currentYear)
        : "";
      return {
        groupId: `grp-${idx}`,
        winner,
        alternatives,
        reason
      };
    });
  }

  function escapeText(value) {
    if (typeof root.escapeHtmlText === "function") return root.escapeHtmlText(value);
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderAlternativeEditionRow(item) {
    const isLocal = isLocalBookItem(item);
    const yearTxt = item.publication_year ? `${item.publication_year}年` : "未知年份";
    const fmtTxt = normalizeFormatKey(item).toUpperCase();
    const sizeTxt = formatSizeLabel(item.size_bytes) || "未知大小";
    const sourceBadge = isLocal ? "💾 本地" : "🌐 公網";
    const actionBtn = isLocal && item.work_id
      ? `<button type="button" class="btn btn-sm btn-outline edition-alt-action" data-action="open" data-work-id="${escapeText(item.work_id)}">📖 閱讀</button>`
      : (item.md5
        ? `<button type="button" class="btn btn-sm btn-outline edition-alt-action" data-action="download" data-md5="${escapeText(item.md5)}">📥 下載</button>`
        : "");

    return `
      <div class="edition-alt-row">
        <span class="edition-alt-meta">${sourceBadge} · ${escapeText(yearTxt)} · ${escapeText(fmtTxt)} · ${escapeText(sizeTxt)}</span>
        ${actionBtn}
      </div>
    `;
  }

  function renderGroupedSearchCard(group, renderCardHtmlFn) {
    const baseHtml = renderCardHtmlFn(group.winner);
    if (!group.alternatives || group.alternatives.length === 0) {
      return baseHtml;
    }

    const n = group.alternatives.length;
    const reasonHtml = group.reason
      ? `<div class="edition-recommend-row"><span class="tag tag-recommend">✨ ${escapeText(group.reason)}</span></div>`
      : "";
    const altRowsHtml = group.alternatives.map(renderAlternativeEditionRow).join("");

    return `
      <div class="book-group-wrap" data-group-id="${escapeText(group.groupId)}">
        ${reasonHtml}
        ${baseHtml}
        <div class="edition-group-controls">
          <button type="button" class="btn btn-sm btn-outline edition-toggle-btn" aria-expanded="false" data-alt-count="${n}">
            展開其餘 ${n} 個版本
          </button>
          <div class="edition-group-list" style="display: none;">
            ${altRowsHtml}
          </div>
        </div>
      </div>
    `;
  }

  function bindEditionGroupEvents(container) {
    if (!container || container.dataset.editionBound === "1") return;
    container.dataset.editionBound = "1";
    container.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest(".edition-toggle-btn");
      if (toggleBtn) {
        const wrap = toggleBtn.closest(".edition-group-controls");
        const list = wrap && wrap.querySelector(".edition-group-list");
        if (!list) return;
        const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
        const nextExpanded = !expanded;
        const count = toggleBtn.dataset.altCount || "0";
        toggleBtn.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
        toggleBtn.textContent = nextExpanded ? `收合其餘 ${count} 個版本` : `展開其餘 ${count} 個版本`;
        list.style.display = nextExpanded ? "flex" : "none";
        return;
      }

      const actionBtn = e.target.closest(".edition-alt-action");
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === "open" && actionBtn.dataset.workId && typeof root.openReader === "function") {
          root.openReader(actionBtn.dataset.workId);
        } else if (action === "download" && actionBtn.dataset.md5 && typeof root.triggerSingleDownload === "function") {
          root.triggerSingleDownload(actionBtn.dataset.md5);
        }
      }
    });
  }

  const exported = {
    extractVolumeTag,
    normalizeBookTitle,
    tokenizeTitle,
    authorsCompatible,
    areSameBook,
    scoreBookEdition,
    compareEditions,
    buildRecommendationReason,
    groupAndRankSearchResults,
    renderGroupedSearchCard,
    bindEditionGroupEvents
  };

  Object.assign(root, exported);
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof window !== "undefined" ? window : globalThis);
