// 逛線上書攤分類樹、書架載入、分頁與書架卡片下拉選單

function initBookstallListeners() {
  // 逛線上書攤 Modal 事件
  const openBookstallBtn = document.getElementById("openBookstallBtn");
  const closeBookstallBtn = document.getElementById("closeBookstallBtn");
  if (openBookstallBtn) openBookstallBtn.addEventListener("click", () => toggleModal("bookstallModal", openBookstallModal, "openBookstallBtn"));
  if (closeBookstallBtn) closeBookstallBtn.addEventListener("click", closeAllModals);

}

// === 逛線上書攤 (Online Bookstalls & Tree Browsing) ===
let currentActiveCategoryId = "cat_800";
let shelfRequestId = 0;
let activeShelfController = null;
let currentShelfPage = 1;
let currentShelfPageSize = 20;
let currentShelfContext = null;

async function openBookstallModal() {
  const modal = document.getElementById("bookstallModal");
  modal.classList.add("active");
  modal.classList.remove("in-shelf-view");
  const backBtn = document.getElementById("bookstallBackToTreeBtn");
  if (backBtn) backBtn.style.display = "none";
  await loadCategoryTree();
  if (window.innerWidth > 768) {
    await loadShelfWorks(currentActiveCategoryId, "文學與小說", "📚", "文學與小說");
  }
}

function closeBookstallModal() {
  document.getElementById("bookstallModal").classList.remove("active");
}

async function loadCategoryTree() {
  const rootEl = document.getElementById("categoryTreeRoot");
  try {
    const res = await fetch(`${BASE_PATH}/api/categories/tree`);
    if (!res.ok) return;
    const tree = await res.json();

    rootEl.innerHTML = tree.map(node => renderTreeNode(node)).join("");
  } catch (err) {
    console.error("載入分類樹失敗:", err);
  }
}

function renderTreeNode(node, parentPath = "") {
  const hasChildren = node.children && node.children.length > 0;
  const currentPath = parentPath ? `${parentPath} > ${node.name}` : node.name;

  return `
    <div class="tree-node" id="node_${node.category_id}">
      <div class="tree-header ${node.category_id === currentActiveCategoryId ? 'active' : ''}" 
           title="點擊查看「${escapeHtmlText(node.name)}」架位藏書"
           onclick="handleCategoryClick('${node.category_id}', '${escapeJsArg(node.name)}', '${node.icon}', '${escapeJsArg(currentPath)}')">
        <div style="display: flex; align-items: center; gap: 0.35rem; overflow: hidden;">
          ${hasChildren ? `<span class="tree-expander expanded" title="展開/折疊分類" onclick="event.stopPropagation(); toggleTreeNode('${node.category_id}')">▶</span>` : `<span style="width: 1.2rem;"></span>`}
          <span>${node.icon || '📖'}</span>
          <span style="font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtmlText(node.name)}</span>
        </div>
        <span class="tree-badge" title="共 ${node.works_count} 本藏書">${node.works_count}</span>
      </div>
      ${hasChildren ? `
        <div class="tree-children" id="children_${node.category_id}">
          ${node.children.map(child => renderTreeNode(child, currentPath)).join("")}
        </div>
      ` : ''}
    </div>
  `;
}

function toggleTreeNode(catId) {
  const childrenEl = document.getElementById(`children_${catId}`);
  const nodeEl = document.getElementById(`node_${catId}`);
  const expander = nodeEl.querySelector(".tree-expander");
  if (!childrenEl || !expander) return;

  if (childrenEl.style.display === "none") {
    childrenEl.style.display = "block";
    expander.classList.add("expanded");
  } else {
    childrenEl.style.display = "none";
    expander.classList.remove("expanded");
  }
}

async function handleCategoryClick(catId, name, icon, breadcrumbs) {
  currentActiveCategoryId = catId;
  document.querySelectorAll(".tree-header").forEach(el => el.classList.remove("active"));
  const activeHeader = document.querySelector(`#node_${catId} > .tree-header`);
  if (activeHeader) activeHeader.classList.add("active");

  const modal = document.getElementById("bookstallModal");
  modal.classList.add("in-shelf-view");
  const backBtn = document.getElementById("bookstallBackToTreeBtn");
  if (backBtn) backBtn.style.display = "inline-block";

  await loadShelfWorks(catId, name, icon, breadcrumbs);
}

async function loadShelfWorks(catId, name, icon, breadcrumbs, page = 1) {
  const requestId = ++shelfRequestId;

  if (activeShelfController) activeShelfController.abort();
  const controller = new AbortController();
  activeShelfController = controller;
  const isStale = () => requestId !== shelfRequestId || activeShelfController !== controller;

  currentShelfPage = page;
  currentShelfContext = { catId, name, icon, breadcrumbs };
  document.getElementById("shelfBreadcrumbs").innerText = breadcrumbs;
  document.getElementById("shelfTitle").innerHTML = `${icon || '📖'} ${escapeHtmlText(name)}`;
  const shelfGrid = document.getElementById("shelfGrid");
  shelfGrid.innerHTML = `<p style="color: var(--text-muted); padding: 2rem; grid-column: 1 / -1; text-align: center;">載入書架藏書中...</p>`;

  try {
    const res = await fetch(`${BASE_PATH}/api/categories/${catId}/works?page=${page}&page_size=${currentShelfPageSize}`, {
      signal: controller.signal
    });
    if (!res.ok || isStale()) return;
    const data = await res.json();
    if (isStale()) return;
    updateShelfCategoryBadge(catId, data);
    const displayItems = data.items;

    if (displayItems.length === 0) {
      shelfGrid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--text-muted); padding: 3rem;"><p style="font-size: 1.1rem;">此書架目前尚無可逛書目</p><p style="font-size: 0.85rem; margin-top: 0.5rem;">您可以透過手動上傳或鏡像收書充實此架位典藏</p></div>`;
      return;
    }

    shelfGrid.innerHTML = displayItems.map(w => {
      const isLocal = (w.availability_tier === 0 && w.local_work_id) || (w.work_id && !w.availability_tier);
      const targetWorkId = w.local_work_id || w.work_id;

      let badgeHtml = "";
      let actionsHtml = "";

      if (isLocal && targetWorkId) {
        badgeHtml = `<span class="tag tag-local" title="本地典藏已收錄">💾</span>`;
        actionsHtml = `
          <div class="shelf-actions">
            <button class="btn btn-icon btn-primary" onclick="openReader('${targetWorkId}')" title="線上閱讀">
              👁️
            </button>
            <div class="shelf-more-wrap">
              <button class="btn btn-icon btn-outline shelf-more-btn" onclick="toggleShelfDropdown(this, event)" title="更多操作">
                ⋯
              </button>
              <div class="shelf-dropdown-menu">
                <button class="shelf-dropdown-item" onclick="openQuickCollection('${targetWorkId}', '${escapeJsArg(w.title)}'); closeAllDropdowns();">
                  <span>⭐</span>
                  <span>加入個人書單</span>
                </button>
                <a class="shelf-dropdown-item" href="${BASE_PATH}/api/files/${targetWorkId}/raw" download title="下載原檔至本地硬碟" onclick="closeAllDropdowns();">
                  <span>💾</span>
                  <span>下載原檔至本機</span>
                </a>
                <button class="shelf-dropdown-item" onclick="openDetail('${targetWorkId}'); closeAllDropdowns();">
                  <span>ℹ️</span>
                  <span>書籍元資料詳情</span>
                </button>
              </div>
            </div>
          </div>
        `;
      } else {
        badgeHtml = `<span class="tag tag-remote" title="公網雲端精選">🌐</span>`;
        actionsHtml = `
          <div class="shelf-actions">
            <button class="btn btn-icon btn-primary" id="shelf-dl-${w.md5}" onclick="triggerSingleDownload('${w.md5}')" title="鏡像收書至本地">
              📥
            </button>
            <div class="shelf-more-wrap">
              <button class="btn btn-icon btn-outline shelf-more-btn" onclick="toggleShelfDropdown(this, event)" title="更多操作">
                ⋯
              </button>
              <div class="shelf-dropdown-menu">
                <button class="shelf-dropdown-item" onclick="previewLiveDetail('${w.md5}'); closeAllDropdowns();">
                  <span>ℹ️</span>
                  <span>雲端書籍元資料詳情</span>
                </button>
              </div>
            </div>
          </div>
        `;
      }

      return `
        <div class="shelf-book-card">
          <div class="shelf-card-content">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.5rem; gap: 0.35rem;">
              <div style="display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap;">
                ${badgeHtml}
                ${getFormatTag(w.format)}
              </div>
              <span style="font-size: 0.8rem; color: var(--text-muted); white-space: nowrap;">${w.publication_year ? `${w.publication_year}年` : ''}</span>
            </div>
            <div style="font-weight: 700; font-size: 0.98rem; line-height: 1.4; color: var(--text-primary); margin-bottom: 0.35rem; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;" title="${escapeHtmlText(w.title)}">
              ${escapeHtmlText(w.title)}
            </div>
            <div style="font-size: 0.82rem; color: var(--text-secondary); margin-bottom: 0.75rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ✍️ ${escapeHtmlText(w.authors_display || "未知作者")}
            </div>
          </div>
          ${actionsHtml}
        </div>
      `;
    }).join("") + renderShelfPagination(data.page, data.page_size, data.total);
  } catch (err) {
    if (isStale() || (err && err.name === "AbortError")) return;
    console.error("載入架位書籍失敗:", err);
    shelfGrid.innerHTML = `<p style="color: #ef4444; padding: 2rem; grid-column: 1 / -1;">載入失敗</p>`;
  } finally {
    if (!isStale()) activeShelfController = null;
  }
}

function renderShelfPagination(page, pageSize, total) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return "";
  return `
    <div data-shelf-pagination style="grid-column: 1 / -1; display: flex; justify-content: center; align-items: center; gap: 0.75rem; padding: 0.75rem;">
      <button class="btn btn-secondary" onclick="changeShelfPage(${page - 1})" ${page <= 1 ? "disabled" : ""}>上一頁</button>
      <span style="color: var(--text-secondary);">第 ${page} / ${totalPages} 頁 · 共 ${total} 本</span>
      <button class="btn btn-secondary" onclick="changeShelfPage(${page + 1})" ${page >= totalPages ? "disabled" : ""}>下一頁</button>
    </div>
  `;
}

function changeShelfPage(page) {
  if (!currentShelfContext || page < 1) return;
  return loadShelfWorks(
    currentShelfContext.catId,
    currentShelfContext.name,
    currentShelfContext.icon,
    currentShelfContext.breadcrumbs,
    page
  );
}

function updateShelfCategoryBadge(catId, data) {
  const badge = document.querySelector(`#node_${catId} > .tree-header .tree-badge`);
  if (!badge) return;
  badge.textContent = data.total;
  const status = data.catalog_status && data.catalog_status.status;
  badge.title = status === "failed"
    ? `持久化可逛書目共 ${data.total} 本；背景刷新失敗，保留既有資料`
    : `持久化可逛書目共 ${data.total} 本`;
}

// === 書架卡片「…」更多操作下拉選單控制 ===
function toggleShelfDropdown(btn, event) {
  if (event) event.stopPropagation();
  const wrap = btn.closest(".shelf-more-wrap");
  if (!wrap) return;
  const menu = wrap.querySelector(".shelf-dropdown-menu");
  if (!menu) return;

  const isActive = menu.classList.contains("active");
  closeAllDropdowns();

  if (!isActive) {
    menu.classList.add("active");
  }
}

function closeAllShelfDropdowns() {
  document.querySelectorAll(".shelf-dropdown-menu.active").forEach(m => m.classList.remove("active"));
}

