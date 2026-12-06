// PDF.js 與 EPUB.js 閱讀渲染引擎與進度同步

async function loadBookMetadata() {
  try {
    const res = await fetch(`${BASE_PATH}/api/works/${workId}`);
    if (!res.ok) throw new Error("無法讀取書籍資料");
    const data = await res.json();
    bookTitle = data.title;

    document.getElementById("readerTitle").innerText = `《${data.title}》`;
    document.title = `閱讀: ${data.title} — CMS圖書館`;

    const fileUrl = `${BASE_PATH}/api/files/${workId}/raw`;
    const initialPage = data.reading_state ? (data.reading_state.last_page || 1) : 1;

    // 設定 Header 下載全檔按鈕
    const downloadBtn = document.getElementById("downloadFullBtn");
    if (downloadBtn) {
      downloadBtn.href = fileUrl;
      downloadBtn.setAttribute("download", `${data.title || "book"}`);
    }

    let isEpub = false;
    for (const mf of data.manifestations || []) {
      if (mf.format === "epub") {
        isEpub = true;
        break;
      }
    }

    if (isEpub) {
      bookFormat = "epub";
      initEpubReader(fileUrl, initialPage);
    } else {
      bookFormat = "pdf";
      initPdfReader(fileUrl, initialPage);
    }
  } catch (err) {
    showCustomAlert({
      title: "載入失敗",
      message: `書籍載入失敗: ${err.message}`,
      type: "error",
      icon: "❌"
    });
  }
}

async function initPdfReader(url, initialPage) {
  document.getElementById("pdfViewer").style.display = "flex";
  document.getElementById("epubViewer").style.display = "none";
  document.getElementById("readerTitle").innerText = bookTitle ? `《${bookTitle}》` : "正在載入 PDF 檔案...";

  try {
    const loadingTask = pdfjsLib.getDocument({
      url: url,
      cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/"
    });
    pdfDoc = await loadingTask.promise;
    totalPagesCount = pdfDoc.numPages;
    document.getElementById("totalPages").innerText = totalPagesCount;
    document.getElementById("readerTitle").innerText = `《${bookTitle}》`;

    // 手機端預設最適螢幕寬度比例
    if (window.innerWidth <= 768) {
      try {
        const firstPage = await pdfDoc.getPage(1);
        const unscaledVp = firstPage.getViewport({ scale: 1.0 });
        currentScale = Math.min(2.5, Math.max(0.6, (window.innerWidth - 12) / unscaledVp.width));
      } catch (e) {
        currentScale = 0.95;
      }
    }

    // 初始化底部滑桿
    const pageSlider = document.getElementById("pageSlider");
    pageSlider.min = 1;
    pageSlider.max = totalPagesCount;
    document.getElementById("scrubberMax").innerText = totalPagesCount;

    currentPageNum = Math.min(Math.max(1, initialPage), totalPagesCount);
    renderPdfPage(currentPageNum);
    showUI(2000);
  } catch (err) {
    console.error("PDF 渲染錯誤:", err);
    document.getElementById("pdfViewer").innerHTML = `
      <div style="color: #ef4444; padding: 2rem; background: var(--bg-secondary); border-radius: 8px; text-align: center;">
        <h3>⚠️ PDF 載入失敗</h3>
        <p style="margin-top: 0.5rem; color: var(--text-secondary);">${err.message}</p>
        <a href="${url}" class="btn btn-primary" style="margin-top: 1rem; display: inline-block;">📥 改以瀏覽器下載閱讀</a>
      </div>
    `;
  }
}

async function renderPdfPage(num) {
  if (!pdfDoc) return;
  isRendering = true;

  const canvas1 = document.getElementById("pdfCanvas1");
  const canvas2 = document.getElementById("pdfCanvas2");

  if (!isSpreadMode) {
    // === 單頁模式 ===
    canvas2.style.display = "none";
    try {
      const page = await pdfDoc.getPage(num);
      const ctx = canvas1.getContext("2d");
      const viewport = page.getViewport({ scale: currentScale });

      canvas1.height = viewport.height;
      canvas1.width = viewport.width;

      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
    } catch (e) {
      console.error(e);
    }
  } else {
    // === 雙頁跨頁模式 ===
    const leftPageNum = (num % 2 === 1) ? num : Math.max(1, num - 1);
    const rightPageNum = leftPageNum + 1;
    const spreadScale = currentScale * 0.85;

    // 左頁
    try {
      const pageLeft = await pdfDoc.getPage(leftPageNum);
      const ctx1 = canvas1.getContext("2d");
      const vp1 = pageLeft.getViewport({ scale: spreadScale });
      canvas1.height = vp1.height;
      canvas1.width = vp1.width;
      canvas1.style.display = "block";
      await pageLeft.render({ canvasContext: ctx1, viewport: vp1 }).promise;
    } catch (e) {}

    // 右頁
    if (rightPageNum <= totalPagesCount) {
      try {
        const pageRight = await pdfDoc.getPage(rightPageNum);
        const ctx2 = canvas2.getContext("2d");
        const vp2 = pageRight.getViewport({ scale: spreadScale });
        canvas2.height = vp2.height;
        canvas2.width = vp2.width;
        canvas2.style.display = "block";
        await pageRight.render({ canvasContext: ctx2, viewport: vp2 }).promise;
      } catch (e) {}
    } else {
      canvas2.style.display = "none";
    }
  }

  isRendering = false;
  if (pageRenderingQueue !== null) {
    const nextNum = pageRenderingQueue;
    pageRenderingQueue = null;
    renderPdfPage(nextNum);
  }

  // 更新頁碼輸入框與懸浮氣泡
  document.getElementById("pageInput").value = num;
  document.getElementById("pageSlider").value = num;
  
  if (isSpreadMode && num + 1 <= totalPagesCount) {
    const p1 = (num % 2 === 1) ? num : num - 1;
    const p2 = Math.min(p1 + 1, totalPagesCount);
    document.getElementById("scrubberBubble").innerText = `第 ${p1}-${p2} 頁`;
  } else {
    document.getElementById("scrubberBubble").innerText = `第 ${num} 頁`;
  }

  syncProgress(num, totalPagesCount);
}

function queueRenderPage(num) {
  if (isRendering) {
    pageRenderingQueue = num;
  } else {
    renderPdfPage(num);
  }
}

async function initEpubReader(url, initialPage) {
  document.getElementById("pdfViewer").style.display = "none";
  const epubContainer = document.getElementById("epubViewer");
  epubContainer.style.display = "block";
  document.getElementById("readerTitle").innerText = bookTitle ? `《${bookTitle}》` : "正在載入 EPUB 檔案...";

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();

    epubBook = ePub(buffer);
    await epubBook.ready;

    epubRendition = epubBook.renderTo(epubContainer, {
      width: "100%",
      height: "100%",
      spread: isSpreadMode ? "always" : "none",
      flow: "paginated"
    });

    // 綁定 EPUB iframe 內部單擊翻頁、滑動翻頁與雙擊/中央喚醒 UI 事件
    epubRendition.on("rendered", (section, view) => {
      if (view && view.document) {
        let epubTouchStartX = 0;
        let epubTouchStartY = 0;
        let epubTouchStartTime = 0;
        let lastEpubTapTime = 0;
        let lastEpubTapX = 0;
        let lastEpubTapY = 0;

        view.document.addEventListener("touchstart", (e) => {
          if (e.touches.length === 1) {
            epubTouchStartX = e.touches[0].clientX;
            epubTouchStartY = e.touches[0].clientY;
            epubTouchStartTime = Date.now();
          }
        }, { passive: true });

        view.document.addEventListener("touchend", (e) => {
          if (e.changedTouches && e.changedTouches.length === 1) {
            const touch = e.changedTouches[0];
            const now = Date.now();
            const deltaX = touch.clientX - epubTouchStartX;
            const deltaY = touch.clientY - epubTouchStartY;
            const moveDist = Math.hypot(deltaX, deltaY);
            const elapsed = now - epubTouchStartTime;

            // 1. 水平快速滑動翻頁
            if (Math.abs(deltaX) > 40 && Math.abs(deltaY) < 65 && elapsed < 450) {
              if (deltaX < -40) {
                nextPage();
              } else if (deltaX > 40) {
                prevPage();
              }
              lastEpubTapTime = 0;
              return;
            }

            // 2. 單擊 / 雙擊觸控處理
            if (moveDist < 20 && elapsed < 400) {
              const doubleTapDist = Math.hypot(touch.clientX - lastEpubTapX, touch.clientY - lastEpubTapY);
              if (now - lastEpubTapTime < 320 && doubleTapDist < 35) {
                toggleUI();
                lastEpubTapTime = 0;
              } else {
                lastEpubTapTime = now;
                lastEpubTapX = touch.clientX;
                lastEpubTapY = touch.clientY;

                const screenW = view.document.documentElement.clientWidth || window.innerWidth;
                const ratioX = touch.clientX / screenW;
                if (ratioX < 0.35) {
                  prevPage();
                } else if (ratioX > 0.65) {
                  nextPage();
                } else {
                  toggleUI();
                }
              }
            }
          }
        }, { passive: true });

        view.document.addEventListener("click", (e) => {
          const screenW = view.document.documentElement.clientWidth || window.innerWidth;
          const ratioX = e.clientX / screenW;
          if (ratioX < 0.35) {
            prevPage();
          } else if (ratioX > 0.65) {
            nextPage();
          } else {
            toggleUI();
          }
        });

        view.document.addEventListener("dblclick", () => toggleUI());
      }
    });

    // 尋找第一個實際存在且非空/非無效的章節
    let initialTarget = undefined;
    if (epubBook.spine && epubBook.spine.spineItems && epubBook.spine.spineItems.length > 0) {
      for (const item of epubBook.spine.spineItems) {
        if (item && item.href && !item.href.includes("titlepage.xhtml")) {
          initialTarget = item.href;
          break;
        }
      }
    }

    await epubRendition.display(initialTarget);
    showUI(2000);

    epubRendition.themes.default({
      body: {
        color: "#e2e8f0 !important",
        background: "#0f172a !important",
        "font-family": "system-ui, -apple-system, sans-serif !important",
        "line-height": "1.8 !important",
        "padding": "0 1.5rem !important"
      },
      p: {
        color: "#cbd5e1 !important",
        "font-size": "1.1rem !important",
        "margin-bottom": "1.2rem !important"
      },
      h1: { color: "#38bdf8 !important" },
      h2: { color: "#38bdf8 !important" },
      h3: { color: "#38bdf8 !important" },
      a: { color: "#38bdf8 !important" }
    });

    document.getElementById("readerTitle").innerText = `《${bookTitle}》`;

    // 產生章節頁面定位
    epubBook.ready.then(() => {
      return epubBook.locations.generate(1000);
    }).then(() => {
      const total = epubBook.locations.total || 100;
      totalPagesCount = total;
      document.getElementById("totalPages").innerText = total;
      const pageSlider = document.getElementById("pageSlider");
      pageSlider.max = total;
      document.getElementById("scrubberMax").innerText = total;
    });

    epubRendition.on("relocated", location => {
      if (location && location.start) {
        const cfi = location.start.cfi;
        const progress = epubBook.locations.percentageFromCfi(cfi) || 0;
        const pageEst = Math.max(1, Math.round(progress * (epubBook.locations.total || 100)));
        currentPageNum = pageEst;
        document.getElementById("pageInput").value = pageEst;
        document.getElementById("pageSlider").value = pageEst;
        document.getElementById("scrubberBubble").innerText = `進度 ${Math.round(progress * 100)}%`;
        syncProgress(pageEst, epubBook.locations.total || 100);
      }
    });
  } catch (err) {
    console.error("EPUB 載入失敗:", err);
    epubContainer.innerHTML = `
      <div style="color: #ef4444; padding: 2rem; background: var(--bg-secondary); border-radius: 8px; text-align: center;">
        <h3>⚠️ EPUB 載入失敗</h3>
        <p style="margin-top: 0.5rem; color: var(--text-secondary);">${err.message}</p>
        <a href="${url}" class="btn btn-primary" style="margin-top: 1rem; display: inline-block;">📥 改以瀏覽器下載閱讀</a>
      </div>
    `;
  }
}

function prevPage() {
  if (bookFormat === "pdf") {
    const step = isSpreadMode ? 2 : 1;
    if (currentPageNum <= 1) return;
    currentPageNum = Math.max(1, currentPageNum - step);
    queueRenderPage(currentPageNum);
  } else if (epubRendition) {
    epubRendition.prev();
  }
}

function nextPage() {
  if (bookFormat === "pdf") {
    const step = isSpreadMode ? 2 : 1;
    if (currentPageNum >= totalPagesCount) return;
    currentPageNum = Math.min(totalPagesCount, currentPageNum + step);
    queueRenderPage(currentPageNum);
  } else if (epubRendition) {
    epubRendition.next();
  }
}


async function syncProgress(page, total) {
  const ratio = total > 0 ? page / total : 0;
  try {
    await fetch(`${BASE_PATH}/api/progress/${workId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        progress_ratio: ratio,
        last_page: page,
        total_pages: total
      })
    });
  } catch (err) {
    console.error("進度同步失敗:", err);
  }
}

