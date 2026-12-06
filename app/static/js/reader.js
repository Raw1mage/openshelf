// openshelf 線上閱讀器核心控制器（支援單頁/雙頁排版、邊緣觸發翻頁與懸浮快速滑桿）

const getBasePath = () => {
  const path = window.location.pathname;
  // 遷移到 dockerlab 後對外前綴為 /openshelf；/libgen 保留向下相容。
  // gateway 不 strip prefix，故前端須用當前 URL 前綴組 API URL。
  if (path.startsWith("/openshelf")) {
    return "/openshelf";
  }
  if (path.startsWith("/libgen")) {
    return "/libgen";
  }
  return "";
};

const BASE_PATH = getBasePath();
const urlParams = new URLSearchParams(window.location.search);
const workId = urlParams.get("work_id");

let pdfDoc = null;
let epubBook = null;
let epubRendition = null;
let currentPageNum = 1;
let totalPagesCount = 1;
let currentScale = 1.25;
let isRendering = false;
let pageRenderingQueue = null;
let bookFormat = "pdf";
let isSpreadMode = false;

let bookTitle = "";

if (!workId) {
  showCustomAlert({
    title: "提示",
    message: "未指定書籍 ID！即將返回圖書館首頁。",
    type: "warning",
    icon: "⚠️"
  }).then(() => {
    window.location.href = `${BASE_PATH}/`;
  });
}

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadBookMetadata();
  initControls();
});
