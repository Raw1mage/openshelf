// 閱讀器 UI 顯示隱藏控制、工具列/快捷鍵事件與畫布拖曳

let uiVisible = true;
let hideTimer = null;

function showUI(autoHideMs = 2000) {
  const header = document.getElementById("readerHeader");
  const scrubber = document.getElementById("floatingScrubber");
  const zoneLeft = document.getElementById("zoneLeft");
  const zoneRight = document.getElementById("zoneRight");

  if (header) header.classList.remove("ui-hidden");
  if (scrubber) scrubber.classList.remove("ui-hidden");
  if (zoneLeft) zoneLeft.classList.remove("ui-hidden");
  if (zoneRight) zoneRight.classList.remove("ui-hidden");
  uiVisible = true;

  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  if (autoHideMs > 0) {
    hideTimer = setTimeout(() => {
      hideUI();
    }, autoHideMs);
  }
}

function hideUI() {
  const header = document.getElementById("readerHeader");
  const scrubber = document.getElementById("floatingScrubber");
  const zoneLeft = document.getElementById("zoneLeft");
  const zoneRight = document.getElementById("zoneRight");

  if (header) header.classList.add("ui-hidden");
  if (scrubber) scrubber.classList.add("ui-hidden");
  if (zoneLeft) zoneLeft.classList.add("ui-hidden");
  if (zoneRight) zoneRight.classList.add("ui-hidden");
  uiVisible = false;

  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function toggleUI() {
  if (uiVisible) {
    hideUI();
  } else {
    showUI(2000);
  }
}

function initControls() {
  document.getElementById("prevPageBtn").addEventListener("click", () => {
    prevPage();
    showUI(2000);
  });
  document.getElementById("nextPageBtn").addEventListener("click", () => {
    nextPage();
    showUI(2000);
  });

  // 畫面左/右邊緣感測翻頁（按一下立刻翻頁，永不 disable）
  const zoneLeft = document.getElementById("zoneLeft");
  const zoneRight = document.getElementById("zoneRight");

  if (zoneLeft) {
    zoneLeft.addEventListener("click", (e) => {
      e.stopPropagation();
      prevPage();
    });
    zoneLeft.addEventListener("touchend", (e) => {
      e.stopPropagation();
      prevPage();
    }, { passive: true });
  }

  if (zoneRight) {
    zoneRight.addEventListener("click", (e) => {
      e.stopPropagation();
      nextPage();
    });
    zoneRight.addEventListener("touchend", (e) => {
      e.stopPropagation();
      nextPage();
    }, { passive: true });
  }

  // 手機全螢幕手勢：單擊翻頁（點左側/點右側）、雙擊/中央喚醒、左右滑動翻頁
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  window.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartTime = Date.now();
    } else if (e.touches.length === 2) {
      isPinching = true;
      pinchStartDistance = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartScale = currentScale;
    }
  }, { passive: true });

  window.addEventListener("touchend", (e) => {
    // 若點擊在控制列本體或按鈕上，交由原生事件處理
    if (e.target.closest("#readerHeader") || e.target.closest("#floatingScrubber") || e.target.closest("button") || e.target.closest("input") || e.target.closest(".page-edge-zone")) {
      return;
    }

    if (isPinching) {
      isPinching = false;
      const canvas1 = document.getElementById("pdfCanvas1");
      const canvas2 = document.getElementById("pdfCanvas2");
      if (canvas1) canvas1.style.transform = "";
      if (canvas2) canvas2.style.transform = "";
      return;
    }

    if (e.changedTouches && e.changedTouches.length === 1) {
      const touch = e.changedTouches[0];
      const now = Date.now();
      const deltaX = touch.clientX - touchStartX;
      const deltaY = touch.clientY - touchStartY;
      const moveDist = Math.hypot(deltaX, deltaY);
      const elapsed = now - touchStartTime;

      // 1. 水平快速滑動翻頁 (Swipe Gesture)
      if (Math.abs(deltaX) > 40 && Math.abs(deltaY) < 65 && elapsed < 450) {
        if (deltaX < -40) {
          nextPage(); // 向左滑 ➔ 下一頁
        } else if (deltaX > 40) {
          prevPage(); // 向右滑 ➔ 上一頁
        }
        lastTapTime = 0;
        return;
      }

      // 2. 單擊 / 雙擊觸控處理（手指移動小於 20px 且時間小於 400ms）
      if (moveDist < 20 && elapsed < 400) {
        const doubleTapDist = Math.hypot(touch.clientX - lastTapX, touch.clientY - lastTapY);
        
        if (now - lastTapTime < 320 && doubleTapDist < 35) {
          // 雙擊畫面：喚醒 / 隱藏控制列
          toggleUI();
          lastTapTime = 0;
        } else {
          lastTapTime = now;
          lastTapX = touch.clientX;
          lastTapY = touch.clientY;

          // 單擊畫面：按一下立刻翻頁！
          const screenW = window.innerWidth;
          const ratioX = touch.clientX / screenW;

          if (ratioX < 0.35) {
            // 點擊左側 35% ➔ 按一下立刻翻上一頁
            prevPage();
          } else if (ratioX > 0.65) {
            // 點擊右側 35% ➔ 按一下立刻翻下一頁
            nextPage();
          } else {
            // 點擊中央 30% ➔ 喚醒或切換控制列
            toggleUI();
          }
        }
      }
    }
  }, { passive: true });

  // 桌面滑鼠點擊畫面左右側直接翻頁
  const readerContainer = document.getElementById("readerContainer");
  if (readerContainer) {
    readerContainer.addEventListener("click", (e) => {
      if (readerContainer.classList.contains("is-dragging") || e.target.closest("#readerHeader") || e.target.closest("#floatingScrubber") || e.target.closest("button") || e.target.closest("input") || e.target.closest(".page-edge-zone")) {
        return;
      }
      const screenW = window.innerWidth;
      const ratioX = e.clientX / screenW;
      if (ratioX < 0.35) {
        prevPage();
      } else if (ratioX > 0.65) {
        nextPage();
      } else {
        toggleUI();
      }
    });
  }

  window.addEventListener("dblclick", (e) => {
    if (e.target.closest("#readerHeader") || e.target.closest("#floatingScrubber")) return;
    toggleUI();
  });

  // 控制條觸控與懸停時維持顯示
  const floatingScrubberEl = document.getElementById("floatingScrubber");
  const readerHeaderEl = document.getElementById("readerHeader");
  
  [floatingScrubberEl, readerHeaderEl].forEach(el => {
    if (!el) return;
    el.addEventListener("touchstart", () => {
      if (hideTimer) clearTimeout(hideTimer);
    }, { passive: true });
    el.addEventListener("mouseenter", () => {
      if (hideTimer) clearTimeout(hideTimer);
    });
    el.addEventListener("mouseleave", () => {
      if (uiVisible) showUI(2000);
    });
  });

  // 雙指手勢縮放 (Multi-Touch Pinch-to-Zoom)
  let pinchStartDistance = 0;
  let pinchStartScale = 1.25;
  let isPinching = false;

  window.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      isPinching = true;
      pinchStartDistance = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartScale = currentScale;
    }
  }, { passive: true });

  window.addEventListener("touchmove", (e) => {
    if (isPinching && e.touches.length === 2 && pinchStartDistance > 0) {
      const currentDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const scaleMultiplier = currentDist / pinchStartDistance;
      
      const canvas1 = document.getElementById("pdfCanvas1");
      const canvas2 = document.getElementById("pdfCanvas2");
      if (canvas1) {
        canvas1.style.transform = `scale(${scaleMultiplier})`;
        canvas1.style.transformOrigin = "center center";
      }
      if (canvas2) {
        canvas2.style.transform = `scale(${scaleMultiplier})`;
        canvas2.style.transformOrigin = "center center";
      }
    }
  }, { passive: true });

  window.addEventListener("touchend", (e) => {
    if (isPinching && e.touches.length < 2) {
      isPinching = false;
      const canvas1 = document.getElementById("pdfCanvas1");
      const canvas2 = document.getElementById("pdfCanvas2");
      if (canvas1) canvas1.style.transform = "";
      if (canvas2) canvas2.style.transform = "";
      
      if (pinchStartDistance > 0 && e.changedTouches && e.changedTouches.length > 0) {
        const lastDist = Math.hypot(
          e.changedTouches[0].clientX - (e.touches[0] ? e.touches[0].clientX : e.changedTouches[0].clientX),
          e.changedTouches[0].clientY - (e.touches[0] ? e.touches[0].clientY : e.changedTouches[0].clientY)
        );
        if (lastDist > 0) {
          const multiplier = lastDist / pinchStartDistance;
          if (multiplier > 1.15 || multiplier < 0.85) {
            currentScale = Math.min(3.5, Math.max(0.5, currentScale * multiplier));
            if (bookFormat === "pdf") {
              queueRenderPage(currentPageNum);
            }
          }
        }
      }
      pinchStartDistance = 0;
    }
  }, { passive: true });

  // 雙頁/單頁模式偏好記憶與切換
  const spreadBtn = document.getElementById("spreadToggleBtn");
  const savedSpread = localStorage.getItem("cms_reader_spread");
  if (savedSpread !== null) {
    isSpreadMode = savedSpread === "true";
  } else {
    isSpreadMode = window.innerWidth >= 1100;
  }

  spreadBtn.innerText = isSpreadMode ? "📄" : "📖";
  spreadBtn.title = isSpreadMode ? "切換單頁模式" : "切換雙頁模式";
  if (isSpreadMode) {
    spreadBtn.classList.add("active");
  } else {
    spreadBtn.classList.remove("active");
  }

  spreadBtn.addEventListener("click", () => {
    isSpreadMode = !isSpreadMode;
    spreadBtn.innerText = isSpreadMode ? "📄" : "📖";
    spreadBtn.title = isSpreadMode ? "切換單頁模式" : "切換雙頁模式";
    if (isSpreadMode) {
      spreadBtn.classList.add("active");
    } else {
      spreadBtn.classList.remove("active");
    }
    localStorage.setItem("cms_reader_spread", isSpreadMode);
    if (bookFormat === "pdf") {
      queueRenderPage(currentPageNum);
    } else if (epubRendition) {
      epubRendition.spread(isSpreadMode ? "always" : "none");
    }
    showUI(2000);
  });

  // 滑鼠拖曳平移畫面 (Mouse Pan & Drag to Scroll)
  initPanAndDrag();

  // 頁碼直接輸入
  document.getElementById("pageInput").addEventListener("change", (e) => {
    const val = parseInt(e.target.value);
    if (bookFormat === "pdf" && !isNaN(val) && val >= 1 && val <= totalPagesCount) {
      currentPageNum = val;
      queueRenderPage(currentPageNum);
    }
    showUI(2000);
  });

  // 底部懸浮滑桿快速翻頁
  const pageSlider = document.getElementById("pageSlider");
  const scrubberBubble = document.getElementById("scrubberBubble");

  pageSlider.addEventListener("input", (e) => {
    if (hideTimer) clearTimeout(hideTimer);
    const targetPage = parseInt(e.target.value);
    scrubberBubble.innerText = `第 ${targetPage} 頁`;
  });

  pageSlider.addEventListener("change", (e) => {
    const targetPage = parseInt(e.target.value);
    if (bookFormat === "pdf" && !isNaN(targetPage) && targetPage >= 1 && targetPage <= totalPagesCount) {
      currentPageNum = targetPage;
      queueRenderPage(currentPageNum);
    }
    showUI(2000);
  });

  // 縮放控制
  document.getElementById("zoomInBtn").addEventListener("click", () => {
    if (bookFormat === "pdf") {
      currentScale += 0.2;
      queueRenderPage(currentPageNum);
    }
    showUI(2000);
  });

  document.getElementById("zoomOutBtn").addEventListener("click", () => {
    if (bookFormat === "pdf" && currentScale > 0.5) {
      currentScale -= 0.2;
      queueRenderPage(currentPageNum);
    }
    showUI(2000);
  });

  document.getElementById("fullscreenBtn").addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
    showUI(2000);
  });

  // 鍵盤方向鍵監聽
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") {
      prevPage();
      showUI(2000);
    } else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
      nextPage();
      showUI(2000);
    }
  });

  document.getElementById("fullscreenBtn").addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  });

  // 鍵盤方向鍵監聽
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "ArrowLeft" || e.key === "PageUp") {
      prevPage();
    } else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
      nextPage();
    }
  });
}


function initPanAndDrag() {
  const container = document.getElementById("readerContainer");
  if (!container) return;

  let isDown = false;
  let startX, startY;
  let scrollLeft, scrollTop;

  container.addEventListener("mousedown", (e) => {
    // 忽略邊緣翻頁區塊、底部滑桿或文字輸入框
    if (e.target.closest(".page-edge-zone") || e.target.closest(".floating-scrubber") || e.target.tagName === "INPUT" || e.target.tagName === "BUTTON") {
      return;
    }
    isDown = true;
    startX = e.pageX - container.offsetLeft;
    startY = e.pageY - container.offsetTop;
    scrollLeft = container.scrollLeft;
    scrollTop = container.scrollTop;
  });

  window.addEventListener("mouseup", (e) => {
    if (isDown) {
      isDown = false;
      const walkX = (e.pageX - container.offsetLeft) - startX;
      const walkY = (e.pageY - container.offsetTop) - startY;
      
      // 若水平拖曳超過 55px 且未大幅放大橫向捲動，觸發滑動翻頁
      if (Math.abs(walkX) > 55 && Math.abs(walkY) < 70 && container.scrollWidth <= container.clientWidth + 40) {
        if (walkX < -55) {
          nextPage();
        } else if (walkX > 55) {
          prevPage();
        }
      }
      setTimeout(() => container.classList.remove("is-dragging"), 60);
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDown) return;
    const x = e.pageX - container.offsetLeft;
    const y = e.pageY - container.offsetTop;
    const walkX = (x - startX);
    const walkY = (y - startY);
    if (Math.abs(walkX) > 10 || Math.abs(walkY) > 10) {
      container.classList.add("is-dragging");
    }
    container.scrollLeft = scrollLeft - walkX;
    container.scrollTop = scrollTop - walkY;
  });
}
