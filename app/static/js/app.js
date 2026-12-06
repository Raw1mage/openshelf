// openshelf 繁體中文前端控制器（全自動統一聚合檢索、斷點續傳背景監控與動態最小化）

const getBasePath = () => {
  const path = window.location.pathname;
  // 遷移到 dockerlab 後對外前綴為 /openshelf；/libgen 保留向下相容。
  // gateway 不 strip prefix，故前端須用當前 URL 前綴組 API URL，否則
  // ${BASE_PATH}/api/... 會脫離已發布的 gateway route 而 404。
  if (path.startsWith("/openshelf")) {
    return "/openshelf";
  }
  if (path.startsWith("/libgen")) {
    return "/libgen";
  }
  return "";
};

const BASE_PATH = getBasePath();
let currentFilters = {
  format: "all",
  language: "all"
};
let currentSort = "relevance";
let currentPage = 1;
let currentResults = [];
let selectedMd5s = new Set();
let queuePollInterval = null;
let cachedJobsByMd5 = new Map();
// 記錄各公網卡片「上一次已渲染」的佇列狀態指紋，供輪詢時做差量比對（避免無條件全量重繪）
let renderedCardSigByMd5 = new Map();

// 全域 Modal / 獨立頁切換管理器（支援頂部導航列直接無縫切換、互斥關閉與高亮）
function closeAllModals() {
  const allModalIds = ["queueModal", "uploadModal", "detailModal", "settingsModal", "collectionsModal", "quickCollectionModal", "queueCollectionModal", "bookstallModal"];
  allModalIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.remove("active", "in-detail-view", "in-shelf-view");
  });
  document.querySelectorAll(".header-actions .btn").forEach(b => b.classList.remove("active-nav"));
}

function toggleModal(modalId, openCallback, navBtnId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  const isAlreadyActive = modal.classList.contains("active");

  // 1. 關閉所有現有開啟之 Modal
  closeAllModals();

  // 2. 若先前未開啟，則開啟目標 Modal 並啟動對應回呼與高亮
  if (!isAlreadyActive) {
    if (openCallback) openCallback();
    modal.classList.add("active");
    if (navBtnId) {
      const navBtn = document.getElementById(navBtnId);
      if (navBtn) navBtn.classList.add("active-nav");
    }
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initEventListeners();
  startQueuePolling();
});

function initEventListeners() {
  const searchInput = document.getElementById("searchInput");
  const searchBtn = document.getElementById("searchBtn");

  searchBtn.addEventListener("click", () => {
    currentPage = 1;
    handleSearch();
  });

  searchInput.addEventListener("keyup", (e) => {
    if (e.key === "Enter") {
      currentPage = 1;
      handleSearch();
    }
  });

  // 排序下拉選單
  const sortSelect = document.getElementById("sortSelect");
  if (sortSelect) {
    sortSelect.addEventListener("change", (e) => {
      currentSort = e.target.value;
      applySortAndRender();
    });
  }

  // 去重切換開關（不重打後端 API，即時切換分組／展開檢視）
  const dedupeToggle = document.getElementById("dedupeToggle");
  if (dedupeToggle) {
    dedupeToggle.addEventListener("change", (e) => {
      if (typeof setDedupeEnabled === "function") {
        setDedupeEnabled(Boolean(e.target.checked));
      }
    });
  }

  // 篩選按鈕群
  document.querySelectorAll(".filter-chip").forEach(chip => {
    chip.addEventListener("click", (e) => {
      const type = chip.dataset.type;
      const val = chip.dataset.val;

      document.querySelectorAll(`.filter-chip[data-type="${type}"]`).forEach(c => c.classList.remove("active"));
      chip.classList.add("active");

      currentFilters[type] = val;
      currentPage = 1;
      
      const query = searchInput.value.trim();
      if (query) {
        handleSearch();
      }
    });
  });

  // 全選 Checkbox
  const selectAllCheckbox = document.getElementById("selectAllCheckbox");
  selectAllCheckbox.addEventListener("change", (e) => {
    const checked = e.target.checked;
    selectedMd5s.clear();
    document.querySelectorAll(".book-select-checkbox").forEach(cb => {
      cb.checked = checked;
      if (checked) {
        selectedMd5s.add(cb.dataset.md5);
      }
    });
    updateBatchBar();
  });

  // 批次下載按鈕
  document.getElementById("batchDownloadBtn").addEventListener("click", triggerBatchDownload);

  // 點選 Logo 回到首頁並關閉所有 Modal
  const logoContainer = document.querySelector(".logo-container");
  if (logoContainer) {
    logoContainer.addEventListener("click", (e) => {
      e.preventDefault();
      closeAllModals();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }


  initQueueListeners();
  initUploadListeners();
  initSettingsListeners();
  initCollectionsListeners();
  initBookstallListeners();

  // 手機端全版獨立頁返回按鈕 (Mobile Back Buttons)
  const bindMobileBack = (btnId, handler) => {
    const btn = document.getElementById(btnId);
    if (btn) btn.addEventListener("click", handler);
  };
  bindMobileBack("queueMobileBackBtn", closeAllModals);
  bindMobileBack("uploadMobileBackBtn", closeAllModals);
  bindMobileBack("detailMobileBackBtn", () => document.getElementById("detailModal").classList.remove("active"));
  bindMobileBack("settingsMobileBackBtn", closeAllModals);
  bindMobileBack("quickMobileBackBtn", () => document.getElementById("quickCollectionModal").classList.remove("active"));
  bindMobileBack("queueColMobileBackBtn", () => document.getElementById("queueCollectionModal").classList.remove("active"));
  bindMobileBack("collectionsMobileBackBtn", () => {
    const colModal = document.getElementById("collectionsModal");
    if (colModal.classList.contains("in-detail-view")) {
      colModal.classList.remove("in-detail-view");
    } else {
      closeAllModals();
    }
  });
  bindMobileBack("bookstallMobileBackBtn", () => {
    const bModal = document.getElementById("bookstallModal");
    if (bModal.classList.contains("in-shelf-view")) {
      bModal.classList.remove("in-shelf-view");
    } else {
      closeAllModals();
    }
  });
  bindMobileBack("bookstallBackToTreeBtn", () => {
    document.getElementById("bookstallModal").classList.remove("in-shelf-view");
  });


  // 詳情 Modal
  document.getElementById("closeDetailBtn").addEventListener("click", () => {
    document.getElementById("detailModal").classList.remove("active");
  });
}

function getFormatTag(format) {
  if (format === "pdf_born_digital") return '<span class="tag tag-pdf-born" title="原生 PDF (數位原版)">📕</span>';
  if (format === "pdf_scanned") return '<span class="tag tag-pdf-scan" title="掃描版 PDF (影像掃描)">📷</span>';
  if (format === "epub") return '<span class="tag tag-epub" title="EPUB 電子書 (流式排版)">📗</span>';
  return '<span class="tag tag-pdf-born" title="PDF 文件">📕</span>';
}


function openReader(workId) {
  window.open(`${BASE_PATH}/reader?work_id=${workId}`, "_blank");
}

// 只轉 & < > " —— 刻意「不轉」單引號 '。
//
// 適用：
//   1. HTML 文字節點           <span>${escapeHtmlText(t)}</span>
//   2. 雙引號屬性值            title="${escapeHtmlText(t)}"
//
// 不適用（會被截斷 / 產生 SyntaxError）：
//   1. 單引號屬性值            title='${escapeHtmlText(t)}'        ← ' 未跳脫
//   2. inline onclick 內的 JS 字串參數
//                              onclick="fn('${escapeHtmlText(t)}')"  ← ' 未跳脫
//
// 上述兩種情境一律改用 escapeJsArg()（定義於本函式下方）。
// 實據：書名 "Silberschatz's ..." 曾使書單選單完全打不開（76efe94 / af13682）。
function escapeHtmlText(str) {
  if (!str) return "";
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// 用於 inline onclick 內的「JS 單引號字串」參數，例如 onclick="fn('${escapeJsArg(t)}')"。
// escapeHtmlText 不足以勝任：HTML 屬性會先被解碼再交給 JS parser，所以把 ' 轉成 &#39;
// 解碼後仍是 '，照樣截斷字串（實測："Silberschatz's ..." 觸發 SyntaxError，選單完全打不開）。
// 正解是先做 JS 字面值跳脫，再做 HTML 屬性跳脫——順序不可顛倒。
function escapeJsArg(str) {
  if (!str) return "";
  return String(str)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
