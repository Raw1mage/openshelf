// 個人書單、書籤匯入匯出與快速加入書單 Popover

function initCollectionsListeners() {
  // 個人書單 Modal 事件
  const openCollectionsBtn = document.getElementById("openCollectionsBtn");
  const closeCollectionsBtn = document.getElementById("closeCollectionsBtn");
  const newCollectionBtn = document.getElementById("newCollectionBtn");
  const exportCollectionsBtn = document.getElementById("exportCollectionsBtn");
  const importCollectionsBtn = document.getElementById("importCollectionsBtn");
  const bookmarkFileInput = document.getElementById("bookmarkFileInput");
  const settingsExportHtmlBtn = document.getElementById("settingsExportHtmlBtn");
  const settingsExportJsonBtn = document.getElementById("settingsExportJsonBtn");
  const settingsImportBtn = document.getElementById("settingsImportBtn");

  if (openCollectionsBtn) openCollectionsBtn.addEventListener("click", () => toggleModal("collectionsModal", openCollectionsModal, "openCollectionsBtn"));
  if (closeCollectionsBtn) closeCollectionsBtn.addEventListener("click", closeAllModals);
  if (newCollectionBtn) newCollectionBtn.addEventListener("click", (e) => createNewCollectionPrompt(e.currentTarget));
  if (exportCollectionsBtn) exportCollectionsBtn.addEventListener("click", (e) => exportCollectionsAsNetscapeHtml(e.currentTarget));
  if (importCollectionsBtn) importCollectionsBtn.addEventListener("click", () => bookmarkFileInput && bookmarkFileInput.click());
  if (settingsExportHtmlBtn) settingsExportHtmlBtn.addEventListener("click", (e) => exportCollectionsAsNetscapeHtml(e.currentTarget));
  if (settingsExportJsonBtn) settingsExportJsonBtn.addEventListener("click", (e) => exportCollectionsAsJson(e.currentTarget));
  if (settingsImportBtn) settingsImportBtn.addEventListener("click", () => bookmarkFileInput && bookmarkFileInput.click());

  if (bookmarkFileInput) {
    bookmarkFileInput.addEventListener("change", async (e) => {
      if (e.target.files && e.target.files.length > 0) {
        await handleImportBookmarkFile(e.target.files[0], importCollectionsBtn);
        e.target.value = "";
      }
    });
  }

  // 快速收藏 Modal 事件
  const closeQuickCollectionBtn = document.getElementById("closeQuickCollectionBtn");
  const saveQuickCollectionBtn = document.getElementById("saveQuickCollectionBtn");
  if (closeQuickCollectionBtn) closeQuickCollectionBtn.addEventListener("click", () => document.getElementById("quickCollectionModal").classList.remove("active"));

  // 佇列指定書單 modal（FR-20260820_234500）
  const closeQueueColBtn = document.getElementById("closeQueueCollectionBtn");
  if (closeQueueColBtn) closeQueueColBtn.addEventListener("click", () => document.getElementById("queueCollectionModal").classList.remove("active"));
  const saveQueueColBtn = document.getElementById("saveQueueCollectionBtn");
  if (saveQueueColBtn) saveQueueColBtn.addEventListener("click", saveQueueCollections);
  if (saveQuickCollectionBtn) saveQuickCollectionBtn.addEventListener("click", saveQuickCollections);

}

// === 個人書單 (Personal Collections) ===
let currentActiveCollectionId = null;
let quickTargetWorkId = null;
let quickTargetWorkTitle = null;
// 遞增序號：使用者連續點不同書籍時，舊的載入回應不得寫進新開的選單
let quickCollectionReqId = 0;


async function openCollectionsModal(targetColId = null) {
  const modal = document.getElementById("collectionsModal");
  modal.classList.add("active");
  modal.classList.remove("in-detail-view");
  await loadCollectionsList(targetColId);
}

function closeCollectionsModal() {
  document.getElementById("collectionsModal").classList.remove("active");
}

async function loadCollectionsList(selectColId = null) {
  const sidebar = document.getElementById("collectionsSidebar");

  // 若已安裝 Chrome 擴充套件，優先走 Chrome 原生書籤樹
  if (isChromeExtensionAvailable) {
    try {
      const extRes = await callExtension("GET_TREE");
      if (extRes.success && extRes.data) {
        const rootTree = extRes.data;
        const folders = (rootTree.children || []).filter(node => !node.url);

        if (folders.length === 0) {
          sidebar.innerHTML = `<p style="color: var(--text-muted); font-size: 0.85rem; padding: 0.5rem;">Chrome「CMS圖書館」書籤資料夾為空</p>`;
          return;
        }

        const activeId = selectColId || currentActiveCollectionId || folders[0].id;
        currentActiveCollectionId = activeId;

        sidebar.innerHTML = folders.map(f => {
          const count = (f.children || []).length;
          return `
            <div class="collection-sidebar-item ${f.id === activeId ? 'active' : ''}" onclick="selectCollection('${f.id}')">
              <span style="display: flex; align-items: center; gap: 0.4rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                <span>📁</span>
                <span>${escapeHtmlText(f.title)}</span>
              </span>
              <span class="collection-count-badge">${count}</span>
            </div>
          `;
        }).join("");

        renderChromeFolderDetail(folders.find(f => f.id === activeId) || folders[0]);
        return;
      }
    } catch (e) {
      console.warn("讀取 Chrome 書籤樹失敗，切換為後端/本地模式:", e);
    }
  }

  // 預設後端/本地資料庫模式
  try {
    const res = await fetch(`${BASE_PATH}/api/collections`);
    if (!res.ok) return;
    const collections = await res.json();
    
    if (collections.length === 0) {
      sidebar.innerHTML = `<p style="color: var(--text-muted); font-size: 0.85rem; padding: 0.5rem;">尚未建立自訂書單</p>`;
      document.getElementById("collectionMainView").innerHTML = `
        <div style="text-align: center; color: var(--text-muted); padding: 3rem;">
          <p style="font-size: 1.2rem;">點擊右上角 ➕ 建立您的第一個書單</p>
        </div>
      `;
      return;
    }

    const activeId = selectColId || currentActiveCollectionId || collections[0].collection_id;
    currentActiveCollectionId = activeId;

    sidebar.innerHTML = collections.map(c => `
      <div class="collection-sidebar-item ${c.collection_id === activeId ? 'active' : ''}" onclick="selectCollection('${c.collection_id}')">
        <span style="display: flex; align-items: center; gap: 0.4rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          <span>${c.icon || '📚'}</span>
          <span>${escapeHtmlText(c.name)}</span>
        </span>
        <span class="collection-count-badge">${c.items_count}</span>
      </div>
    `).join("");

    await loadCollectionDetail(activeId);
  } catch (err) {
    console.error("載入書單失敗:", err);
  }
}

function renderChromeFolderDetail(folderNode) {
  const mainView = document.getElementById("collectionMainView");
  if (!folderNode) return;
  const items = folderNode.children || [];

  mainView.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 0.75rem; margin-bottom: 1rem;">
      <div style="display: flex; align-items: center; gap: 0.5rem;">
        <button class="btn btn-secondary mobile-back-btn" onclick="document.getElementById('collectionsModal').classList.remove('in-detail-view')" title="返回書單列表" style="padding: 0.25rem 0.65rem; font-size: 0.85rem;">⬅️</button>
        <div>
          <h3 style="font-size: 1.3rem; display: flex; align-items: center; gap: 0.4rem; margin: 0;">
            <span>📁</span>
            <span>${escapeHtmlText(folderNode.title)}</span>
          </h3>
          <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 0.25rem;">Chrome 原生書籤資料夾 • 共 ${items.length} 筆書籤</p>
        </div>
      </div>
    </div>

    <div style="display: flex; flex-direction: column; gap: 0.75rem;">
      ${items.length === 0 ? `
        <div style="text-align: center; color: var(--text-muted); padding: 3rem;">
          <p>此 Chrome 資料夾目前為空</p>
          <p style="font-size: 0.85rem; margin-top: 0.5rem;">在搜尋或逛書架時，點擊書籍卡片上的 ⭐ 即可加入</p>
        </div>
      ` : items.map(it => `
        <div class="book-card" style="margin-bottom: 0; align-items: center;">
          <div class="book-main">
            <div class="book-title">${escapeHtmlText(it.title)}</div>
            <div class="book-meta">
              <span class="tag tag-local" title="Chrome 原生書籤">🌐</span>
              <span style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtmlText(it.url)}</span>
            </div>
          </div>
        <div class="book-actions">
            <a class="btn btn-icon btn-primary" href="${it.url}" target="_blank" title="立即閱讀">👁️</a>
            <button class="btn btn-icon btn-outline" onclick="removeChromeBookmark('${it.id}', '${escapeJsArg(it.title)}', event)" title="刪除書籤" style="color: #ef4444;">❌</button>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

async function removeChromeBookmark(bookmarkId, title, event) {
  const anchor = event ? (event.currentTarget || event.target) : null;
  const confirmed = await showCustomConfirm({
    title: "刪除書籤",
    message: `確定要刪除「<b>${escapeHtmlText(title || '此書籤')}</b>」嗎？`,
    confirmText: "確認刪除",
    cancelText: "取消",
    isDanger: true,
    icon: "🗑️",
    anchor: anchor
  });
  if (!confirmed) return;
  await callExtension("REMOVE_BOOKMARK", { bookmarkId });
  await loadCollectionsList(currentActiveCollectionId);
}

async function selectCollection(collectionId) {
  currentActiveCollectionId = collectionId;
  const items = document.querySelectorAll(".collection-sidebar-item");
  items.forEach(el => el.classList.remove("active"));
  document.getElementById("collectionsModal").classList.add("in-detail-view");
  await loadCollectionsList(collectionId);
}

async function loadCollectionDetail(collectionId) {
  const mainView = document.getElementById("collectionMainView");
  try {
    const res = await fetch(`${BASE_PATH}/api/collections/${collectionId}`);
    if (!res.ok) return;
    const col = await res.json();

    const isSystem = col.is_system === 1;
    mainView.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 0.75rem; margin-bottom: 1rem;">
        <div style="display: flex; align-items: center; gap: 0.5rem;">
          <button class="btn btn-secondary mobile-back-btn" onclick="document.getElementById('collectionsModal').classList.remove('in-detail-view')" title="返回書單列表" style="padding: 0.25rem 0.65rem; font-size: 0.85rem;">⬅️</button>
          <div>
            <h3 style="font-size: 1.3rem; display: flex; align-items: center; gap: 0.4rem; margin: 0;">
              <span>${col.icon || '📚'}</span>
              <span>${escapeHtmlText(col.name)}</span>
            </h3>
            <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 0.25rem;">${escapeHtmlText(col.description || '自訂書單')} • 共 ${col.items.length} 本書籍</p>
          </div>
        </div>
        <div style="display: flex; gap: 0.5rem;">
          <button class="btn btn-outline" onclick="renameCollectionPrompt('${col.collection_id}', '${escapeJsArg(col.name)}', event)" title="重命名書單" style="padding: 0.35rem 0.65rem;">✏️</button>
          ${!isSystem ? `<button class="btn btn-outline" onclick="deleteCollectionPrompt('${col.collection_id}', '${escapeJsArg(col.name)}', event)" title="刪除此書單" style="padding: 0.35rem 0.65rem; color: #ef4444;">🗑️</button>` : ''}
        </div>
      </div>

      <div style="display: flex; flex-direction: column; gap: 0.75rem;">
        ${col.items.length === 0 ? `
          <div style="text-align: center; color: var(--text-muted); padding: 3rem;">
            <p>書單目前為空</p>
            <p style="font-size: 0.85rem; margin-top: 0.5rem;">在搜尋或逛書架時，點擊書籍卡片上的 ⭐ 即可加入</p>
          </div>
        ` : col.items.map(it => `
          <div class="book-card" style="margin-bottom: 0;">
            <div class="book-main">
              <div class="book-title">${escapeHtmlText(it.work.title)}</div>
              <div class="book-meta">
                <span class="tag tag-local" title="本地書單藏書">💾</span>
                ${getFormatTag(it.work.format)}
                <span>✍️ ${escapeHtmlText(it.work.authors_display || "未知作者")}</span>
                ${it.work.publication_year ? `<span>• ${it.work.publication_year}年</span>` : ''}
              </div>
            </div>
            <div class="book-actions">
              <button class="btn btn-icon btn-primary" onclick="openReader('${it.work_id}')" title="立即閱讀">📖</button>
              <button class="btn btn-icon btn-outline" onclick="removeBookFromCollection('${col.collection_id}', '${it.work_id}', '${escapeJsArg(it.work.title)}', event)" title="從書單移除" style="color: #ef4444;">❌</button>
            </div>
          </div>
        `).join("")}
      </div>
    `;
  } catch (err) {
    console.error("載入書單詳情失敗:", err);
  }
}

async function createNewCollectionPrompt(eventOrAnchor) {
  const anchor = (eventOrAnchor && eventOrAnchor.currentTarget) ? eventOrAnchor.currentTarget : (eventOrAnchor || document.getElementById("newCollectionBtn"));
  const name = await showCustomPrompt({
    title: "新建個人書單",
    message: "請輸入新書單名稱（例如：科幻經典、待讀清單）：",
    placeholder: "書單名稱...",
    confirmText: "建立書單",
    cancelText: "取消",
    icon: "📚",
    anchor: anchor
  });
  if (!name || !name.trim()) return;

  if (isChromeExtensionAvailable) {
    try {
      const extRes = await callExtension("CREATE_FOLDER", { name: name.trim() });
      if (extRes && extRes.success) {
        await loadCollectionsList(extRes.data ? extRes.data.id : null);
        return;
      }
    } catch (e) {
      console.warn("Chrome 擴充套件建立書單資料夾失敗，改用後端:", e);
    }
  }

  try {
    const res = await fetch(`${BASE_PATH}/api/collections`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), icon: "📚" })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `伺服器回應錯誤 (${res.status})`);
    }
    const data = await res.json();
    await loadCollectionsList(data.collection_id);
  } catch (err) {
    console.error("建立書單失敗:", err);
    showCustomAlert({
      title: "建立書單失敗",
      message: `建立失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

async function renameCollectionPrompt(colId, currentName, event) {
  const anchor = event ? (event.currentTarget || event.target) : null;
  const newName = await showCustomPrompt({
    title: "重命名書單",
    message: "請輸入書單新名稱：",
    defaultValue: currentName,
    placeholder: "書單名稱...",
    confirmText: "儲存名稱",
    cancelText: "取消",
    icon: "✏️",
    anchor: anchor
  });
  if (!newName || !newName.trim() || newName.trim() === currentName) return;
  try {
    const res = await fetch(`${BASE_PATH}/api/collections/${colId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName.trim() })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `伺服器回應錯誤 (${res.status})`);
    }
    await loadCollectionsList(colId);
  } catch (err) {
    console.error("重命名失敗:", err);
    showCustomAlert({
      title: "重命名失敗",
      message: `重命名失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

async function deleteCollectionPrompt(colId, colName, event) {
  const anchor = event ? (event.currentTarget || event.target) : null;
  const confirmed = await showCustomConfirm({
    title: "刪除書單",
    message: `確定要刪除「<b>${escapeHtmlText(colName || '此書單')}</b>」嗎？<br><span style="font-size: 0.8rem; color: var(--text-muted);">（不會刪除書籍本體檔案）</span>`,
    confirmText: "確認刪除",
    cancelText: "保留書單",
    isDanger: true,
    icon: "🗑️",
    anchor: anchor
  });
  if (!confirmed) return;
  try {
    const res = await fetch(`${BASE_PATH}/api/collections/${colId}`, {
      method: "DELETE"
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `伺服器回應錯誤 (${res.status})`);
    }
    currentActiveCollectionId = null;
    await loadCollectionsList();
  } catch (err) {
    console.error("刪除失敗:", err);
    showCustomAlert({
      title: "刪除失敗",
      message: `刪除失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

async function removeBookFromCollection(colId, workId, bookTitle, event) {
  const anchor = event ? (event.currentTarget || event.target) : null;
  const confirmed = await showCustomConfirm({
    title: "移除書籍",
    message: `確定要從此書單移除「<b>${escapeHtmlText(bookTitle || '此書籍')}</b>」嗎？`,
    confirmText: "確認移除",
    cancelText: "取消",
    isDanger: true,
    icon: "❌",
    anchor: anchor
  });
  if (!confirmed) return;
  try {
    const res = await fetch(`${BASE_PATH}/api/collections/${colId}/items/${workId}`, {
      method: "DELETE"
    });
    if (res.ok) {
      await loadCollectionsList(colId);
    }
  } catch (err) {
    console.error("移除書籍失敗:", err);
  }
}

// === 個人書單可攜化：Netscape HTML 書籤匯出 / 匯入 & JSON 備份 ===

async function fetchAllCollectionsWithItems() {
  const res = await fetch(`${BASE_PATH}/api/collections`);
  if (!res.ok) throw new Error("讀取書單列表失敗");
  const list = await res.json();
  
  const fullCollections = [];
  for (const c of list) {
    try {
      const detailRes = await fetch(`${BASE_PATH}/api/collections/${c.collection_id}`);
      if (detailRes.ok) {
        fullCollections.push(await detailRes.json());
      } else {
        fullCollections.push(c);
      }
    } catch (e) {
      fullCollections.push(c);
    }
  }
  return fullCollections;
}

async function exportCollectionsAsNetscapeHtml(anchor) {
  try {
    const collections = await fetchAllCollectionsWithItems();
    if (!collections || collections.length === 0) {
      showCustomAlert({
        title: "書單為空",
        message: "您目前尚未建立任何書單，請先建立書單或收藏書籍後再行匯出。",
        icon: "ℹ️",
        anchor: anchor
      });
      return;
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const dateStr = new Date().toISOString().split("T")[0];
    let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file. -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>CMS圖書館書籤</TITLE>
<H1>CMS圖書館書籤</H1>
<DL><p>
    <DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}">CMS圖書館</H3>
    <DL><p>
`;

    let totalBooks = 0;
    collections.forEach(col => {
      html += `        <DT><H3 ADD_DATE="${timestamp}" LAST_MODIFIED="${timestamp}">${escapeHtmlText(col.name)}</H3>\n`;
      html += `        <DL><p>\n`;
      (col.items || []).forEach(it => {
        totalBooks++;
        const title = it.work ? it.work.title : (it.title || "書籍");
        const authors = (it.work && it.work.authors) ? it.work.authors.map(a => a.name).join(", ") : "";
        const displayTitle = authors ? `${title} - ${authors}` : title;
        const workUrl = `${window.location.origin}${BASE_PATH}/reader?work_id=${it.work_id}`;
        html += `            <DT><A HREF="${workUrl}" ADD_DATE="${timestamp}">${escapeHtmlText(displayTitle)}</A>\n`;
      });
      html += `        </DL><p>\n`;
    });

    html += `    </DL><p>\n</DL><p>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CMS圖書館_書籤_${dateStr}.html`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);

    showCustomAlert({
      title: "書籤匯出成功",
      message: `已成功匯出 <b>${collections.length}</b> 個書單、共 <b>${totalBooks}</b> 筆書籍連結為標準 <code>.html</code> 書籤檔！<br><span style="font-size: 0.8rem; color: var(--text-muted);">可在 Chrome、Safari、Edge、Firefox 點選「匯入書籤」或直接存放於 Google Drive / OneDrive。</span>`,
      icon: "💾",
      type: "success",
      anchor: anchor
    });
  } catch (err) {
    console.error("匯出書籤失敗:", err);
    showCustomAlert({
      title: "匯出失敗",
      message: `匯出書籤失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

async function exportCollectionsAsJson(anchor) {
  try {
    const collections = await fetchAllCollectionsWithItems();
    const dateStr = new Date().toISOString().split("T")[0];
    const jsonStr = JSON.stringify(collections, null, 2);

    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CMS圖書館_書單備份_${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);

    showCustomAlert({
      title: "JSON 備份匯出成功",
      message: `已成功匯出完整書單資料庫備份檔 (JSON)。`,
      icon: "💾",
      type: "success",
      anchor: anchor
    });
  } catch (err) {
    console.error("匯出備份失敗:", err);
    showCustomAlert({
      title: "匯出失敗",
      message: `匯出備份失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

async function handleImportBookmarkFile(file, anchor) {
  if (!file) return;
  try {
    const text = await file.text();
    let importedCollections = [];

    if (file.name.endsWith(".json")) {
      const data = JSON.parse(text);
      if (!Array.isArray(data)) throw new Error("JSON 格式不符");
      importedCollections = data;
    } else {
      // HTML Netscape Bookmarks
      const parser = new DOMParser();
      const doc = parser.parseFromString(text, "text/html");
      const h3Elements = doc.querySelectorAll("h3");

      if (h3Elements.length === 0) {
        const links = doc.querySelectorAll("a");
        const items = [];
        links.forEach(a => {
          const href = a.getAttribute("href") || "";
          const title = a.textContent.trim();
          const match = href.match(/work_id=([^&#]+)/);
          if (match) {
            items.push({ work_id: match[1], title: title });
          }
        });
        if (items.length > 0) {
          importedCollections.push({ name: "匯入的書籤", icon: "📁", items: items });
        }
      } else {
        h3Elements.forEach(h3 => {
          const folderName = h3.textContent.trim();
          if (folderName === "CMS圖書館" && h3Elements.length > 1) return;

          let nextDl = h3.nextElementSibling;
          while (nextDl && nextDl.tagName !== "DL") {
            nextDl = nextDl.nextElementSibling;
          }

          const items = [];
          if (nextDl) {
            const links = nextDl.querySelectorAll("a");
            links.forEach(a => {
              const href = a.getAttribute("href") || "";
              const title = a.textContent.trim();
              const match = href.match(/work_id=([^&#]+)/);
              if (match) {
                items.push({ work_id: match[1], title: title });
              }
            });
          }

          if (items.length > 0 || folderName) {
            importedCollections.push({ name: folderName || "自訂書單", icon: "📁", items: items });
          }
        });
      }
    }

    if (importedCollections.length === 0) {
      showCustomAlert({
        title: "未找到有效書單",
        message: "在所選檔案中未找到可解析的 CMS圖書館 書籤或書籍連結。",
        icon: "⚠️",
        anchor: anchor
      });
      return;
    }

    // 寫入後端與本地
    let totalItemsAdded = 0;
    for (const c of importedCollections) {
      try {
        const colRes = await fetch(`${BASE_PATH}/api/collections`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: c.name || "匯入書單", icon: c.icon || "📚" })
        });
        if (colRes.ok) {
          const colData = await colRes.json();
          const colId = colData.collection_id;
          for (const it of (c.items || [])) {
            if (it.work_id && !it.work_id.startsWith("imported_")) {
              await fetch(`${BASE_PATH}/api/collections/${colId}/items`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ work_id: it.work_id })
              });
              totalItemsAdded++;
            }
          }
        }
      } catch (e) {
        console.warn("寫入書單失敗:", e);
      }
    }

    await loadCollectionsList();
    showCustomAlert({
      title: "書籤匯入成功",
      message: `成功匯入 <b>${importedCollections.length}</b> 個書單資料夾、共 <b>${totalItemsAdded}</b> 本書籍！`,
      icon: "🎉",
      type: "success",
      anchor: anchor
    });
  } catch (err) {
    console.error("匯入檔案失敗:", err);
    showCustomAlert({
      title: "匯入失敗",
      message: `解析檔案失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: anchor
    });
  }
}

// === 快速加入書單 Popover ===
async function openQuickCollection(workId, title) {
  quickTargetWorkId = workId;
  quickTargetWorkTitle = title;
  const modal = document.getElementById("quickCollectionModal");
  modal.classList.add("active");
  const listEl = document.getElementById("quickCollectionList");

  // 競態守門：使用者連續點不同書籍時，舊的回應不得寫進新的選單
  const reqId = ++quickCollectionReqId;
  const isStale = () => reqId !== quickCollectionReqId;

  // 等待態必須可見且會隨時間演進——不得與「空書單」、「載入失敗」共用同一個輸出
  listEl.innerHTML = `<p data-quick-state="loading" style="color: var(--text-muted); text-align: center; padding: 1rem;">載入書單中…</p>`;
  const tLoad = performance.now();
  const slowTimer = setInterval(() => {
    if (isStale()) return clearInterval(slowTimer);
    const el = listEl.querySelector('[data-quick-state="loading"]');
    if (!el) return clearInterval(slowTimer);
    const secs = Math.round((performance.now() - tLoad) / 1000);
    el.innerHTML = `載入書單中…<br><span style="font-size: 0.82rem;">已等待 ${secs} 秒，後端回應較慢</span>`;
  }, 1000);
  const stopSlowTimer = () => clearInterval(slowTimer);

  // 1. 若 Chrome 擴充套件已連線，讀取 Chrome 資料夾
  if (isChromeExtensionAvailable) {
    try {
      const extRes = await callExtension("GET_TREE");
      if (isStale()) { stopSlowTimer(); return; }
      if (extRes.success && extRes.data) {
        stopSlowTimer();
        const rootTree = extRes.data;
        const folders = (rootTree.children || []).filter(node => !node.url);
        const workUrl = `${window.location.origin}${BASE_PATH}/reader?work_id=${workId}`;

        listEl.innerHTML = folders.map(f => {
          const isChecked = (f.children || []).some(b => b.url && b.url.includes(workId));
          return `
            <label class="quick-col-row">
              <span style="display: flex; align-items: center; gap: 0.5rem;">
                <span>📁</span>
                <span style="font-weight: 600;">${escapeHtmlText(f.title)}</span>
              </span>
              <input type="checkbox" class="quick-col-checkbox" data-folder-id="${f.id}" data-folder-name="${escapeHtmlText(f.title)}" ${isChecked ? 'checked' : ''} style="width: 18px; height: 18px; cursor: pointer;">
            </label>
          `;
        }).join("");
        return;
      }
    } catch (e) {
      console.warn("讀取 Chrome 資料夾失敗，切換後端模式:", e);
    }
  }
  if (isStale()) { stopSlowTimer(); return; }

  // 2. 預設後端/本地資料庫模式
  try {
    const [colsRes, statusRes] = await Promise.all([
      fetch(`${BASE_PATH}/api/collections`),
      fetch(`${BASE_PATH}/api/collections/work/${workId}/status`)
    ]);

    if (!colsRes.ok) throw new Error(`書單清單 HTTP ${colsRes.status}`);
    if (!statusRes.ok) throw new Error(`收藏狀態 HTTP ${statusRes.status}`);

    const collections = await colsRes.json();
    const joinedIds = new Set(await statusRes.json());
    if (isStale()) { stopSlowTimer(); return; }
    stopSlowTimer();

    // 空書單（缺席態）必須與「還在載入」、「載入失敗」在畫面上可區分
    if (!Array.isArray(collections) || collections.length === 0) {
      listEl.innerHTML = `<p data-quick-state="empty" style="color: var(--text-muted); text-align: center; padding: 1rem;">📖 尚未建立任何個人書單<br><span style="font-size: 0.82rem;">可到「📚 個人書單」建立新書單後再回來收藏</span></p>`;
      return;
    }

    listEl.innerHTML = collections.map(c => {
      const isChecked = joinedIds.has(c.collection_id);
      return `
        <label class="quick-col-row">
          <span style="display: flex; align-items: center; gap: 0.5rem;">
            <span>${c.icon || '📚'}</span>
            <span style="font-weight: 600;">${escapeHtmlText(c.name)}</span>
          </span>
          <input type="checkbox" class="quick-col-checkbox" data-col-id="${c.collection_id}" ${isChecked ? 'checked' : ''} style="width: 18px; height: 18px; cursor: pointer;">
        </label>
      `;
    }).join("");
  } catch (err) {
    console.error("載入快速收藏失敗:", err);
    if (isStale()) { stopSlowTimer(); return; }
    stopSlowTimer();
    listEl.innerHTML = `<p data-quick-state="error" style="color: #ef4444; text-align: center; padding: 1rem;">⚠️ 載入書單失敗<br><span style="font-size: 0.82rem;">${escapeHtmlText(err && err.message ? err.message : String(err))}</span></p>`;
  }
}

async function saveQuickCollections() {
  if (!quickTargetWorkId) return;
  const checkboxes = document.querySelectorAll(".quick-col-checkbox");

  if (isChromeExtensionAvailable) {
    const workUrl = `${window.location.origin}${BASE_PATH}/reader?work_id=${quickTargetWorkId}`;
    for (const cb of checkboxes) {
      const folderId = cb.dataset.folderId;
      const folderName = cb.dataset.folderName;
      if (cb.checked) {
        await callExtension("ADD_BOOKMARK", {
          title: quickTargetWorkTitle || "書籍",
          url: workUrl,
          folderId: folderId,
          folderName: folderName
        });
      } else {
        await callExtension("REMOVE_BOOKMARK", {
          url: workUrl
        });
      }
    }
  } else {
    const promises = [];
    for (const cb of checkboxes) {
      const colId = cb.dataset.colId;
      if (cb.checked) {
        promises.push(fetch(`${BASE_PATH}/api/collections/${colId}/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ work_id: quickTargetWorkId })
        }));
      } else {
        promises.push(fetch(`${BASE_PATH}/api/collections/${colId}/items/${quickTargetWorkId}`, {
          method: "DELETE"
        }));
      }
    }
    await Promise.all(promises);
  }

  document.getElementById("quickCollectionModal").classList.remove("active");
  quickTargetWorkId = null;
  quickTargetWorkTitle = null;
}

