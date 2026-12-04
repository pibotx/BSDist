// scroll-guard.js -- Preserves scroll positions in the floating HUD across periodic re-renders
(function () {
  'use strict';

  const savedWrapScrollByTab = Object.create(null);
  const savedInnerScrollByKey = Object.create(null);
  let isRestoring = false;
  let attachedHud = null;

  function getActiveTabName(hud) {
    const activeTabBtn = hud.querySelector('.bs-hud-tab.active');
    if (activeTabBtn && activeTabBtn.dataset && activeTabBtn.dataset.tab) {
      return activeTabBtn.dataset.tab;
    }
    const activePanel = hud.querySelector('.bs-hud-panel.active');
    if (activePanel && activePanel.id) {
      return activePanel.id.replace(/^bs-panel-/, '');
    }
    return 'orders';
  }

  function getInnerKey(el) {
    if (!el || !el.classList) return null;
    if (el.classList.contains('bs-orders-list')) return 'orders-list';
    if (el.classList.contains('bs-task-list')) return 'task-list';
    return null;
  }

  function restoreScrollPositions(hud) {
    if (!hud) return;
    const tab = getActiveTabName(hud);
    const wrap = hud.querySelector('.bs-hud-tab-content-wrap');
    const ordersList = hud.querySelector('#bs-panel-orders .bs-orders-list');
    const taskList = hud.querySelector('#bs-panel-tasks .bs-task-list');

    const apply = () => {
      isRestoring = true;
      try {
        if (wrap && typeof savedWrapScrollByTab[tab] === 'number' && savedWrapScrollByTab[tab] > 0) {
          wrap.scrollTop = savedWrapScrollByTab[tab];
        }
        if (ordersList && typeof savedInnerScrollByKey['orders-list'] === 'number' && savedInnerScrollByKey['orders-list'] > 0) {
          ordersList.scrollTop = savedInnerScrollByKey['orders-list'];
        }
        if (taskList && typeof savedInnerScrollByKey['task-list'] === 'number' && savedInnerScrollByKey['task-list'] > 0) {
          taskList.scrollTop = savedInnerScrollByKey['task-list'];
        }
      } finally {
        isRestoring = false;
      }
    };

    apply();
    requestAnimationFrame(apply);
  }

  function attachToHud(hud) {
    if (!hud || attachedHud === hud) return;
    attachedHud = hud;

    // Capture user-initiated scroll changes on both outer wrapper and inner lists
    hud.addEventListener('scroll', (e) => {
      if (isRestoring) return;
      const target = e.target;
      if (!target || !(target instanceof HTMLElement)) return;

      // Ignore synthetic 0-scroll events fired when innerHTML clears a container
      if (target.scrollTop === 0 && target.scrollHeight <= target.clientHeight) {
        return;
      }

      if (target.classList.contains('bs-hud-tab-content-wrap')) {
        const tab = getActiveTabName(hud);
        savedWrapScrollByTab[tab] = target.scrollTop;
      } else {
        const key = getInnerKey(target);
        if (key) {
          savedInnerScrollByKey[key] = target.scrollTop;
        }
      }
    }, true);

    // Reset saved scroll only when the user intentionally switches tabs or filter chips
    hud.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !(target instanceof HTMLElement)) return;
      const tabBtn = target.closest('.bs-hud-tab');
      if (tabBtn && tabBtn.dataset && tabBtn.dataset.tab) {
        savedWrapScrollByTab[tabBtn.dataset.tab] = 0;
        if (tabBtn.dataset.tab === 'both') {
          savedInnerScrollByKey['orders-list'] = 0;
          savedInnerScrollByKey['task-list'] = 0;
        }
        if (tabBtn.dataset.tab === 'orders') savedInnerScrollByKey['orders-list'] = 0;
        if (tabBtn.dataset.tab === 'tasks') savedInnerScrollByKey['task-list'] = 0;
        return;
      }
      if (target.closest('.bs-filter-chip')) {
        savedWrapScrollByTab['both'] = 0;
        savedWrapScrollByTab['orders'] = 0;
        savedInnerScrollByKey['orders-list'] = 0;
      }
    }, true);

    const wrap = hud.querySelector('.bs-hud-tab-content-wrap');
    if (wrap) {
      const panelObserver = new MutationObserver(() => {
        restoreScrollPositions(hud);
      });
      panelObserver.observe(wrap, { childList: true, subtree: true });
    }
  }

  const existingHud = document.getElementById('bloomshire-unified-hud');
  if (existingHud) {
    attachToHud(existingHud);
  } else {
    const bootObserver = new MutationObserver(() => {
      const hud = document.getElementById('bloomshire-unified-hud');
      if (hud) {
        bootObserver.disconnect();
        attachToHud(hud);
      }
    });
    bootObserver.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
