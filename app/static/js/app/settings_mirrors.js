// Chrome 擴充套件橋樑、系統設定、自訂 Libgen 鏡像管理、BR 通知與本機硬碟同步

function initSettingsListeners() {
  // 系統設定 Modal 事件
  const openSettingsBtn = document.getElementById("openSettingsBtn");
  const closeSettingsBtn = document.getElementById("closeSettingsBtn");
  if (openSettingsBtn) openSettingsBtn.addEventListener("click", () => toggleModal("settingsModal", initSettingsModal, "openSettingsBtn"));
  if (closeSettingsBtn) closeSettingsBtn.addEventListener("click", closeAllModals);

  // 本機下載偏好勾選
  const autoDownloadLocalCheckbox = document.getElementById("autoDownloadLocalCheckbox");
  if (autoDownloadLocalCheckbox) {
    autoDownloadLocalCheckbox.checked = localStorage.getItem("cms_auto_download_local") === "true";
    autoDownloadLocalCheckbox.addEventListener("change", (e) => {
      localStorage.setItem("cms_auto_download_local", e.target.checked);
    });
  }

  // 選取本機儲存資料夾
  const selectLocalDirBtn = document.getElementById("selectLocalDirBtn");
  if (selectLocalDirBtn) {
    selectLocalDirBtn.addEventListener("click", handleSelectLocalDirectory);
  }

  // 自訂 Libgen 來源與預檢驗證按鈕
  const addMirrorBtn = document.getElementById("addMirrorBtn");
  const validateAllMirrorsBtn = document.getElementById("validateAllMirrorsBtn");
  const resetMirrorsBtn = document.getElementById("resetMirrorsBtn");
  if (addMirrorBtn) addMirrorBtn.addEventListener("click", handleAddCustomMirror);
  if (validateAllMirrorsBtn) validateAllMirrorsBtn.addEventListener("click", handleValidateAllMirrors);
  if (resetMirrorsBtn) resetMirrorsBtn.addEventListener("click", handleResetMirrors);

}

// === Chrome 擴充套件橋樑 (Chrome Extension Bridge) ===
let isChromeExtensionAvailable = false;
const extensionCallbacks = new Map();

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== "CMS_EXTENSION") return;

  if (data.action === "READY" || data.action === "PING_RESPONSE") {
    isChromeExtensionAvailable = true;
    console.log("[CMS Extension] 原生 Chrome 書籤擴充套件已連線 (v" + (data.version || "1.0.0") + ")");
    updateExtensionStatusIndicator();
  }

  if (data.requestId && extensionCallbacks.has(data.requestId)) {
    const resolve = extensionCallbacks.get(data.requestId);
    extensionCallbacks.delete(data.requestId);
    resolve(data.response);
  }
});

function callExtension(action, payload = {}) {
  return new Promise((resolve) => {
    if (!isChromeExtensionAvailable && action !== "PING") {
      resolve({ success: false, error: "Extension not available" });
      return;
    }
    const requestId = "req_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6);
    extensionCallbacks.set(requestId, resolve);
    window.postMessage({
      source: "CMS_WEB_APP",
      action: action,
      requestId: requestId,
      payload: payload
    }, "*");

    setTimeout(() => {
      if (extensionCallbacks.has(requestId)) {
        extensionCallbacks.delete(requestId);
        resolve({ success: false, error: "Timeout" });
      }
    }, 3000);
  });
}

function updateExtensionStatusIndicator() {
  const badge = document.getElementById("extStatusBadge");
  if (badge) {
    if (isChromeExtensionAvailable) {
      badge.innerHTML = `<span style="color: #34d399; font-weight: 600;">🟢 Chrome 原生書籤已連線同步</span>`;
    } else {
      badge.innerHTML = `<span>⚪ 本地模式 • 可在「⚙️ 設定」中下載 Chrome 擴充套件啟用原生同步</span>`;
    }
  }

  const badgeSettings = document.getElementById("extStatusBadgeSettings");
  if (badgeSettings) {
    if (isChromeExtensionAvailable) {
      badgeSettings.className = "tag tag-local";
      badgeSettings.style.background = "";
      badgeSettings.style.color = "";
      badgeSettings.innerText = "🟢 已連線同步中";
    } else {
      badgeSettings.className = "tag";
      badgeSettings.style.background = "rgba(148, 163, 184, 0.15)";
      badgeSettings.style.color = "var(--text-muted)";
      badgeSettings.innerText = "⚪ 未連線 (請安裝插件)";
    }
  }
}

// 頁面載入時自動探測擴充套件
setTimeout(() => {
  callExtension("PING");
}, 150);

// === 本機硬碟儲存與系統設定 (Local Disk Storage & Settings) ===
let localDirectoryHandle = null;

function initSettingsModal() {
  const autoCheckbox = document.getElementById("autoDownloadLocalCheckbox");
  if (autoCheckbox) {
    autoCheckbox.checked = localStorage.getItem("cms_auto_download_local") === "true";
  }
  const pathDisplay = document.getElementById("localDirPathDisplay");
  const savedDirName = localStorage.getItem("cms_local_dir_name");
  if (pathDisplay) {
    if (savedDirName) {
      pathDisplay.innerText = `📁 目前指定: ${savedDirName}`;
    } else {
      pathDisplay.innerText = `📁 目前路徑: 瀏覽器預設下載目錄`;
    }
  }
  updateExtensionStatusIndicator();
  loadLibgenMirrorsSettings();
}

// === 自訂 Libgen 來源與鏡像管理 (Custom Libgen Mirrors & Pre-flight Validation) ===
let cachedLibgenMirrors = [];

async function loadLibgenMirrorsSettings() {
  const container = document.getElementById("mirrorsListContainer");
  if (!container) return;
  
  try {
    const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors`);
    if (!res.ok) throw new Error("讀取鏡像設定失敗");
    cachedLibgenMirrors = await res.json();
    renderLibgenMirrorsList(cachedLibgenMirrors);
    await loadDispatchedIssuesNotice();
  } catch (err) {
    console.error("載入鏡像失敗:", err);
    container.innerHTML = `<p style="color: #ef4444; font-size: 0.85rem; padding: 1rem; text-align: center;">載入失敗: ${err.message}</p>`;
  }
}

function renderLibgenMirrorsList(mirrors) {
  const container = document.getElementById("mirrorsListContainer");
  if (!container) return;

  if (!mirrors || mirrors.length === 0) {
    container.innerHTML = `<p style="color: var(--text-muted); font-size: 0.85rem; padding: 1rem; text-align: center;">目前無設定任何鏡像來源，請點選「恢復預設」或手動新增。</p>`;
    return;
  }

  container.innerHTML = mirrors.map((m, idx) => {
    const safeId = "m_" + btoa(m.url).replace(/[^a-zA-Z0-9]/g, "").substring(0, 16);
    
    // 狀態標籤
    let statusBadge = "";
    if (m.validation_status === "verified") {
      statusBadge = `<span class="tag" style="background: rgba(16, 185, 129, 0.18); color: #34d399; font-size: 0.72rem;">🟢 通過驗證</span>`;
    } else if (m.validation_status === "incompatible_layout") {
      const brLink = m.br_id ? `<span title="點擊查看 BR 報告" style="cursor: pointer; text-decoration: underline;" onclick="showBrDetailModal('${m.br_id}', '${escapeJsArg(m.last_error || '')}')">[${m.br_id}]</span>` : "";
      statusBadge = `<span class="tag" style="background: rgba(239, 68, 68, 0.18); color: #f87171; font-size: 0.72rem;" title="${escapeHtmlText(m.last_error || '結構無法解析')}">⚠️ 結構不相容 ${brLink}</span>`;
    } else if (m.validation_status === "offline") {
      statusBadge = `<span class="tag" style="background: rgba(100, 116, 139, 0.2); color: var(--text-muted); font-size: 0.72rem;" title="${escapeHtmlText(m.last_error || '連線逾時')}">🔴 連線失敗</span>`;
    } else {
      statusBadge = `<span class="tag" style="background: rgba(245, 158, 11, 0.18); color: #fbbf24; font-size: 0.72rem;">⏳ 待驗證</span>`;
    }

    // 適配器標籤
    let adapterBadge = "";
    if (m.adapter_type === "libgen_li") {
      adapterBadge = `<span class="tag" style="background: rgba(56, 189, 248, 0.15); color: var(--accent); font-size: 0.7rem;">Libgen.li 系列</span>`;
    } else if (m.adapter_type === "libgen_is") {
      adapterBadge = `<span class="tag" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; font-size: 0.7rem;">Libgen.is 傳統</span>`;
    } else if (m.adapter_type === "direct_gateway") {
      adapterBadge = `<span class="tag" style="background: rgba(234, 179, 8, 0.15); color: #facc15; font-size: 0.7rem;">直鏈 Gateway</span>`;
    }

    const latencyText = m.latency_ms ? `${m.latency_ms} ms` : "-- ms";

    return `
      <div class="mirror-item-row status-${m.validation_status || 'unverified'}" id="row-${safeId}">
        <div style="display: flex; align-items: center; gap: 0.55rem; flex: 1; min-width: 0;">
          <input type="checkbox" class="mirror-toggle-checkbox" data-url="${escapeHtmlText(m.url)}" ${m.enabled ? "checked" : ""} title="啟用/停用此來源" style="width: 16px; height: 16px; cursor: pointer;">
          <div style="flex: 1; min-width: 0;">
            <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
              <span style="font-family: monospace; font-weight: 700; font-size: 0.88rem; color: var(--text-primary);">${escapeHtmlText(m.url)}</span>
              ${m.is_default ? `<span class="tag" style="background: rgba(99, 102, 241, 0.15); color: #a5b4fc; font-size: 0.7rem;">內建</span>` : `<span class="tag" style="background: rgba(16, 185, 129, 0.15); color: #34d399; font-size: 0.7rem;">自訂</span>`}
              ${statusBadge}
              ${adapterBadge}
            </div>
            <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.15rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
              ${escapeHtmlText(m.note || "無備註")} • 抽樣解析: ${m.sample_records_count || 0} 筆
            </div>
          </div>
        </div>

        <div class="mirror-actions-wrap">
          <span class="mirror-ping-badge" id="ping-${safeId}" style="font-size: 0.75rem; color: var(--text-muted); min-width: 52px; text-align: right; font-family: monospace;">${latencyText}</span>
          <button class="btn btn-secondary mirror-action-btn" onclick="handleValidateSingleMirror('${m.url}', '${safeId}', this)" title="執行預檢驗證與爬取適配器測試">⚡</button>
          <button class="btn btn-secondary mirror-action-btn" onclick="handleMoveMirror(${idx}, -1)" title="調高優先級" ${idx === 0 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>⬆️</button>
          <button class="btn btn-secondary mirror-action-btn" onclick="handleMoveMirror(${idx}, 1)" title="降低優先級" ${idx === mirrors.length - 1 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>⬇️</button>
          <button class="btn btn-outline mirror-action-btn" onclick="handleDeleteMirror('${m.url}', event)" title="刪除此來源" style="color: #ef4444;">🗑️</button>
        </div>
      </div>
      `;
    }).join("");


  // 綁定開關事件
  container.querySelectorAll(".mirror-toggle-checkbox").forEach(cb => {
    cb.addEventListener("change", async (e) => {
      const url = e.target.dataset.url;
      const checked = e.target.checked;
      await handleToggleMirror(url, checked);
    });
  });
}

async function handleValidateSingleMirror(url, safeId, btn) {
  const pingEl = document.getElementById(`ping-${safeId}`);
  if (pingEl) pingEl.innerText = "驗證中...";
  if (btn) btn.disabled = true;

  try {
    const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url, auto_dispatch_br: true })
    });
    if (!res.ok) throw new Error("預檢驗證請求失敗");
    const report = await res.json();
    
    await loadLibgenMirrorsSettings();

    if (report.validation_status === "verified") {
      showCustomAlert({
        title: "預檢驗證通過",
        message: `鏡像 <b>${escapeHtmlText(url)}</b> 驗證成功！<br>• 適配器: <code>${report.adapter_type}</code><br>• 延遲: <code>${report.latency_ms} ms</code><br>• 抽樣解析: <code>${report.sample_records_count} 筆</code><br><span style="color: #10b981;">已正式啟用並納入檢索與下載輪替池。</span>`,
        icon: "🟢",
        type: "success",
        anchor: btn
      });
    } else if (report.validation_status === "incompatible_layout") {
      showCustomAlert({
        title: "結構不相容 · 自動建立 BR 報告",
        message: `鏡像 <b>${escapeHtmlText(url)}</b> 連線正常但無法解析 HTML 表格。<br><span style="color: #ef4444; font-size: 0.85rem;">已自動發送 Bug Report：<code>${report.br_id}</code></span><br>該來源已被隔離暫停，待開發專屬解析適配器。`,
        icon: "⚠️",
        type: "warning",
        anchor: btn
      });
    } else {
      showCustomAlert({
        title: "連線失敗",
        message: `鏡像 <b>${escapeHtmlText(url)}</b> 連線失敗: ${escapeHtmlText(report.error_message || '逾時')}`,
        icon: "❌",
        type: "error",
        anchor: btn
      });
    }
  } catch (err) {
    console.error("預檢驗證錯誤:", err);
    if (pingEl) pingEl.innerText = "錯誤";
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleValidateAllMirrors() {
  const btn = document.getElementById("validateAllMirrorsBtn");
  if (btn) {
    btn.disabled = true;
    btn.innerText = "⏳ 驗證中...";
  }

  let successCount = 0;
  let brCount = 0;
  let offlineCount = 0;

  for (const m of cachedLibgenMirrors) {
    try {
      const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: m.url, auto_dispatch_br: true })
      });
      if (res.ok) {
        const rep = await res.json();
        if (rep.validation_status === "verified") successCount++;
        else if (rep.validation_status === "incompatible_layout") brCount++;
        else offlineCount++;
      }
    } catch (e) {
      offlineCount++;
    }
  }

  await loadLibgenMirrorsSettings();

  if (btn) {
    btn.disabled = false;
    btn.innerText = "⚡ 全部預檢驗證";
  }

  showCustomAlert({
    title: "全部預檢驗證完成",
    message: `共驗證 <b>${cachedLibgenMirrors.length}</b> 個鏡像來源：<br>• 🟢 驗證通過: <b>${successCount}</b> 個<br>• ⚠️ 結構不相容 (已發 BR): <b>${brCount}</b> 個<br>• 🔴 斷線或逾時: <b>${offlineCount}</b> 個`,
    icon: "⚡",
    type: "success",
    anchor: btn
  });
}

async function handleAddCustomMirror() {
  const urlInput = document.getElementById("newMirrorUrlInput");
  const noteInput = document.getElementById("newMirrorNoteInput");
  const addBtn = document.getElementById("addMirrorBtn");

  const rawUrl = (urlInput ? urlInput.value : "").trim();
  const note = (noteInput ? noteInput.value : "").trim();

  if (!rawUrl) {
    showCustomAlert({
      title: "請輸入網址",
      message: "請輸入有效的 Libgen 來源或鏡像網址。",
      icon: "⚠️",
      anchor: addBtn
    });
    return;
  }

  let formattedUrl = rawUrl;
  if (!formattedUrl.startsWith("http://") && !formattedUrl.startsWith("https://")) {
    formattedUrl = `https://${formattedUrl}`;
  }

  if (addBtn) {
    addBtn.disabled = true;
    addBtn.innerText = "⏳ 預檢驗證中...";
  }

  try {
    const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: formattedUrl, auto_dispatch_br: true })
    });
    if (!res.ok) throw new Error("新增鏡像預檢驗證失敗");
    const report = await res.json();

    // 更新備註
    if (note) {
      const getRes = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors`);
      if (getRes.ok) {
        const list = await getRes.json();
        const target = list.find(m => m.url === formattedUrl || m.url === report.url);
        if (target) {
          target.note = note;
          await fetch(`${BASE_PATH}/api/settings/libgen-mirrors`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mirrors: list })
          });
        }
      }
    }

    urlInput.value = "";
    if (noteInput) noteInput.value = "";
    await loadLibgenMirrorsSettings();

    if (report.validation_status === "verified") {
      showCustomAlert({
        title: "來源新增並通過驗證",
        message: `自訂來源 <b>${escapeHtmlText(formattedUrl)}</b> 預檢驗證通過（${report.adapter_type}，${report.latency_ms} ms），已正式上線啟用！`,
        icon: "🎉",
        type: "success",
        anchor: addBtn
      });
    } else if (report.validation_status === "incompatible_layout") {
      showCustomAlert({
        title: "來源新增但結構無法解析",
        message: `來源 <b>${escapeHtmlText(formattedUrl)}</b> 連線正常但無法以現有爬蟲解析，已<b>自動向 Repo 發送 ${report.br_id}</b> 並暫停隔離，等待適配器修復。`,
        icon: "⚠️",
        type: "warning",
        anchor: addBtn
      });
    } else {
      showCustomAlert({
        title: "來源無法連線",
        message: `來源 <b>${escapeHtmlText(formattedUrl)}</b> 無法連線（${report.error_message || '逾時'}），已加入但預設處於停用狀態。`,
        icon: "🔴",
        type: "warning",
        anchor: addBtn
      });
    }
  } catch (err) {
    showCustomAlert({
      title: "新增失敗",
      message: `新增鏡像失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: addBtn
    });
  } finally {
    if (addBtn) {
      addBtn.disabled = false;
      addBtn.innerText = "➕ 新增並驗證";
    }
  }
}

async function handleToggleMirror(url, checked) {
  const mirror = cachedLibgenMirrors.find(m => m.url === url);
  if (mirror) {
    mirror.enabled = checked;
    await saveCurrentMirrors();
  }
}

async function handleMoveMirror(index, direction) {
  const newIndex = index + direction;
  if (newIndex < 0 || newIndex >= cachedLibgenMirrors.length) return;

  const item = cachedLibgenMirrors.splice(index, 1)[0];
  cachedLibgenMirrors.splice(newIndex, 0, item);
  
  // 重新編號優先級
  cachedLibgenMirrors.forEach((m, i) => { m.priority = i + 1; });
  renderLibgenMirrorsList(cachedLibgenMirrors);
  await saveCurrentMirrors();
}

async function handleDeleteMirror(url, event) {
  const anchor = event ? (event.currentTarget || event.target) : null;
  const confirmed = await showCustomConfirm({
    title: "刪除來源",
    message: `確定要移除鏡像來源「<b>${escapeHtmlText(url)}</b>」嗎？`,
    confirmText: "確認刪除",
    cancelText: "取消",
    isDanger: true,
    icon: "🗑️",
    anchor: anchor
  });
  if (!confirmed) return;

  cachedLibgenMirrors = cachedLibgenMirrors.filter(m => m.url !== url);
  cachedLibgenMirrors.forEach((m, i) => { m.priority = i + 1; });
  renderLibgenMirrorsList(cachedLibgenMirrors);
  await saveCurrentMirrors();
}

async function handleResetMirrors() {
  const btn = document.getElementById("resetMirrorsBtn");
  const confirmed = await showCustomConfirm({
    title: "恢復原廠預設",
    message: "確定要將 Libgen 鏡像清單重設回原廠預設設定嗎？（將保留官方內建 9 組鏡像節點）",
    confirmText: "確認恢復",
    cancelText: "取消",
    icon: "🔄",
    anchor: btn
  });
  if (!confirmed) return;

  try {
    const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors/reset`, { method: "POST" });
    if (!res.ok) throw new Error("重設失敗");
    cachedLibgenMirrors = await res.json();
    renderLibgenMirrorsList(cachedLibgenMirrors);
    showCustomAlert({
      title: "已恢復預設來源",
      message: "已成功恢復系統預設 Libgen 鏡像來源清單！",
      icon: "✅",
      type: "success",
      anchor: btn
    });
  } catch (err) {
    showCustomAlert({
      title: "重設失敗",
      message: `恢復預設失敗: ${err.message}`,
      icon: "❌",
      type: "error",
      anchor: btn
    });
  }
}

async function saveCurrentMirrors() {
  try {
    await fetch(`${BASE_PATH}/api/settings/libgen-mirrors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mirrors: cachedLibgenMirrors })
    });
  } catch (e) {
    console.error("儲存鏡像清單失敗:", e);
  }
}

async function loadDispatchedIssuesNotice() {
  const noticeEl = document.getElementById("dispatchedIssuesNotice");
  if (!noticeEl) return;

  try {
    const res = await fetch(`${BASE_PATH}/api/settings/libgen-mirrors/issues`);
    if (!res.ok) return;
    const data = await res.json();

    // BR-20260821_020000：source_available === false 代表後端根本讀不到來源目錄，
    // 此時 total=0 不是「沒有 BR」而是「不知道有沒有」。這一格必須跟正常的空清單
    // 分開顯示——否則使用者眼中兩者仍然是同一個畫面（就是本 BR 要修的病）。
    // 反向也要成立：正常空清單時不得顯示這行，否則它變成常態雜訊而被忽略。
    // 舊後端不回這個欄位（undefined），!== false 讓它照舊走正常分支，不誤報。
    if (data.source_available === false) {
      noticeEl.style.display = "block";
      noticeEl.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span>⚠️ 無法讀取 BR 報告來源目錄，以下清單為「未知」而非「無報告」</span>
          <span style="font-size: 0.75rem; color: #f87171;">請檢查 issues/ 掛載或路徑設定</span>
        </div>
      `;
    } else if (data.total > 0) {
      noticeEl.style.display = "block";
      noticeEl.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <span>📋 系統已自動向 Repo 提出 <b>${data.total}</b> 份爬蟲適配器缺失報告 (BR)</span>
          <span style="font-size: 0.75rem; color: #f87171;">已自動隔離無效來源</span>
        </div>
      `;
    } else {
      noticeEl.style.display = "none";
    }
  } catch (e) {
    noticeEl.style.display = "none";
  }
}

function showBrDetailModal(brId, errorMsg) {
  showCustomAlert({
    title: `Bug Report: ${brId}`,
    message: `此來源目前處於隔離狀態，失敗詳情：<br><pre style="background: rgba(0,0,0,0.3); padding: 0.5rem; border-radius: 4px; font-size: 0.78rem; overflow-x: auto; margin-top: 0.4rem;">${escapeHtmlText(errorMsg || '未知錯誤')}</pre><br><span style="font-size: 0.8rem; color: var(--text-muted);">報告已寫入專案 <code>issues/${brId}.md</code>，待開發適配器修復後即可重新驗證上線。</span>`,
    icon: "📋"
  });
}

async function handleSelectLocalDirectory(event) {
  const anchor = event ? (event.currentTarget || event.target) : document.getElementById("selectLocalDirBtn");
  if (!window.showDirectoryPicker) {
    showCustomAlert({
      title: "瀏覽器限制",
      message: "您的瀏覽器不支援直接選取本地資料夾（File System Access API）。系統將透過瀏覽器預設下載機制自動下載保存。",
      icon: "ℹ️",
      anchor: anchor
    });
    return;
  }
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    if (dirHandle) {
      localDirectoryHandle = dirHandle;
      localStorage.setItem("cms_local_dir_name", dirHandle.name);
      localStorage.setItem("cms_auto_download_local", "true");
      
      const autoCheckbox = document.getElementById("autoDownloadLocalCheckbox");
      if (autoCheckbox) autoCheckbox.checked = true;

      const pathDisplay = document.getElementById("localDirPathDisplay");
      if (pathDisplay) pathDisplay.innerText = `📁 目前指定: ${dirHandle.name}`;
      showCustomAlert({
        title: "本機儲存已就緒",
        message: `已成功指定本機儲存目錄：<b>${dirHandle.name}</b>！<br>收書落地時將自動寫入此資料夾。`,
        icon: "📁",
        type: "success",
        anchor: anchor
      });
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      console.error("選取目錄失敗:", err);
      showCustomAlert({
        title: "選取目錄失敗",
        message: `選取目錄失敗: ${err.message}`,
        icon: "❌",
        type: "error",
        anchor: anchor
      });
    }
  }
}

async function autoSyncBookToLocalDisk(workId, title, format, jobId) {
  if (localStorage.getItem("cms_auto_download_local") !== "true") return;
  if (!workId) return;

  await saveSingleBookToLocalDisk(workId, title, format);
}

async function saveSingleBookToLocalDisk(workId, title, format) {
  if (!workId) return;
  const ext = (format || "pdf").toLowerCase().includes("epub") ? "epub" : "pdf";
  const cleanTitle = (title || "book").replace(/[\\/:*?"<>|]/g, "_").trim();
  const filename = `${cleanTitle}.${ext}`;
  const rawUrl = `${BASE_PATH}/api/files/${workId}/raw`;

  // 若使用者已透過 File System Access API 指定本機資料夾，直接寫入檔案
  if (localDirectoryHandle) {
    try {
      const fileHandle = await localDirectoryHandle.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      const res = await fetch(rawUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.body.pipeTo(writable);
      console.log(`[Local Disk Sync] 已成功直接寫入本機硬碟: ${filename}`);
      return;
    } catch (fsErr) {
      console.warn("[Local Disk Sync] File System API 寫入失敗，降級為瀏覽器下載觸發:", fsErr);
    }
  }

  // 瀏覽器原生下載觸發
  const a = document.createElement("a");
  a.href = rawUrl;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentNode) document.body.removeChild(a);
  }, 2000);
  console.log(`[Local Disk Sync] 已觸發瀏覽器下載至本機: ${filename}`);
}

