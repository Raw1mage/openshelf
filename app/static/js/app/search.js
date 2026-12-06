// 漸進式聚合搜尋、卡片渲染、詳情預覽與搜尋卡片下拉選單

// ===== 統一聚合搜尋核心（漸進式渲染）=====
// 本地與公網兩條非同步流各自獨立落地：本地一回來立刻渲染，公網稍後合併「追加」進列表。
// 硬性要求：公網的三種狀態（檢索中 / 完成但 0 筆 / 檢索失敗）在畫面上必須長得不一樣，
// 不得共用同一個輸出——這正是舊版整頁 spinner + 空 catch 的病灶。
let searchRequestId = 0;
let activeSearch = null;
let dedupeEnabled = true;

function setDedupeEnabled(enabled) {
  dedupeEnabled = Boolean(enabled);
  if (activeSearch && currentResults.length > 0) {
    applySortAndRender();
    updateSearchStatusLine(activeSearch);
  }
}

// 競態守門：使用者連打搜尋時，舊請求的回應一律不得寫入畫面。
function isStaleSearch(state) {
  return !state || state.reqId !== searchRequestId || activeSearch !== state;
}

async function handleSearch() {
  const query = document.getElementById("searchInput").value.trim();
  const bookList = document.getElementById("bookList");
  const resultsHeader = document.getElementById("resultsHeader");
  const selectAllCheckbox = document.getElementById("selectAllCheckbox");

  if (!query) {
    showCustomAlert({
      title: "提示",
      message: "請輸入欲搜尋的書名、作者、ISBN、DOI 或關鍵字！",
      icon: "🔍",
      anchor: document.getElementById("searchBtn") || document.getElementById("searchInput")
    });
    return;
  }

  resultsHeader.style.display = "none";
  selectAllCheckbox.style.display = "none";
  selectAllCheckbox.checked = false;
  selectedMd5s.clear();
  updateBatchBar();
  currentResults = [];
  renderedCardSigByMd5.clear();

  const state = {
    reqId: ++searchRequestId,
    query,
    page: currentPage,
    filters: { format: currentFilters.format, language: currentFilters.language },
    local: { status: "pending", items: [], error: null },
    remote: { status: "pending", items: [], error: null, isTimeout: false },
    filteredRemote: [],
    localPainted: false
  };
  activeSearch = state;

  bookList.innerHTML = `
    <div class="search-loading-box" data-search-phase="local">
      <div class="spinner-ring"></div>
      <p class="search-loading-text">🔍 正在檢索本地書庫…</p>
    </div>
  `;

  // 兩條流各自獨立推進，刻意不 await——本地不必等公網
  runLocalSearch(state);
  runRemoteSearch(state);
}

async function runLocalSearch(state) {
  try {
    const params = new URLSearchParams({
      q: state.query,
      format: state.filters.format,
      language: state.filters.language,
      page: state.page,
      page_size: 50
    });
    const res = await fetch(`${BASE_PATH}/api/search?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (isStaleSearch(state)) return;
    state.local.items = data.items || [];
    state.local.status = "done";
  } catch (e) {
    if (isStaleSearch(state)) return;
    state.local.status = "error";
    state.local.error = (e && e.message) ? e.message : String(e);
    state.local.items = [];
  }
  if (isStaleSearch(state)) return;
  renderSearchProgress(state, "local");
}

async function runRemoteSearch(state) {
  try {
    const res = await fetch(`${BASE_PATH}/api/crawler/search?q=${encodeURIComponent(state.query)}`);
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const errData = await res.json();
        if (errData && errData.detail) errMsg = `HTTP ${res.status}: ${errData.detail}`;
      } catch (_) {}
      const err = new Error(errMsg);
      err.httpStatus = res.status;
      throw err;
    }
    const data = await res.json();
    if (isStaleSearch(state)) return;
    state.remote.items = data.items || [];
    state.remote.status = "done";
    state.remote.isTimeout = false;
  } catch (e) {
    if (isStaleSearch(state)) return;
    state.remote.status = "error";
    state.remote.isTimeout = Boolean(e && e.httpStatus === 504);
    state.remote.error = (e && e.message) ? e.message : String(e);
    state.remote.items = [];
  }
  if (isStaleSearch(state)) return;
  state.filteredRemote = filterRemoteItems(state.remote.items, state.local.items, state.filters);
  renderSearchProgress(state, "remote");
}

// 合併與去重：若公網資源中已有本地收錄 (以 MD5 比對)，優先以本地狀態呈現（語意與舊版一致）
function filterRemoteItems(remoteItems, localItems, filters) {
  const localMd5s = new Set((localItems || []).map(i => (i.md5 || "").toLowerCase()).filter(Boolean));
  const filteredRemote = [];

  for (const r of remoteItems || []) {
    const md5 = (r.md5 || "").toLowerCase();
    if (md5 && localMd5s.has(md5)) {
      continue; // 已在本地項目中，免重複顯示
    }
    if (filters.format !== "all" && r.format !== filters.format) {
      continue;
    }
    if (filters.language !== "all") {
      const lang = (r.language || "").toLowerCase();
      if (filters.language === "zh" && !lang.includes("zh") && !lang.includes("chinese")) {
        continue;
      }
      if (filters.language === "en" && !lang.includes("en") && !lang.includes("english")) {
        continue;
      }
    }
    filteredRemote.push(r);
  }
  return filteredRemote;
}

// ---- 漸進式渲染：本地先落地，公網後到者追加 ----
function renderSearchProgress(state, phase) {
  const bookList = document.getElementById("bookList");
  const resultsHeader = document.getElementById("resultsHeader");

  if (phase === "local") {
    // 若公網比本地先回來（罕見但可能），此時才拿得到正確的 local md5 集合，需重算去重
    if (state.remote.status === "done") {
      state.filteredRemote = filterRemoteItems(state.remote.items, state.local.items, state.filters);
    }
    currentResults = [...state.local.items, ...state.filteredRemote];
    resultsHeader.style.display = "flex";
    paintSearchList(state);
    state.localPainted = true;
  } else {
    currentResults = [...state.local.items, ...state.filteredRemote];
    if (!state.localPainted) {
      // 本地都還沒回來，先不動列表主體，只更新狀態列（避免公網內容搶先霸佔畫面）
      updateSearchStatusLine(state);
      return;
    }
    if (currentSort === "relevance" && !dedupeEnabled && state.filteredRemote.length > 0) {
      // 未開啟去重且 relevance 排序時可直接追加，不重畫既有本地卡片
      appendRemoteCards(state);
    } else {
      // 開啟去重或非 relevance 排序時需跨本地與公網重算聚類／排序
      paintSearchList(state);
    }
  }

  updateSearchStatusLine(state);
  updateSelectAllVisibility(state);
}

function paintSearchList(state) {
  const bookList = document.getElementById("bookList");
  if (currentResults.length > 0) {
    applySortAndRender();
    return;
  }
  // 零結果：必須等兩邊都落地才敢說「查無」。本地 0 筆 ≠ 查無。
  bookList.innerHTML = buildEmptyOrWaitingHtml(state);
}

function appendRemoteCards(state) {
  const bookList = document.getElementById("bookList");
  const placeholder = bookList.querySelector("[data-search-placeholder]");
  if (placeholder) placeholder.remove();

  const html = state.filteredRemote.map(item => renderLiveBookCard(item)).join("");
  bookList.insertAdjacentHTML("beforeend", html);
  bindCheckboxEvents();
  restoreSelectionState();
  snapshotRenderedCardSignatures();
}

// 三態必須在畫面上可區分：公網「檢索中」／「完成但 0 筆」／「檢索失敗」
function updateSearchStatusLine(state) {
  const totalCountEl = document.getElementById("totalCount");
  const localCount = state.local.items.length;
  const remoteCount = state.filteredRemote.length;
  const parts = [];

  if (state.local.status === "error") {
    parts.push(`<span style="color: var(--danger, #f87171);">⚠️ 本地書庫檢索失敗（${escapeHtmlText(state.local.error || "未知錯誤")}）</span>`);
  } else if (state.local.status === "pending") {
    parts.push(`<span style="color: var(--text-muted);">💾 本地檢索中…</span>`);
  } else {
    parts.push(`💾 本地已收錄 ${localCount} 本`);
  }

  if (state.remote.status === "pending") {
    parts.push(`<span data-remote-state="pending" style="color: var(--text-muted);">🌐 公網鏡像檢索中<span class="dot-ellipsis">…</span></span>`);
  } else if (state.remote.status === "error") {
    const errLabel = state.remote.isTimeout ? "公網鏡像檢索逾時" : "公網鏡像檢索失敗";
    parts.push(`<span data-remote-state="error" style="color: var(--danger, #f87171);">⚠️ ${errLabel}（${escapeHtmlText(state.remote.error || "未知錯誤")}）</span>`);
  } else {
    parts.push(`<span data-remote-state="done">🌐 公網可收書 ${remoteCount} 本</span>`);
  }

  const settled = state.local.status !== "pending" && state.remote.status !== "pending";
  const prefix = settled
    ? (currentResults.length > 0 ? `聚合找到 ${currentResults.length} 本書籍　` : `查無符合書籍　`)
    : `已找到 ${currentResults.length} 本　`;

  totalCountEl.innerHTML = prefix + parts.join(" ・ ");
}

function updateSelectAllVisibility(state) {
  const selectAllCheckbox = document.getElementById("selectAllCheckbox");
  if (!selectAllCheckbox) return;
  selectAllCheckbox.style.display = state.filteredRemote.length > 0 ? "inline-block" : "none";
}

// 列表主體為空時的畫面：公網仍在跑 → 等待態；兩邊都結束 → 真正的查無／失敗態
function buildEmptyOrWaitingHtml(state) {
  if (state.remote.status === "pending") {
    return `
      <div class="search-loading-box" data-search-placeholder data-search-phase="remote">
        <div class="spinner-ring"></div>
        <p class="search-loading-text">💾 本地書庫尚無符合書籍，🌐 公網鏡像檢索中…</p>
        <p style="color: var(--text-muted); font-size: 0.85rem;">公網鏡像回應較慢，找到的結果會自動出現在此處。</p>
      </div>
    `;
  }

  const failedNote = (state.remote.status === "error" || state.local.status === "error")
    ? `<p style="color: var(--danger, #f87171); font-size: 0.9rem; margin-bottom: 1rem;">⚠️ ${state.local.status === "error" ? "本地書庫" : "公網鏡像"}檢索失敗，結果可能不完整——可稍後重試。</p>`
    : "";

  return `
    <div data-search-placeholder style="text-align:center; padding: 3rem; background: var(--bg-secondary); border-radius: var(--radius);">
      <p style="font-size: 1.1rem; color: var(--text-secondary); margin-bottom: 1rem;">📭 本地與公網鏡像均未找到符合之書籍</p>
      ${failedNote}
      <p style="color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.5rem;">建議嘗試更換關鍵字、英文書名或 ISBN 再次檢索，或直接手動上傳檔案。</p>
      <button class="btn btn-primary" onclick="document.getElementById('openUploadBtn').click()">➕ 手動上傳檔案入庫</button>
    </div>
  `;
}

function renderSingleBookCard(item) {
  if (item.availability_tier === 0 || (item.work_id && !item.work_id.startsWith("libgen_"))) {
    return renderLocalBookCard(item);
  }
  return renderLiveBookCard(item);
}

function applySortAndRender() {
  const bookList = document.getElementById("bookList");
  if (!currentResults || currentResults.length === 0) return;

  const sortedItems = [...currentResults].sort((a, b) => {
    const isALocal = a.availability_tier === 0 || (a.work_id && !a.work_id.startsWith("libgen_"));
    const isBLocal = b.availability_tier === 0 || (b.work_id && !b.work_id.startsWith("libgen_"));

    if (currentSort === "year_desc") {
      const yearA = parseInt(a.publication_year, 10) || 0;
      const yearB = parseInt(b.publication_year, 10) || 0;
      if (yearA !== yearB) return yearB - yearA;
      if (isALocal !== isBLocal) return isALocal ? -1 : 1;
      return 0;
    } else if (currentSort === "year_asc") {
      const yearA = parseInt(a.publication_year, 10) || 9999;
      const yearB = parseInt(b.publication_year, 10) || 9999;
      if (yearA !== yearB) return yearA - yearB;
      if (isALocal !== isBLocal) return isALocal ? -1 : 1;
      return 0;
    } else if (currentSort === "size_desc") {
      const sizeA = a.size_bytes || 0;
      const sizeB = b.size_bytes || 0;
      return sizeB - sizeA;
    } else if (currentSort === "title_asc") {
      return (a.title || "").localeCompare(b.title || "");
    } else {
      // relevance (預設：本地落地優先，維持關聯度)
      if (isALocal !== isBLocal) return isALocal ? -1 : 1;
      return 0;
    }
  });

  if (dedupeEnabled && typeof groupAndRankSearchResults === "function" && typeof renderGroupedSearchCard === "function") {
    const groups = groupAndRankSearchResults(sortedItems);
    bookList.innerHTML = groups.map(g => renderGroupedSearchCard(g, renderSingleBookCard)).join("");
    if (typeof bindEditionGroupEvents === "function") {
      bindEditionGroupEvents(bookList);
    }
  } else {
    bookList.innerHTML = sortedItems.map(renderSingleBookCard).join("");
  }

  bindCheckboxEvents();
  restoreSelectionState();
  snapshotRenderedCardSignatures();
}

// 全量重繪後，依全域 selectedMd5s 補回使用者原有的勾選狀態（方案 A：狀態保留防護網）
function restoreSelectionState() {
  const bookList = document.getElementById("bookList");
  if (!bookList) return;

  let visibleCheckedCount = 0;
  const visibleMd5s = new Set();
  bookList.querySelectorAll(".book-select-checkbox").forEach(cb => {
    const md5 = cb.dataset.md5;
    visibleMd5s.add(md5);
    if (selectedMd5s.has(md5)) {
      cb.checked = true;
      visibleCheckedCount++;
    }
  });

  // 已離開可勾選狀態（例如已排入佇列 / 已完成收書）之項目不再屬於批次選取集合
  for (const md5 of Array.from(selectedMd5s)) {
    if (!visibleMd5s.has(md5)) selectedMd5s.delete(md5);
  }

  const selectAllCheckbox = document.getElementById("selectAllCheckbox");
  if (selectAllCheckbox) {
    selectAllCheckbox.checked = visibleMd5s.size > 0 && visibleCheckedCount === visibleMd5s.size;
  }
  updateBatchBar();
}

// 記錄目前畫面上每張公網卡片的狀態指紋，作為下一次輪詢的差量比對基準
function snapshotRenderedCardSignatures() {
  renderedCardSigByMd5.clear();
  for (const item of currentResults || []) {
    const md5Key = (item.md5 || "").toLowerCase();
    if (!md5Key) continue;
    if (item.availability_tier === 0 || (item.work_id && !item.work_id.startsWith("libgen_"))) continue;
    renderedCardSigByMd5.set(md5Key, getLiveCardSignature(item));
  }
}

function renderLocalBookCard(item) {
  const formatTag = getFormatTag(item.format);
  const langTag = item.language ? `<span class="tag tag-lang">${item.language.toUpperCase()}</span>` : "";
  const progressPercent = item.progress_ratio ? Math.round(item.progress_ratio * 100) : 0;
  const sizeMb = item.size_bytes ? (item.size_bytes / (1024 * 1024)).toFixed(1) + " MB" : "";
  const yearText = item.publication_year ? `• ${item.publication_year}年` : "";

  return `
    <div class="book-card">
      <div class="book-card-header">
        <div class="book-indicator-wrap">
          <span style="font-size: 1.25rem;" title="本地已落地">💾</span>
        </div>
        <div class="book-more-wrap">
          <button class="btn btn-icon btn-outline book-more-btn" onclick="toggleBookCardDropdown(this, event)" title="更多操作">
            ⋯
          </button>
          <div class="book-dropdown-menu">
            <button class="book-dropdown-item" onclick="openReader('${item.work_id}'); closeAllBookDropdowns();">
              <span>📖</span> <span>線上閱讀</span>
            </button>
              <button class="book-dropdown-item" onclick="openQuickCollection('${item.work_id}', '${escapeJsArg(item.title)}'); closeAllBookDropdowns();">
              <span>⭐</span> <span>加入個人書單</span>
            </button>
            <a class="book-dropdown-item" href="${BASE_PATH}/api/files/${item.work_id}/raw" download title="下載原檔至本地" onclick="closeAllBookDropdowns();">
              <span>📥</span> <span>下載原檔至本機</span>
            </a>
            <button class="book-dropdown-item" onclick="openDetail('${item.work_id}'); closeAllBookDropdowns();">
              <span>ℹ️</span> <span>書籍元資料詳情</span>
            </button>
          </div>
        </div>
      </div>
      <div class="book-main">
        <div class="book-title">${escapeHtmlText(item.title)}</div>
        <div class="book-meta">
          <span class="tag tag-local" title="本地已落地">💾</span>
          ${formatTag}
          ${langTag}
          <span>✍️ ${escapeHtmlText(item.authors_display || "未知作者")}</span>
          <span>${yearText}</span>
          <span>💾 ${sizeMb}</span>
        </div>
        ${item.snippet ? `<div class="snippet-box">...${item.snippet}...</div>` : ""}
        ${progressPercent > 0 ? `
          <div style="margin-top: 0.5rem; font-size: 0.78rem; color: var(--accent);">已閱讀 ${progressPercent}%</div>
          <div class="progress-bar-bg"><div class="progress-bar-fill" style="width: ${progressPercent}%;"></div></div>
        ` : ""}
      </div>
    </div>
  `;
}

// 取得某公網卡片當前的佇列狀態指紋；僅在此指紋變動時才需要更新該卡片的 DOM
function getLiveCardSignature(item) {
  const md5Key = (item.md5 || "").toLowerCase();
  const queueJob = cachedJobsByMd5.get(md5Key) || (item.queue_status ? {
    status: item.queue_status,
    progress_percent: item.queue_progress || 0,
    job_id: item.queue_job_id,
    work_id: item.local_work_id
  } : null);

  if (!queueJob) return `none|${item.availability_tier === 0 && item.local_work_id ? item.local_work_id : ""}`;
  return [
    queueJob.status || "",
    queueJob.progress_percent || 0,
    queueJob.job_id || "",
    queueJob.work_id || item.local_work_id || ""
  ].join("|");
}

// 計算公網卡片三段動態區塊（左指示器 / 狀態標籤 / 下拉選單項目）
function buildLiveCardParts(item) {
  const md5Key = (item.md5 || "").toLowerCase();
  const queueJob = cachedJobsByMd5.get(md5Key) || (item.queue_status ? {
    status: item.queue_status,
    progress_percent: item.queue_progress || 0,
    job_id: item.queue_job_id,
    work_id: item.local_work_id
  } : null);

  const isCompleted = (item.availability_tier === 0 && item.local_work_id) || (queueJob && queueJob.status === "completed");
  const isDownloading = queueJob && queueJob.status === "downloading";
  const isQueued = queueJob && queueJob.status === "queued";
  const isPaused = queueJob && queueJob.status === "paused";
  const isFailed = queueJob && queueJob.status === "failed";

  let leftIndicatorHtml = "";
  let statusBadgeHtml = "";
  let dropdownItemsHtml = "";

  if (isCompleted) {
    const targetWorkId = item.local_work_id || (queueJob && queueJob.work_id);
    leftIndicatorHtml = `<span style="font-size: 1.25rem;" title="本地已收錄">💾</span>`;
    statusBadgeHtml = `<span class="tag tag-local" title="本地已收錄">💾</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" onclick="openReader('${targetWorkId}'); closeAllBookDropdowns();">
        <span>📖</span> <span>線上閱讀</span>
      </button>
      <button class="book-dropdown-item" onclick="openQuickCollection('${targetWorkId}', '${escapeJsArg(item.title)}'); closeAllBookDropdowns();">
        <span>⭐</span> <span>加入個人書單</span>
      </button>
      <a class="book-dropdown-item" href="${BASE_PATH}/api/files/${targetWorkId}/raw" download title="下載原檔至本地" onclick="closeAllBookDropdowns();">
        <span>📥</span> <span>下載原檔至本機</span>
      </a>
      <button class="book-dropdown-item" onclick="openDetail('${targetWorkId}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>書籍元資料詳情</span>
      </button>
    `;
  } else if (isDownloading) {
    leftIndicatorHtml = `<span class="pulse-anim" style="font-size: 1.15rem;" title="正在鏡像下載 (${queueJob.progress_percent}%)">⏳</span>`;
    statusBadgeHtml = `<span class="tag" style="background: rgba(56, 189, 248, 0.18); color: var(--accent); border: 1px solid var(--accent);"><span class="pulse-anim">⏳</span> 正在鏡像 (${queueJob.progress_percent}%)</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" onclick="openQueueModal(); closeAllBookDropdowns();">
        <span>📥</span> <span>查看下載佇列 (${queueJob.progress_percent}%)</span>
      </button>
      <button class="book-dropdown-item" onclick="previewLiveDetail('${item.md5}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>雲端書籍元資料詳情</span>
      </button>
    `;
  } else if (isQueued) {
    leftIndicatorHtml = `<span style="font-size: 1.15rem;" title="排隊收書中">⏳</span>`;
    statusBadgeHtml = `<span class="tag" style="background: rgba(245, 158, 11, 0.18); color: #f59e0b; border: 1px solid rgba(245,158,11,0.4);">⏳ 排隊收書中</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" onclick="openQueueModal(); closeAllBookDropdowns();">
        <span>⏳</span> <span>查看排隊佇列</span>
      </button>
      <button class="book-dropdown-item" onclick="previewLiveDetail('${item.md5}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>雲端書籍元資料詳情</span>
      </button>
    `;
  } else if (isPaused) {
    leftIndicatorHtml = `<span style="font-size: 1.15rem;" title="已暫停">⏸️</span>`;
    statusBadgeHtml = `<span class="tag" style="background: rgba(148, 163, 184, 0.18); color: var(--text-muted);">⏸️ 暫停收書中</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" onclick="resumeJob('${queueJob.job_id}'); closeAllBookDropdowns();">
        <span>▶️</span> <span>繼續鏡像收書</span>
      </button>
      <button class="book-dropdown-item" onclick="previewLiveDetail('${item.md5}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>雲端書籍元資料詳情</span>
      </button>
    `;
  } else if (isFailed) {
    leftIndicatorHtml = `<span style="font-size: 1.15rem;" title="下載失敗">❌</span>`;
    statusBadgeHtml = `<span class="tag" style="background: rgba(239, 68, 68, 0.18); color: #ef4444;">❌ 收書失敗</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" onclick="retryJob('${queueJob.job_id}'); closeAllBookDropdowns();">
        <span>🔄</span> <span>重新收書</span>
      </button>
      <button class="book-dropdown-item" onclick="previewLiveDetail('${item.md5}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>雲端書籍元資料詳情</span>
      </button>
    `;
  } else {
    leftIndicatorHtml = item.md5 ? `
      <input type="checkbox" class="book-select-checkbox" data-md5="${item.md5}" title="勾選以進行批次收書" style="cursor: pointer; width: 18px; height: 18px;">
    ` : `<span style="font-size: 1.25rem;" title="公網資源">🌐</span>`;
    statusBadgeHtml = `<span class="tag tag-remote" title="公網資源">🌐</span>`;
    dropdownItemsHtml = `
      <button class="book-dropdown-item" id="btn-dl-${item.md5}" onclick="triggerSingleDownload('${item.md5}'); closeAllBookDropdowns();">
        <span>📥</span> <span>鏡像收書至本地</span>
      </button>
      <button class="book-dropdown-item" onclick="previewLiveDetail('${item.md5}'); closeAllBookDropdowns();">
        <span>ℹ️</span> <span>雲端書籍元資料詳情</span>
      </button>
    `;
  }

  return { leftIndicatorHtml, statusBadgeHtml, dropdownItemsHtml };
}

function renderLiveBookCard(item) {
  const formatTag = getFormatTag(item.format);
  const langTag = item.language ? `<span class="tag tag-lang">${item.language.toUpperCase()}</span>` : "";
  const sizeMb = item.size_bytes ? (item.size_bytes / (1024 * 1024)).toFixed(1) + " MB" : "";
  const yearText = item.publication_year ? `• ${item.publication_year}年` : "";

  const md5Key = (item.md5 || "").toLowerCase();
  const { leftIndicatorHtml, statusBadgeHtml, dropdownItemsHtml } = buildLiveCardParts(item);

  return `
    <div class="book-card" data-md5="${md5Key}">
      <div class="book-card-header">
        <div class="book-indicator-wrap">
          ${leftIndicatorHtml}
        </div>
        <div class="book-more-wrap">
          <button class="btn btn-icon btn-outline book-more-btn" onclick="toggleBookCardDropdown(this, event)" title="更多操作">
            ⋯
          </button>
          <div class="book-dropdown-menu">
            ${dropdownItemsHtml}
          </div>
        </div>
      </div>
      <div class="book-main">
        <div class="book-title">${escapeHtmlText(item.title)}</div>
        <div class="book-meta">
          <span class="book-status-slot" style="display: contents;">${statusBadgeHtml}</span>
          ${formatTag}
          ${langTag}
          <span>✍️ ${escapeHtmlText(item.authors_display || "未知作者")}</span>
          <span>${yearText}</span>
          <span>💾 ${sizeMb}</span>
          ${item.publisher ? `<span>🏢 ${escapeHtmlText(item.publisher)}</span>` : ""}
          ${item.md5 ? `<span style="font-family:monospace; font-size:0.75rem; color:var(--text-muted);">MD5: ${item.md5.substring(0, 8)}...</span>` : ""}
        </div>
      </div>
    </div>
  `;
}

// 方案 B 核心：僅對佇列狀態指紋真的變動的卡片做局部 DOM 置換，其餘卡片完全不動。
// 回傳實際被更新的卡片數（0 代表本輪輪詢沒有觸碰任何 DOM）。
function patchChangedLiveCards() {
  const bookList = document.getElementById("bookList");
  if (!bookList) return 0;

  let patched = 0;
  for (const item of currentResults || []) {
    const md5Key = (item.md5 || "").toLowerCase();
    if (!md5Key) continue;
    if (item.availability_tier === 0 || (item.work_id && !item.work_id.startsWith("libgen_"))) continue;

    const nextSig = getLiveCardSignature(item);
    if (renderedCardSigByMd5.get(md5Key) === nextSig) continue;

    const card = bookList.querySelector(`.book-card[data-md5="${md5Key}"]`);
    if (!card) {
      // 該卡片不在目前 DOM（例如尚未渲染），僅更新指紋基準，不強制重繪
      renderedCardSigByMd5.set(md5Key, nextSig);
      continue;
    }

    const { leftIndicatorHtml, statusBadgeHtml, dropdownItemsHtml } = buildLiveCardParts(item);

    const indicatorWrap = card.querySelector(".book-indicator-wrap");
    if (indicatorWrap) {
      // 狀態已離開「可勾選」時，同步從批次選取集合移除，避免殘留幽靈選取
      const oldCb = indicatorWrap.querySelector(".book-select-checkbox");
      const wasChecked = !!(oldCb && oldCb.checked);
      indicatorWrap.innerHTML = leftIndicatorHtml;
      const newCb = indicatorWrap.querySelector(".book-select-checkbox");
      if (newCb) {
        newCb.checked = wasChecked || selectedMd5s.has(newCb.dataset.md5);
        bindOneCheckbox(newCb);
      } else if (!newCb) {
        selectedMd5s.delete(item.md5);
      }
    }

    const statusSlot = card.querySelector(".book-status-slot");
    if (statusSlot) statusSlot.innerHTML = statusBadgeHtml;

    // 下拉選單若正在開啟中則不動它，避免把使用者剛打開的選單關掉
    const menu = card.querySelector(".book-dropdown-menu");
    if (menu && !menu.classList.contains("active")) {
      menu.innerHTML = dropdownItemsHtml;
    }

    renderedCardSigByMd5.set(md5Key, nextSig);
    patched++;
  }

  if (patched > 0) updateBatchBar();
  return patched;
}

function bindOneCheckbox(cb) {
  if (!cb || cb.dataset.bound === "1") return;
  cb.dataset.bound = "1";
  cb.addEventListener("change", () => {
    const md5 = cb.dataset.md5;
    if (cb.checked) {
      selectedMd5s.add(md5);
    } else {
      selectedMd5s.delete(md5);
    }
    updateBatchBar();
  });
}

function bindCheckboxEvents() {
  document.querySelectorAll(".book-select-checkbox").forEach(bindOneCheckbox);
}

function updateBatchBar() {
  const batchBar = document.getElementById("batchBar");
  const countEl = document.getElementById("selectedCount");
  countEl.innerText = selectedMd5s.size;
  if (selectedMd5s.size > 0) {
    batchBar.style.display = "flex";
  } else {
    batchBar.style.display = "none";
  }
}


async function openDetail(workId) {
  const modal = document.getElementById("detailModal");
  const content = document.getElementById("detailModalContent");
  content.innerHTML = '<div style="padding:2rem; text-align:center;">載入中...</div>';
  modal.classList.add("active");

  try {
    const res = await fetch(`${BASE_PATH}/api/works/${workId}`);
    const data = await res.json();

    const idsHtml = data.identifiers.map(id => `
      <div style="font-size:0.85rem; margin-bottom: 0.25rem;">
        <strong style="color:var(--accent);">${id.scheme.toUpperCase()}:</strong> 
        <span style="font-family:monospace;">${id.value}</span> (${id.confidence})
      </div>
    `).join("");

    content.innerHTML = `
      <h3 style="font-size:1.35rem; margin-bottom:0.75rem;">${escapeHtmlText(data.title)}</h3>
      <p style="color:var(--text-secondary); margin-bottom:1rem;">作者: ${escapeHtmlText(data.authors_display || "未知")}</p>
      
      <div style="background:var(--bg-primary); padding:1rem; border-radius:8px; margin-bottom:1rem;">
        <h4 style="font-size:0.95rem; margin-bottom:0.5rem; color:var(--text-primary);">識別碼 (Identifiers)</h4>
        ${idsHtml || '<p style="color:var(--text-muted);">無外部識別碼</p>'}
      </div>

      <div style="display:flex; gap:0.75rem; margin-top:1.5rem;">
        <button class="btn btn-primary" onclick="openReader('${data.work_id}')">開啟閱讀器</button>
        <button class="btn btn-secondary" onclick="viewPureText('${data.work_id}')">檢視純文字</button>
      </div>
    `;
  } catch (err) {
    content.innerHTML = `<p style="color:#ef4444;">載入失敗: ${err.message}</p>`;
  }
}

function previewLiveDetail(md5) {
  const item = currentResults.find(r => r.md5 === md5);
  if (!item) return;

  const modal = document.getElementById("detailModal");
  const content = document.getElementById("detailModalContent");
  modal.classList.add("active");

  const mirrorsHtml = (item.mirror_links || []).map(link => `
    <li style="margin-bottom: 0.35rem;"><a href="${link}" target="_blank" style="color: var(--accent);">${escapeHtmlText(link)}</a></li>
  `).join("");

  content.innerHTML = `
    <h3 style="font-size:1.35rem; margin-bottom:0.75rem;">${escapeHtmlText(item.title)}</h3>
    <p style="color:var(--text-secondary); margin-bottom:0.5rem;">作者: ${escapeHtmlText(item.authors_display || "未知")}</p>
    <p style="color:var(--text-secondary); margin-bottom:1rem;">出版社: ${escapeHtmlText(item.publisher || "未知")} (${item.publication_year || "未知年份"})</p>
    
    <div style="background:var(--bg-primary); padding:1rem; border-radius:8px; margin-bottom:1rem;">
      <h4 style="font-size:0.95rem; margin-bottom:0.5rem; color:var(--text-primary);">MD5 指紋</h4>
      <p style="font-family:monospace; color:var(--text-muted);">${item.md5}</p>
    </div>

    <div style="background:var(--bg-primary); padding:1rem; border-radius:8px; margin-bottom:1.5rem;">
      <h4 style="font-size:0.95rem; margin-bottom:0.5rem; color:var(--text-primary);">公網鏡像來源列表</h4>
      <ul style="padding-left: 1.25rem; font-size: 0.85rem;">
        ${mirrorsHtml || '<li style="color:var(--text-muted);">無公網鏡像標註</li>'}
      </ul>
    </div>

    <button class="btn btn-primary" style="width: 100%; justify-content: center;" onclick="triggerSingleDownload('${item.md5}'); document.getElementById('detailModal').classList.remove('active');">📥 立即鏡像下載至本地</button>
  `;
}

async function viewPureText(workId) {
  const res = await fetch(`${BASE_PATH}/api/works/${workId}/content`);
  const text = await res.text();
  const content = document.getElementById("detailModalContent");
  content.innerHTML = `
    <h4 style="margin-bottom:0.75rem;">抽取的純文字 Markdown</h4>
    <pre style="background:var(--bg-primary); padding:1rem; border-radius:8px; max-height:400px; overflow:auto; font-size:0.85rem; white-space:pre-wrap;">${escapeHtmlText(text || "（尚無純文字）")}</pre>
  `;
}


// === 搜尋結果卡片「…」更多操作下拉選單控制 ===
function toggleBookCardDropdown(btn, event) {
  if (event) event.stopPropagation();
  const wrap = btn.closest(".book-more-wrap");
  if (!wrap) return;
  const menu = wrap.querySelector(".book-dropdown-menu");
  if (!menu) return;

  const isActive = menu.classList.contains("active");
  closeAllDropdowns();

  if (!isActive) {
    menu.classList.add("active");
  }
}

function closeAllBookDropdowns() {
  document.querySelectorAll(".book-dropdown-menu.active").forEach(m => m.classList.remove("active"));
}

function closeAllDropdowns() {
  closeAllShelfDropdowns();
  closeAllBookDropdowns();
}

// 全域點選或滾動時自動關閉所有卡片下拉選單
document.addEventListener("click", (e) => {
  if (!e.target.closest(".shelf-more-wrap") && !e.target.closest(".book-more-wrap")) {
    closeAllDropdowns();
  }
});
document.addEventListener("scroll", closeAllDropdowns, true);
