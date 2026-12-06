// 下載觸發、收書佇列監控、佇列書單歸戶、拖曳拉伸與手動上傳事件

function initQueueListeners() {
  // 下載佇列 Modal 事件（展開、關閉、縮小在背景運作）
  const openQueueBtn = document.getElementById("openQueueBtn");
  const minimizeQueueBtn = document.getElementById("minimizeQueueBtn");
  if (openQueueBtn) {
    openQueueBtn.addEventListener("click", () => toggleModal("queueModal", refreshQueueModal, "openQueueBtn"));
  }
  if (minimizeQueueBtn) {
    minimizeQueueBtn.addEventListener("click", closeAllModals);
  }

  // 點選 modal 以外任何地方自動縮小（僅桌面端有效）
  document.addEventListener("mousedown", (e) => {
    if (window.innerWidth <= 768) return;
    const queueModal = document.getElementById("queueModal");
    if (!queueModal || !queueModal.classList.contains("active")) return;
    const card = document.getElementById("queueModalCard");
    if (card && !card.contains(e.target) && openQueueBtn && !openQueueBtn.contains(e.target)) {
      closeAllModals();
    }
  });

  // 初始化收書佇列拖曳、拉伸與 LocalStorage 偏好記憶
  initQueueModalDragAndResize();

  const clearCompletedBtn = document.getElementById("clearCompletedBtn");
  if (clearCompletedBtn) {
    clearCompletedBtn.addEventListener("click", async () => {
      try {
        const res = await fetch(`${BASE_PATH}/api/crawler/jobs/clear-completed`, { method: "POST" });
        if (res.ok) {
          refreshQueueModal();
        }
      } catch (err) {
        console.error("清理失敗:", err);
      }
    });
  }

}

function initUploadListeners() {
  const uploadModal = document.getElementById("uploadModal");
  // 手動上傳 Modal
  const openUploadBtn = document.getElementById("openUploadBtn");
  const closeUploadBtn = document.getElementById("closeUploadBtn");
  const uploadForm = document.getElementById("uploadForm");
  const fileInput = document.getElementById("fileInput");
  const dropZone = document.getElementById("dropZone");

  if (openUploadBtn) openUploadBtn.addEventListener("click", () => toggleModal("uploadModal", null, "openUploadBtn"));
  if (closeUploadBtn) closeUploadBtn.addEventListener("click", closeAllModals);


  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files.length > 0) {
      fileInput.files = e.dataTransfer.files;
      document.getElementById("fileSelectNotice").innerText = `已選擇: ${fileInput.files[0].name}`;
    }
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files.length > 0) {
      document.getElementById("fileSelectNotice").innerText = `已選擇: ${fileInput.files[0].name}`;
    }
  });

  uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!fileInput.files.length) {
      showCustomAlert({
        title: "提示",
        message: "請先選擇要上傳的 PDF 或 EPUB 檔案！",
        icon: "⚠️",
        type: "warning",
        anchor: document.getElementById("dropZone") || document.getElementById("uploadSubmitBtn")
      });
      return;
    }

    const formData = new FormData();
    formData.append("file", fileInput.files[0]);
    const titleVal = document.getElementById("uploadTitle").value.trim();
    const authorVal = document.getElementById("uploadAuthor").value.trim();
    if (titleVal) formData.append("custom_title", titleVal);
    if (authorVal) formData.append("custom_author", authorVal);

    const submitBtn = document.getElementById("uploadSubmitBtn");
    submitBtn.innerText = "解析與入庫中...";
    submitBtn.disabled = true;

    try {
      const res = await fetch(`${BASE_PATH}/api/upload`, {
        method: "POST",
        body: formData
      });
      if (!res.ok) throw new Error("上傳失敗");
      const data = await res.json();
      uploadModal.classList.remove("active");
      uploadForm.reset();
      document.getElementById("fileSelectNotice").innerText = "點選或將檔案拖曳至此處";
      showCustomAlert({
        title: "入庫成功",
        message: `《${data.title}》已成功入庫！`,
        icon: "✅",
        type: "success",
        anchor: document.getElementById("openUploadBtn")
      });
      handleSearch();
    } catch (err) {
      showCustomAlert({
        title: "上傳解析失敗",
        message: `上傳解析失敗: ${err.message}`,
        icon: "❌",
        type: "error",
        anchor: document.getElementById("uploadSubmitBtn")
      });
    } finally {
      submitBtn.innerText = "開始上傳與自動解析";
      submitBtn.disabled = false;
    }
  });

}

async function triggerSingleDownload(md5) {
  const item = currentResults.find(r => r.md5 === md5);
  if (!item) return;

  const btn = document.getElementById(`btn-dl-${md5}`);
  if (btn) {
    btn.innerText = "加入佇列中...";
    btn.disabled = true;
  }

  try {
    const res = await fetch(`${BASE_PATH}/api/crawler/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        md5: item.md5,
        title: item.title,
        authors: item.authors_display,
        extension: item.extension || "pdf",
        mirror_links: item.mirror_links || [],
        publication_year: item.publication_year ?? null
      })
    });
    if (!res.ok) throw new Error("加入下載失敗");
    const job = await res.json();
    if (btn) {
      btn.innerText = "⏳ 正在鏡像...";
    }
    openQueueModal();
  } catch (err) {
    showCustomAlert({
      title: "下載失敗",
      message: `鏡像下載啟動失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: btn
    });
    if (btn) {
      btn.innerText = "📥 鏡像收書";
      btn.disabled = false;
    }
  }
}

async function triggerBatchDownload() {
  if (selectedMd5s.size === 0) return;

  const itemsToDownload = [];
  for (const md5 of selectedMd5s) {
    const item = currentResults.find(r => r.md5 === md5);
    if (item) {
      itemsToDownload.push({
        md5: item.md5,
        title: item.title,
        authors: item.authors_display,
        extension: item.extension || "pdf",
        mirror_links: item.mirror_links || [],
        publication_year: item.publication_year ?? null
      });
    }
  }

  try {
    const res = await fetch(`${BASE_PATH}/api/crawler/batch-download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: itemsToDownload })
    });
    if (!res.ok) throw new Error("批次下載失敗");
    const data = await res.json();
    selectedMd5s.clear();
    updateBatchBar();
    openQueueModal();
    showCustomAlert({
      title: "已加入下載佇列",
      message: `已成功將 <b>${data.enqueued_count}</b> 本書籍加入本地鏡像下載佇列！`,
      icon: "📥",
      type: "success",
      anchor: document.getElementById("batchDownloadBtn") || document.getElementById("openQueueBtn")
    });
  } catch (err) {
    showCustomAlert({
      title: "批次下載失敗",
      message: `批次下載失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: document.getElementById("batchDownloadBtn")
    });
  }
}


function openQueueModal() {
  document.getElementById("queueModal").classList.add("active");
  refreshQueueModal();
}

async function refreshQueueModal() {
  const queueList = document.getElementById("queueList");
  const openQueueBtn = document.getElementById("openQueueBtn");
  const queueBadge = document.getElementById("queueBadge");
  const queueIcon = document.getElementById("queueIcon");
  const queueLabel = document.getElementById("queueLabel");
  const queueMiniBar = document.getElementById("queueMiniBar");
  const queueMiniProgress = document.getElementById("queueMiniProgress");

  try {
    const res = await fetch(`${BASE_PATH}/api/crawler/jobs`);
    const jobs = await res.json();

    cachedJobsByMd5.clear();
    for (const j of jobs || []) {
      if (j.md5) {
        cachedJobsByMd5.set(j.md5.toLowerCase(), j);
      }
    }

    const allJobs = jobs || [];
    const totalCount = allJobs.length;
    const activeJobs = allJobs.filter(j => j.status === "queued" || j.status === "downloading" || j.status === "ingesting");
    const activeCount = activeJobs.length;
    queueBadge.innerText = totalCount;

    // 動態頂部 Header 微進度指示器
    let avgProgress = 0;
    let statusText = "收書佇列";
    if (activeCount > 0) {
      openQueueBtn.classList.add("downloading");
      queueIcon.classList.add("pulse-anim");
      queueMiniBar.style.display = "block";
      
      const downloadingJob = activeJobs.find(j => j.status === "downloading") || activeJobs[0];
      avgProgress = downloadingJob ? downloadingJob.progress_percent : 0;
      queueMiniProgress.style.width = `${avgProgress}%`;
      statusText = downloadingJob.status === "downloading" ? `下載中 (${avgProgress}%)` : `排隊中`;
      openQueueBtn.title = `收書佇列：${statusText}`;
      if (queueLabel) queueLabel.innerText = statusText;
    } else {
      openQueueBtn.classList.remove("downloading");
      queueIcon.classList.remove("pulse-anim");
      queueMiniBar.style.display = "none";
      openQueueBtn.title = `收書佇列 (${totalCount})`;
      if (queueLabel) queueLabel.innerText = `收書佇列`;
    }

    try {
      localStorage.setItem("cms_queue_count", totalCount);
      localStorage.setItem("cms_queue_active_count", activeCount);
      localStorage.setItem("cms_queue_label", statusText);
      localStorage.setItem("cms_queue_progress", avgProgress);
    } catch (e) {}

    // 若首頁當前正在呈現檢索結果，僅對佇列狀態真的變動的卡片做差量原地更新（方案 B），
    // 不再無條件 applySortAndRender() 全量重繪，以免毀掉使用者的勾選、已開啟的下拉選單與焦點
    if (currentResults && currentResults.length > 0 && document.getElementById("resultsHeader").style.display !== "none") {
      patchChangedLiveCards();
    }

    // 若開啟了本機同步，檢查是否有剛完成且尚未保存至本機磁碟的任務
    if (localStorage.getItem("cms_auto_download_local") === "true") {
      let syncedSet;
      try {
        syncedSet = new Set(JSON.parse(localStorage.getItem("cms_synced_local_jobs") || "[]"));
      } catch (e) { syncedSet = new Set(); }

      for (const j of jobs || []) {
        if (j.status === "completed" && j.work_id && !syncedSet.has(j.job_id)) {
          syncedSet.add(j.job_id);
          localStorage.setItem("cms_synced_local_jobs", JSON.stringify(Array.from(syncedSet)));
          autoSyncBookToLocalDisk(j.work_id, j.title, j.format, j.job_id);
        }
      }
    }

    if (!jobs || jobs.length === 0) {
      queueList.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 1.5rem;">目前無下載任務</p>';
      return;
    }

    queueList.innerHTML = jobs.map(j => {
      let statusIconHtml = "";
      if (j.status === "downloading") {
        statusIconHtml = `<span class="queue-status-downloading" style="font-size: 0.95rem; font-weight: 700; color: var(--accent);">${j.progress_percent}%</span>`;
      } else if (j.status === "paused") {
        statusIconHtml = `<span class="queue-status-paused" style="font-size: 0.9rem; font-weight: 600; color: var(--text-muted);">${j.progress_percent}%</span>`;
      } else if (j.status === "ingesting") {
        statusIconHtml = `<span class="queue-status-ingesting pulse-anim" style="font-size: 1.05rem;" title="落地入庫中">⚙️</span>`;
      } else if (j.status === "completed") {
        statusIconHtml = `<span class="queue-status-completed" style="font-size: 1.05rem;" title="已完成並落地本地">✅</span>`;
      } else if (j.status === "failed") {
        statusIconHtml = `<span class="queue-status-failed" style="font-size: 1.05rem;" title="${escapeHtmlText(j.error_message || '下載失敗')}">❌</span>`;
      } else {
        // queued 狀態保持空白無多餘圖示
        statusIconHtml = "";
      }

      const sizeInfo = j.total_bytes > 0 ? `${(j.downloaded_bytes / (1024 * 1024)).toFixed(1)} / ${(j.total_bytes / (1024 * 1024)).toFixed(1)} MB` : "";

      // 書單指定狀態（FR-20260820_234500）——三態必須在畫面上就分得出來：
      //   沒指定         → 不顯示 badge（缺席態本來就該是無聲的）
      //   指定了待歸戶   → 📚 N（還沒寫進 DB，等下載完成）
      //   指定了但失敗   → ⚠️ 帶原因（絕不可與「沒指定」長得一樣）
      const colIds = Array.isArray(j.collection_ids) ? j.collection_ids : [];
      let colBadgeHtml = "";
      if (j.collection_sync_error) {
        colBadgeHtml = `<span style="font-size: 0.75rem; color: #ef4444; border: 1px solid rgba(239,68,68,0.4); border-radius: 4px; padding: 0.05rem 0.35rem;" title="${escapeHtmlText(j.collection_sync_error)}">⚠️ 歸戶失敗</span>`;
      } else if (colIds.length > 0) {
        const pending = j.status !== "completed" || !j.work_id;
        colBadgeHtml = `<span style="font-size: 0.75rem; color: var(--accent); border: 1px solid rgba(99,102,241,0.35); border-radius: 4px; padding: 0.05rem 0.35rem;" title="${pending ? '已指定 ' + colIds.length + ' 個書單，下載完成後自動歸戶' : '已歸入 ' + colIds.length + ' 個書單'}">📚 ${colIds.length}${pending ? ' 待歸戶' : ''}</span>`;
      }
      const isFav = colIds.includes("col_favorites");

      return `
        <div class="queue-item" style="padding: 0.85rem 1rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; font-weight: 700; margin-bottom: 0.25rem;">
            <span style="max-width: 72%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtmlText(j.title)}">《${escapeHtmlText(j.title)}》</span>
            <span style="display: flex; align-items: center; gap: 0.35rem;">${colBadgeHtml}${statusIconHtml}</span>
          </div>
          <div style="font-size: 0.8rem; color: var(--text-secondary); display: flex; justify-content: space-between; margin-bottom: 0.5rem;">
            <span>MD5: ${j.md5}</span>
            <span>${sizeInfo}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 0.75rem;">
            <div class="progress-bar-bg" style="flex: 1; margin: 0;">
              <div class="progress-bar-fill" style="width: ${j.progress_percent}%;"></div>
            </div>
            <div style="display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0;">
              <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1; ${isFav ? 'color: #f59e0b; border-color: rgba(245,158,11,0.5);' : ''}" onclick="toggleQueueFavorite('${j.job_id}')" title="${isFav ? '從我的最愛移除' : '一鍵加入 ★ 我的最愛'}">${isFav ? '★' : '☆'}</button>
              <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1;" onclick="openQueueCollection('${j.job_id}', '${escapeJsArg(j.title)}')" title="指定歸屬書單">📚</button>
              ${j.status === "queued" ? `
                <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1;" onclick="startJob('${j.job_id}')" title="開始下載">▶️</button>
              ` : ""}
              ${j.status === "downloading" ? `
                <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1;" onclick="pauseJob('${j.job_id}')" title="暫停">⏸️</button>
              ` : ""}
              ${j.status === "paused" ? `
                <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1;" onclick="resumeJob('${j.job_id}')" title="繼續">▶️</button>
              ` : ""}
              ${j.status === "failed" ? `
                <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1;" onclick="retryJob('${j.job_id}')" title="重試">🔄</button>
              ` : ""}
              ${j.status !== "completed" ? `
                <button class="btn btn-outline" style="padding: 0.25rem 0.55rem; font-size: 0.95rem; line-height: 1; color: #ef4444; border-color: rgba(239,68,68,0.4);" onclick="deleteJob('${j.job_id}')" title="刪除">🗑️</button>
              ` : ""}
              ${j.status === "completed" && j.work_id ? `
                <button class="btn btn-secondary" style="padding: 0.25rem 0.65rem; font-size: 0.95rem; line-height: 1;" onclick="saveSingleBookToLocalDisk('${j.work_id}', '${escapeJsArg(j.title)}', '${j.format || 'pdf'}')" title="下載保存至本機硬碟">📥</button>
                <button class="btn btn-primary" style="padding: 0.25rem 0.65rem; font-size: 0.95rem; line-height: 1;" onclick="openReader('${j.work_id}')" title="線上閱讀">📖</button>
              ` : ""}
            </div>
          </div>
        </div>
      `;
    }).join("");
  } catch (err) {
    queueList.innerHTML = `<div style="color:#ef4444;">更新任務失敗: ${err.message}</div>`;
  }
}

function startQueuePolling() {
  if (queuePollInterval) clearInterval(queuePollInterval);
  queuePollInterval = setInterval(async () => {
    try {
      await refreshQueueModal();
    } catch (e) {}
  }, 2500);
}


async function startJob(jobId) {
  try {
    await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/start`, { method: "POST" });
    refreshQueueModal();
  } catch (err) {
    console.error("啟動失敗:", err);
  }
}

async function pauseJob(jobId) {
  try {
    await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/pause`, { method: "POST" });
    refreshQueueModal();
  } catch (err) {
    console.error("暫停失敗:", err);
  }
}

async function resumeJob(jobId) {
  try {
    await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/resume`, { method: "POST" });
    refreshQueueModal();
  } catch (err) {
    console.error("繼續失敗:", err);
  }
}

async function deleteJob(jobId) {
  try {
    await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/delete`, { method: "POST" });
    refreshQueueModal();
  } catch (err) {
    console.error("刪除失敗:", err);
  }
}

async function retryJob(jobId) {
  try {
    await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/retry`, { method: "POST" });
    refreshQueueModal();
  } catch (err) {
    console.error("重試失敗:", err);
  }
}


function initQueueModalDragAndResize() {
  const card = document.getElementById("queueModalCard");
  const header = document.getElementById("queueModalHeader");
  if (!card || !header) return;

  const STORAGE_KEY = "cms_queue_modal_pos";

  function loadBounds() {
    try {
      const savedStr = localStorage.getItem(STORAGE_KEY);
      if (!savedStr) return;
      const saved = JSON.parse(savedStr);
      if (saved && typeof saved.left === "number" && typeof saved.top === "number") {
        const left = Math.max(10, Math.min(window.innerWidth - 120, saved.left));
        const top = Math.max(10, Math.min(window.innerHeight - 100, saved.top));
        card.style.position = "fixed";
        card.style.left = left + "px";
        card.style.top = top + "px";
        card.style.margin = "0";

        if (saved.width && saved.height) {
          const width = Math.max(380, Math.min(window.innerWidth - 20, saved.width));
          const height = Math.max(250, Math.min(window.innerHeight - 20, saved.height));
          card.style.width = width + "px";
          card.style.height = height + "px";
        }
      }
    } catch (e) {}
  }

  function saveBounds() {
    const rect = card.getBoundingClientRect();
    const data = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {}
  }

  // 載入既有記憶偏好
  loadBounds();

  // 拖曳功能
  let isDragging = false;
  let startX = 0, startY = 0;
  let initialLeft = 0, initialTop = 0;

  header.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;

    isDragging = true;
    const rect = card.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    initialLeft = rect.left;
    initialTop = rect.top;

    card.style.position = "fixed";
    card.style.left = initialLeft + "px";
    card.style.top = initialTop + "px";
    card.style.margin = "0";

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    e.preventDefault();
  });

  function onMouseMove(e) {
    if (!isDragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    const newLeft = Math.max(0, Math.min(window.innerWidth - card.offsetWidth, initialLeft + dx));
    const newTop = Math.max(0, Math.min(window.innerHeight - card.offsetHeight, initialTop + dy));

    card.style.left = newLeft + "px";
    card.style.top = newTop + "px";
  }

  function onMouseUp() {
    if (!isDragging) return;
    isDragging = false;
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
    saveBounds();
  }

  // 視窗尺寸拉伸監聽
  if (window.ResizeObserver) {
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        saveBounds();
      }, 250);
    });
    ro.observe(card);
  }
}


// === 下載佇列指定書單（FR-20260820_234500）===
// ⚠ 刻意**不重用** openQuickCollection / saveQuickCollections：
// 那兩個函式開頭都是 `if (isChromeExtensionAvailable) { ... }`，extension 可用時
// 直接吃 Chrome 書籤資料夾樹並 return，後端 /api/collections 整段不會執行——
// 於是使用者選到的根本不是書單，寫回來的 id 也不是 collection_id。
// 對本 FR 而言那是**壞的資料來源**，不是慢的資料來源。以下路徑只認後端書單。
let queueColTargetJobId = null;
let queueColReqId = 0;

async function openQueueCollection(jobId, title) {
  queueColTargetJobId = jobId;
  const modal = document.getElementById("queueCollectionModal");
  const listEl = document.getElementById("queueCollectionList");
  const subEl = document.getElementById("queueCollectionSubtitle");
  modal.classList.add("active");
  subEl.innerText = `《${title}》`;

  const reqId = ++queueColReqId;
  const isStale = () => reqId !== queueColReqId;

  // 等待 / 空 / 失敗三態必須可區分（沿用 BR-20260820_124500 已建立的形狀）
  listEl.innerHTML = `<p data-queue-col-state="loading" style="color: var(--text-muted); text-align: center; padding: 1rem;">載入書單中…</p>`;
  const t0 = performance.now();
  const slowTimer = setInterval(() => {
    if (isStale()) return clearInterval(slowTimer);
    const el = listEl.querySelector('[data-queue-col-state="loading"]');
    if (!el) return clearInterval(slowTimer);
    el.innerHTML = `載入書單中…<br><span style="font-size: 0.82rem;">已等待 ${Math.round((performance.now() - t0) / 1000)} 秒，後端回應較慢</span>`;
  }, 1000);

  try {
    const [colsRes, jobRes] = await Promise.all([
      fetch(`${BASE_PATH}/api/collections`),
      fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}`)
    ]);
    if (!colsRes.ok) throw new Error(`書單清單 HTTP ${colsRes.status}`);
    if (!jobRes.ok) throw new Error(`任務狀態 HTTP ${jobRes.status}`);

    const collections = await colsRes.json();
    const job = await jobRes.json();
    if (isStale()) { clearInterval(slowTimer); return; }
    clearInterval(slowTimer);

    const assigned = new Set(Array.isArray(job.collection_ids) ? job.collection_ids : []);

    if (!Array.isArray(collections) || collections.length === 0) {
      listEl.innerHTML = `<p data-queue-col-state="empty" style="color: var(--text-muted); text-align: center; padding: 1rem;">📖 尚未建立任何個人書單<br><span style="font-size: 0.82rem;">可到「📚 個人書單」建立新書單後再回來指定</span></p>`;
      return;
    }

    const errHtml = job.collection_sync_error
      ? `<p style="font-size: 0.8rem; color: #ef4444; margin: 0 0 0.5rem;">⚠️ 上次歸戶失敗：${escapeHtmlText(job.collection_sync_error)}</p>`
      : "";

    listEl.innerHTML = errHtml + collections.map(c => `
        <label class="quick-col-row">
          <span style="display: flex; align-items: center; gap: 0.5rem;">
            <span>${c.icon || '📚'}</span>
            <span style="font-weight: 600;">${escapeHtmlText(c.name)}</span>
          </span>
          <input type="checkbox" class="queue-col-checkbox" data-col-id="${c.collection_id}" ${assigned.has(c.collection_id) ? 'checked' : ''} style="width: 18px; height: 18px; cursor: pointer;">
        </label>
      `).join("");
  } catch (err) {
    clearInterval(slowTimer);
    if (isStale()) return;
    listEl.innerHTML = `<p data-queue-col-state="error" style="color: #ef4444; text-align: center; padding: 1rem;">⚠️ 載入書單失敗<br><span style="font-size: 0.82rem;">${escapeHtmlText(err && err.message ? err.message : String(err))}</span></p>`;
  }
}

async function saveQueueCollections() {
  if (!queueColTargetJobId) return;
  const ids = Array.from(document.querySelectorAll(".queue-col-checkbox"))
    .filter(cb => cb.checked)
    .map(cb => cb.dataset.colId);
  await assignQueueCollections(queueColTargetJobId, ids);
  document.getElementById("queueCollectionModal").classList.remove("active");
  queueColTargetJobId = null;
}

async function toggleQueueFavorite(jobId) {
  // R1：★ 我的最愛必須一鍵可及，不要求使用者展開選單再找。
  try {
    const res = await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}`);
    if (!res.ok) throw new Error(`任務狀態 HTTP ${res.status}`);
    const job = await res.json();
    const ids = new Set(Array.isArray(job.collection_ids) ? job.collection_ids : []);
    if (ids.has("col_favorites")) ids.delete("col_favorites");
    else ids.add("col_favorites");
    await assignQueueCollections(jobId, Array.from(ids));
  } catch (err) {
    showCustomAlert({ title: "操作失敗", message: String(err && err.message ? err.message : err), icon: "❌", type: "error" });
  }
}

async function assignQueueCollections(jobId, collectionIds) {
  // 失敗必須出聲。靜默 catch 會讓「指定成功」與「指定被拒（書單已刪 / job 不見了）」
  // 共用同一個輸出——那正是本 FR 要消滅的失效類別。
  const res = await fetch(`${BASE_PATH}/api/crawler/jobs/${jobId}/collections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ collection_ids: collectionIds })
  });
  let payload = null;
  try { payload = await res.json(); } catch (e) { payload = null; }

  if (!res.ok) {
    const detail = payload && payload.detail ? payload.detail : `HTTP ${res.status}`;
    showCustomAlert({ title: "指定書單失敗", message: String(detail), icon: "⚠️", type: "error" });
    await refreshQueueModal();
    return null;
  }

  // applied=true（已寫進 DB，R4 即時生效）與 pending=true（只記下意圖，待下載完成）
  // 必須讓使用者看得出差別。
  if (payload && payload.collection_sync_error) {
    showCustomAlert({ title: "部分書單未寫入", message: String(payload.collection_sync_error), icon: "⚠️", type: "error" });
  }
  await refreshQueueModal();
  return payload;
}

