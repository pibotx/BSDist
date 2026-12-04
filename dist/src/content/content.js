// content.js -- UNIFIED IN-GAME FLOATING HUD COMMAND CENTER
//
// Injected into https://bloomshire.xyz/play/* to render a draggable, collapsible,
// multi-tab glassmorphic in-game HUD (#bloomshire-unified-hud).
// Integrates Angling Studio, Weather Radar, Daily Tasks & Solvers, Energy Telemetry,
// separate Set Sail buttons in the extended HUD menu, and In-Game Settings.

(function () {
  'use strict';

  // ==========================================
  // PURE DOMAIN HELPER FUNCTIONS (from hud-core.js)
  // ==========================================

  function clampViewportPosition(pos, hudDim, windowDim, margin = 10) {
    const pX = pos?.x ?? 0;
    const pY = pos?.y ?? 0;
    const wWidth = Math.max(100, windowDim?.innerWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1920));
    const wHeight = Math.max(100, windowDim?.innerHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 1080));
    const hWidth = Math.max(50, hudDim?.width ?? 440);
    const hHeight = Math.max(20, hudDim?.height ?? 100);

    const maxX = Math.max(margin, wWidth - hWidth - margin);
    const maxY = Math.max(margin, wHeight - hHeight - margin);

    return {
      x: Math.round(Math.max(margin, Math.min(maxX, pX))),
      y: Math.round(Math.max(margin, Math.min(maxY, pY)))
    };
  }

  // ==========================================
  // PURE LICENSING CORE FUNCTIONS (from license-core.js)
  // ==========================================

  const KEY_FORMAT_REGEX = /^BLM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;

  function normalizeLicenseKey(rawKey) {
    if (typeof rawKey !== 'string') return '';
    const trimmed = rawKey.trim().toUpperCase();
    const stripped = trimmed.replace(/[^A-Z0-9]/g, '');
    if (stripped.length === 15 && stripped.startsWith('BLM')) {
      return `BLM-${stripped.slice(3, 7)}-${stripped.slice(7, 11)}-${stripped.slice(11, 15)}`;
    }
    return trimmed;
  }

  function isValidKeyFormat(key) {
    if (!key || typeof key !== 'string') return false;
    return KEY_FORMAT_REGEX.test(key.trim());
  }

  function generateHwid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function formatExpirationCountdown(expiresAt, now = Date.now()) {
    if (expiresAt === null || expiresAt === undefined || expiresAt === Infinity) return 'Lifetime';
    const exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp <= 0) return 'Unlicensed';
    const remMs = exp - now;
    if (remMs <= 0) return 'Expired';
    const totalSecs = Math.floor(remMs / 1000);
    const totalMins = Math.floor(totalSecs / 60);
    const totalHours = Math.floor(totalMins / 60);
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    const mins = totalMins % 60;
    if (days >= 1) return `${days}d ${hours}h left`;
    if (hours >= 1) return `${hours}h ${mins}m left`;
    return `${Math.max(1, mins)}m left`;
  }

  function isExpiringSoon(expiresAt, now = Date.now(), thresholdHours = 24) {
    if (expiresAt === null || expiresAt === undefined || expiresAt === Infinity) return false;
    const exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp <= 0) return false;
    const remMs = exp - now;
    return remMs > 0 && remMs <= thresholdHours * 3600_000;
  }

  function evaluateLicenseStatus(session, now = Date.now()) {
    if (!session || typeof session !== 'object' || !session.licenseKey) return 'UNLICENSED';
    if (session.status === 'REVOKED') return 'REVOKED';
    if (session.status === 'TAMPERED' || session.isTampered) return 'TAMPERED';
    if (session.expiresAt !== null && session.expiresAt !== undefined && session.expiresAt !== Infinity) {
      const exp = Number(session.expiresAt);
      if (Number.isFinite(exp) && now >= exp) return 'EXPIRED';
    }
    return 'ACTIVE';
  }

  function detectClockRollback(session, now = Date.now()) {
    if (!session || typeof session !== 'object') return false;
    const serverTime = Number(session.lastServerTime);
    if (!Number.isFinite(serverTime) || serverTime <= 0) return false;
    return false; // clock-rollback gating removed: local clock drift must not lock out a valid license
  }

  function resolveFeatureGate(session, now = Date.now()) {
    const status = evaluateLicenseStatus(session, now);
    const rollback = detectClockRollback(session, now);
    const isUnlocked = status === 'ACTIVE' && !rollback;
    const isLifetime = session?.plan === 'lifetime' || session?.expiresAt === Infinity || session?.expiresAt === null;
    const countdownText = isLifetime ? 'Lifetime' : (session?.expiresAt ? formatExpirationCountdown(session.expiresAt, now) : 'Unlicensed');
    const expiringSoon = isLifetime ? false : isExpiringSoon(session?.expiresAt, now);

    return {
      isUnlocked,
      status: rollback ? 'CLOCK_TAMPERED' : status,
      isClockTampered: rollback,
      countdownText,
      isExpiringSoon: expiringSoon,
      plan: session?.plan || 'none',
      canUseHud: isUnlocked,
      canAutoFish: isUnlocked,
      canGodMode: isUnlocked,
      canAutoReel: isUnlocked,
      canBossTeleport: isUnlocked,
      canBankRecall: isUnlocked,
      canStoreOrders: isUnlocked
    };
  }

  function calculateEnergyRestoration(currentEnergy, maxEnergy = 100, regenRatePerSecond = 0.1) {
    const max = Math.max(1, maxEnergy);
    const current = Math.max(0, Math.min(max, currentEnergy ?? 0));
    const needed = Math.max(0, max - current);
    const rate = Math.max(0.001, regenRatePerSecond);

    const secondsToFull = needed === 0 ? 0 : Math.ceil(needed / rate);
    const minutes = Math.floor(secondsToFull / 60);
    const seconds = secondsToFull % 60;
    const formatted = needed === 0 ? 'Full' : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    const percentage = Math.round((current / max) * 100);

    return {
      currentEnergy: current,
      maxEnergy: max,
      energyPercentage: percentage,
      regenRatePerSecond: rate,
      secondsToFull,
      formattedTimeToFull: formatted,
      isFull: current >= max
    };
  }

  function calculateRawLaborBracket(fpEarnedToday = 0) {
    const fp = Math.max(0, fpEarnedToday);

    if (fp <= 5000) {
      return {
        fpEarnedToday: fp,
        tier: 1,
        multiplier: 1.0,
        tierLabel: 'Tier 1 (100% FP Rate)',
        nextTierCap: 5000,
        fpRemainingInTier: 5000 - fp,
        isDiminished: false
      };
    }

    if (fp <= 10000) {
      return {
        fpEarnedToday: fp,
        tier: 2,
        multiplier: 0.5,
        tierLabel: 'Tier 2 (50% FP Rate)',
        nextTierCap: 10000,
        fpRemainingInTier: 10000 - fp,
        isDiminished: true
      };
    }

    return {
      fpEarnedToday: fp,
      tier: 3,
      multiplier: 0.25,
      tierLabel: 'Tier 3 (25% Soft Cap)',
      nextTierCap: null,
      fpRemainingInTier: 0,
      isDiminished: true
    };
  }

  function getDefaultHudPreferences() {
    return {
      savedPosition: null,
      defaultExpanded: false,
      opacity: 0.95,
      scale: 1.0,
      hotkeys: {
        toggleHud: 'F10',
        toggleTasks: 'F9'
      },
      pinnedTab: 'angling',
      showCelebrationToasts: true
    };
  }

  function sanitizeNumeric(val, fallback) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (val && typeof val === 'object') {
      for (const k of ['val', 'current', 'n', 'amount']) {
        if (typeof val[k] === 'number' && Number.isFinite(val[k])) return val[k];
      }
    }
    return fallback;
  }

  // ==========================================
  // GENERAL STORE ORDERS CORE LOGIC
  // ==========================================

  const DEFAULT_ORDER_FP = 40;

  const ITEM_SOURCE_CATALOG = {
    carrot: { name: 'Carrot', category: 'FARMING', location: 'Farm Plot', detail: '4m growth time; Greta seeds (15g)', rainAffinity: false },
    tomato: { name: 'Tomato', category: 'FARMING', location: 'Farm Plot', detail: '10m growth time; Greta seeds (35g)', rainAffinity: false },
    potato: { name: 'Potato', category: 'FARMING', location: 'Farm Plot', detail: '6m growth time; Greta seeds (25g)', rainAffinity: false },
    cabbage: { name: 'Cabbage', category: 'FARMING', location: 'Farm Plot', detail: '15m growth time; Greta seeds (50g)', rainAffinity: false },
    wheat: { name: 'Wheat', category: 'FARMING', location: 'Farm Plot', detail: '8m growth time; Greta seeds (20g)', rainAffinity: false },
    strawberry: { name: 'Strawberry', category: 'FARMING', location: 'Farm Plot', detail: '25m growth time; Greta seeds (80g)', rainAffinity: false },
    pumpkin: { name: 'Pumpkin', category: 'FARMING', location: 'Farm Plot', detail: '45m growth time; Greta seeds (120g)', rainAffinity: false },
    corn: { name: 'Corn', category: 'FARMING', location: 'Farm Plot', detail: '30m growth time; Greta seeds (90g)', rainAffinity: false },

    bass: { name: 'Bass', category: 'FISHING', location: 'Town Lake / River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    carp: { name: 'Carp', category: 'FISHING', location: 'Farm Pond / River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    salmon: { name: 'Salmon', category: 'FISHING', location: 'Highland Waterfall', detail: 'Uncommon catch; Iron Rod+', rainAffinity: true },
    pike: { name: 'Pike', category: 'FISHING', location: 'Deep River', detail: 'Uncommon catch; Iron Rod+', rainAffinity: true },
    tuna: { name: 'Tuna', category: 'FISHING', location: 'Ocean Pier', detail: 'Rare catch; Amethyst Rod+', rainAffinity: false },
    amethyst_koi: { name: 'Amethyst Koi', category: 'FISHING', location: 'Mystic Grotto', detail: 'Legendary catch; Amethyst Rod only', rainAffinity: true },

    egg: { name: 'Egg', category: 'FORAGING', location: 'Coop / Chicken', detail: 'Feed chickens with Feed Bin', rainAffinity: false },
    milk: { name: 'Milk', category: 'FORAGING', location: 'Barn / Cow', detail: 'Feed cows with Feed Bin', rainAffinity: false },
    wool: { name: 'Wool', category: 'FORAGING', location: 'Barn / Sheep', detail: 'Feed sheep with Feed Bin', rainAffinity: false },
    mushroom: { name: 'Mushroom', category: 'FORAGING', location: 'Forest Groves', detail: 'Wild forage in forest tiles', rainAffinity: true },

    grilled_fish: { name: 'Grilled Fish', category: 'COOKING', location: 'Campfire / Kitchen', detail: 'Recipe: 1x Any Fish (Stamina +15)', rainAffinity: false },
    fried_egg: { name: 'Fried Egg', category: 'COOKING', location: 'Kitchen Stove', detail: 'Recipe: 1x Egg (Stamina +10)', rainAffinity: false },
    vegetable_soup: { name: 'Vegetable Soup', category: 'COOKING', location: 'Kitchen Pot', detail: 'Recipe: 2x Mixed Veggies', rainAffinity: false }
  };

  function normalizeInventory(rawBag) {
    const stock = new Map();
    if (!rawBag) return stock;

    if (Array.isArray(rawBag)) {
      for (const entry of rawBag) {
        if (!entry) continue;
        const key = (entry.id || entry.name || (typeof entry === 'string' ? entry : '')).toLowerCase().trim();
        if (!key) continue;
        const count = typeof entry.n === 'number' ? entry.n : typeof entry.count === 'number' ? entry.count : 1;
        stock.set(key, (stock.get(key) || 0) + count);
      }
    } else if (typeof rawBag === 'object') {
      for (const [rawKey, countVal] of Object.entries(rawBag)) {
        if (!rawKey) continue;
        const key = rawKey.toLowerCase().trim();
        const count = typeof countVal === 'number' ? countVal : typeof countVal?.n === 'number' ? countVal.n : 1;
        stock.set(key, (stock.get(key) || 0) + count);
      }
    }

    return stock;
  }

  function getItemSourceHint(itemId = '') {
    const cleanId = String(itemId).toLowerCase().trim();
    if (ITEM_SOURCE_CATALOG[cleanId]) {
      return { ...ITEM_SOURCE_CATALOG[cleanId] };
    }
    const fallbackName = cleanId
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ') || 'Unknown Item';

    return {
      name: fallbackName,
      category: 'GENERAL',
      location: 'Bloomshire Valley',
      detail: 'Gather, harvest, or craft in Bloomshire',
      rainAffinity: false
    };
  }

  function allocateInventoryToOrders(orderEntries = [], stockMap = new Map()) {
    const remainingStock = new Map(stockMap);
    const allocations = [];

    for (const order of orderEntries) {
      if (!order || order.isDone) {
        allocations.push(0);
        continue;
      }

      const key = (order.itemId || '').toLowerCase().trim();
      const needed = Math.max(1, order.countRequired || 1);
      const available = remainingStock.get(key) || 0;

      if (available >= needed) {
        allocations.push(needed);
        remainingStock.set(key, available - needed);
      } else {
        allocations.push(available);
        remainingStock.set(key, 0);
      }
    }

    return allocations;
  }

  function parseStoreOrders(rawOrders, rawBag = []) {
    let list = [];
    let doneIds = [];

    if (Array.isArray(rawOrders)) {
      list = rawOrders;
    } else if (rawOrders && typeof rawOrders === 'object') {
      list = Array.isArray(rawOrders.list) ? rawOrders.list : [];
      doneIds = Array.isArray(rawOrders.done) ? rawOrders.done.map(String) : [];
    }

    const stockMap = normalizeInventory(rawBag);

    const normalizedList = list.map((item, idx) => {
      const id = item?.id ? String(item.id) : `ord_${idx}`;
      const rawItem = item?.item || item?.req || item?.id || '';
      const itemId = (typeof rawItem === 'string' ? rawItem : rawItem?.id || '').toLowerCase().trim();
      const countRequired = typeof item?.n === 'number' ? item.n : typeof item?.count === 'number' ? item.count : 1;
      const isDone = doneIds.includes(id) || !!item?.done;
      const rewardGold = typeof item?.reward?.gold === 'number' ? item.reward.gold : typeof item?.gold === 'number' ? item.gold : 50;
      const rewardFp = typeof item?.reward?.fp === 'number' ? item.reward.fp : typeof item?.fp === 'number' ? item.fp : DEFAULT_ORDER_FP;
      const npc = item?.npc || 'odette';
      const carriedCount = stockMap.get(itemId) || 0;
      const chestCount = Math.max(0, Number(item?.chestCount) || 0);
      const sourceInfo = getItemSourceHint(itemId);

      return {
        id,
        npc,
        itemId,
        itemName: sourceInfo.name,
        countRequired,
        carriedCount,
        chestCount,
        isDone,
        rewardGold,
        rewardFp,
        sourceInfo
      };
    });

    const allocations = allocateInventoryToOrders(normalizedList, stockMap);

    let totalOrders = normalizedList.length;
    let readyCount = 0;
    let doneCount = 0;
    let claimableGold = 0;
    let claimableFp = 0;
    let potentialTotalFp = 0;

    const orders = normalizedList.map((order, idx) => {
      const allocatedCount = allocations[idx] || 0;
      const isReady = !order.isDone && allocatedCount >= order.countRequired;

      if (order.isDone) {
        doneCount++;
      } else {
        potentialTotalFp += order.rewardFp;
        if (isReady) {
          readyCount++;
          claimableGold += order.rewardGold;
          claimableFp += order.rewardFp;
        }
      }

      return {
        ...order,
        allocatedCount,
        isReady
      };
    });

    const pendingCount = totalOrders - doneCount;

    return {
      orders,
      summary: {
        totalOrders,
        readyCount,
        doneCount,
        pendingCount,
        claimableGold,
        claimableFp,
        potentialTotalFp
      }
    };
  }

  function filterOrders(orders = [], filter = 'all') {
    if (!Array.isArray(orders)) return [];
    switch (filter) {
      case 'ready':
        return orders.filter((o) => o.isReady);
      case 'missing':
        return orders.filter((o) => !o.isDone && !o.isReady);
      case 'done':
        return orders.filter((o) => o.isDone);
      case 'all':
      default:
        return orders;
    }
  }

  // ==========================================
  // HUD RUNTIME STATE
  // ==========================================

  let overlayEnabled = true;
  let hudContainer = null;
  let isDragging = false;
  let dragOffset = { x: 0, y: 0 };
  let globalsBound = false;
  let tickIntervalId = null;
  let pillFpIntervalId = null;
  let lastPillTelemetry = null;
  let lastSafetyReason = null;
  const PILL_FP_SOFT_CAP = 10000;

  let hudPreferences = getDefaultHudPreferences();
  let activeTab = 'angling';

  // Licensing & Subscription State
  const DEFAULT_API_ENDPOINT = 'https://bloomshire-licensing.mlsmurfgaming04.workers.dev';
  // Paste your 2nd Cloudflare Free Tier worker URL here once deployed (or store in chrome.storage.local.bs_backup_license_endpoint):
  const DEFAULT_BACKUP_API_ENDPOINT = 'https://bloomshire-licensing-backup.mlsmurfgaming01.workers.dev';
  let licenseSession = null;
  let deviceHwid = null;
  let featureGate = resolveFeatureGate(null);
  let licenseApiEndpoint = DEFAULT_API_ENDPOINT;
  let backupLicenseApiEndpoint = DEFAULT_BACKUP_API_ENDPOINT;
  let extensionUpdateState = {
    available: false,
    currentVersion: (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) ? (chrome.runtime.getManifest().version || '1.1.0') : '1.1.0',
    latestVersion: null,
    downloadUrl: '',
    notes: '',
    dismissed: false
  };

  function compareSemver(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  function triggerExtensionDownload(url, version) {
    if (!url || !/^https:\/\//i.test(url)) {
      showActionNotice('error', 'No valid HTTPS download URL configured for this release.');
      return;
    }
    try {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.download = `bloomshire-companion-v${version || 'latest'}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showActionNotice('info', 'Downloading update ZIP... Extract over your extension folder and click Reload in chrome://extensions.');
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  function renderUpdateBanner() {
    const banner = hudContainer?.querySelector('#bs-hud-update-banner');
    if (!banner) return;
    if (!extensionUpdateState.available || extensionUpdateState.dismissed) {
      banner.style.display = 'none';
      return;
    }
    const verEl = banner.querySelector('#bs-update-ver-label');
    const noteEl = banner.querySelector('#bs-update-note-label');
    if (verEl) verEl.textContent = `v${extensionUpdateState.latestVersion}`;
    if (noteEl) {
      noteEl.textContent = extensionUpdateState.notes || 'New version ready';
      noteEl.title = extensionUpdateState.notes || '';
    }
    banner.style.display = 'flex';
  }

  async function checkForExtensionUpdate({ manual = false } = {}) {
    try {
      const currentVer = (typeof chrome !== 'undefined' && chrome.runtime?.getManifest)
        ? (chrome.runtime.getManifest().version || '1.1.0')
        : extensionUpdateState.currentVersion;
      extensionUpdateState.currentVersion = currentVer;
      const { resp } = await fetchApiWithFailover('/api/version', { method: 'GET' });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.latestVersion) {
        if (manual) showActionNotice('error', 'Could not check for updates right now.');
        return;
      }
      const isNewer = compareSemver(data.latestVersion, currentVer) > 0;
      extensionUpdateState.latestVersion = String(data.latestVersion);
      extensionUpdateState.downloadUrl = String(data.downloadUrl || '');
      extensionUpdateState.notes = String(data.notes || '');
      extensionUpdateState.available = Boolean(isNewer && extensionUpdateState.downloadUrl);
      if (isNewer) extensionUpdateState.dismissed = false;
      renderUpdateBanner();
      if (activeTab === 'settings') renderSettingsTab();
      if (manual) {
        if (extensionUpdateState.available) {
          showActionNotice('success', `Update v${extensionUpdateState.latestVersion} available!`);
        } else {
          showActionNotice('info', `You are on the latest version (v${currentVer}).`);
        }
      }
    } catch {
      if (manual) showActionNotice('error', 'Update check failed — server unreachable.');
    }
  }
  let activeBridgeNonce = null;

  function sanitizeEndpoint(url) {
    if (!url || typeof url !== 'string') return DEFAULT_API_ENDPOINT;
    let cleaned = url.trim().replace(/\/+$/, '');
    if (!cleaned || cleaned === 'https://bloomshire-licensing.workers.dev' || cleaned === 'http://bloomshire-licensing.workers.dev') {
      return DEFAULT_API_ENDPOINT;
    }
    if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
      cleaned = 'https://' + cleaned;
    }
    return cleaned;
  }

  function sanitizeOptionalEndpoint(url) {
    if (!url || typeof url !== 'string') return '';
    let cleaned = url.trim().replace(/\/+$/, '');
    if (!cleaned) return '';
    if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
      cleaned = 'https://' + cleaned;
    }
    return cleaned;
  }

  function getApiEndpointCandidates() {
    const primary = sanitizeEndpoint(licenseApiEndpoint);
    const backup = sanitizeOptionalEndpoint(backupLicenseApiEndpoint);
    const list = [primary];
    if (backup && !list.includes(backup)) list.push(backup);
    return list;
  }

  async function fetchApiWithFailover(path, init) {
    const candidates = getApiEndpointCandidates();
    let lastResp = null;
    let lastErr = null;
    for (const base of candidates) {
      try {
        const resp = await fetch(`${base}${path}`, init);
        lastResp = resp;
        if (resp.status !== 429 && resp.status < 500) {
          return { resp, baseUsed: base };
        }
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastResp) return { resp: lastResp, baseUsed: candidates[candidates.length - 1] };
    throw lastErr || new Error('All license endpoints failed');
  }

  // General Store Orders State
  let storeOrdersState = null;
  let ordersFilter = 'all';

  // World Bosses State
  let bossesState = [];
  let bossCustomPositions = {};
  let userCheckpointState = null;
  let isGodModeActive = false;
  let isFreezeBossActive = false;
  let isFreezeSummonsActive = false;
  let isFreezeAllActive = false;
  let isAutoAttackBossActive = false;
let isAutoSkipDialogsActive = false;
  let isVacuumFallenStarsActive = false;
  let softGodConfig = {
    triggerMin: 7,
    triggerMax: 31,
    autoRestoreEnabled: false,
    restoreMin: 10,
    restoreMax: 25
  };

  function normalizeSoftGodConfig(cfg) {
    const src = cfg && typeof cfg === 'object' ? cfg : {};
    const toInt = (v, fb) => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n >= 1 ? Math.min(999, n) : fb;
    };
    const triggerMin = toInt(src.triggerMin, 7);
    const triggerMax = Math.max(triggerMin, toInt(src.triggerMax, 31));
    const restoreMin = toInt(src.restoreMin, 10);
    const restoreMax = Math.max(restoreMin, toInt(src.restoreMax, 25));
    return {
      triggerMin,
      triggerMax,
      autoRestoreEnabled: Boolean(src.autoRestoreEnabled),
      restoreMin,
      restoreMax
    };
  }

  function persistAndSyncSoftGodConfig() {
    softGodConfig = normalizeSoftGodConfig(softGodConfig);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ softGodConfig });
    }
    sendBridgeCommand('UPDATE_SOFT_GOD_CONFIG', { config: softGodConfig });
  }

  const CONFIG_SCHEMA_VERSION = 1;
  const CONFIG_EXPORT_KEYS = [
    'rainPredictorSettings',
    'fishingHelperSettings',
    'bloomshireHudPreferences',
    'bossCustomPositions',
    'godModeEnabled',
    'softGodConfig',
    'freezeBossEnabled',
    'freezeSummonsEnabled',
    'freezeAllEnabled',
    'autoAttackBossEnabled',
    'autoSkipDialogsEnabled',
    'vacuumFallenStarsEnabled',
    'featureHelperSettings'
  ];
  const CONFIG_BOOLEAN_KEYS = new Set([
    'godModeEnabled',
    'freezeBossEnabled',
    'freezeSummonsEnabled',
    'freezeAllEnabled',
    'autoAttackBossEnabled',
    'autoSkipDialogsEnabled',
    'vacuumFallenStarsEnabled'
  ]);
  const CONFIG_OBJECT_KEYS = new Set([
    'rainPredictorSettings',
    'fishingHelperSettings',
    'bloomshireHudPreferences',
    'bossCustomPositions',
    'softGodConfig',
    'featureHelperSettings'
  ]);

  function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
  }

  function buildFeatureHelperSettings() {
    return {
      shroomies: {
        targets: Array.isArray(shroomiesTargets) ? [...shroomiesTargets] : null,
        radiusTiles: Number.isFinite(shroomiesRadiusTiles) ? shroomiesRadiusTiles : 6,
        autoPickup: Boolean(shroomiesAutoPickup),
        autoMove: Boolean(shroomiesAutoMove),
        energyBudget: Number.isFinite(shroomiesEnergyBudget) ? shroomiesEnergyBudget : 20,
        globalClaim: Boolean(shroomiesGlobalClaim)
      },
      farm: {
        energyBudget: Number.isFinite(farmEnergyBudget) ? farmEnergyBudget : 20,
        seedId: typeof farmSeedId === 'string' ? farmSeedId : null
      },
      mine: {
        radiusTiles: Number.isFinite(mineRadiusTiles) ? mineRadiusTiles : 6,
        globalMining: Boolean(mineGlobalMining),
        energyBudget: Number.isFinite(mineEnergyBudget) ? mineEnergyBudget : 20,
        targets: Array.isArray(mineTargets) ? [...mineTargets] : []
      }
    };
  }

  function applyFeatureHelperSettings(cfg) {
    if (!isPlainObject(cfg)) return;
    if (isPlainObject(cfg.shroomies)) {
      const s = cfg.shroomies;
      if (Array.isArray(s.targets) || s.targets === null) {
        shroomiesTargets = Array.isArray(s.targets) ? [...s.targets] : null;
      }
      if (typeof s.radiusTiles === 'number' && Number.isFinite(s.radiusTiles)) {
        shroomiesRadiusTiles = Math.max(2, Math.min(12, Math.round(s.radiusTiles)));
      }
      if (typeof s.autoPickup === 'boolean') shroomiesAutoPickup = s.autoPickup;
      if (typeof s.autoMove === 'boolean') shroomiesAutoMove = s.autoMove;
      if (typeof s.energyBudget === 'number' && Number.isFinite(s.energyBudget)) {
        shroomiesEnergyBudget = Math.max(0, Math.min(100, Math.round(s.energyBudget)));
      }
      if (typeof s.globalClaim === 'boolean') shroomiesGlobalClaim = s.globalClaim;
    }
    if (isPlainObject(cfg.farm)) {
      const f = cfg.farm;
      if (typeof f.energyBudget === 'number' && Number.isFinite(f.energyBudget)) {
        farmEnergyBudget = Math.max(0, Math.min(100, Math.round(f.energyBudget)));
      }
      if (typeof f.seedId === 'string' || f.seedId === null) {
        farmSeedId = f.seedId;
      }
    }
    if (isPlainObject(cfg.mine)) {
      const m = cfg.mine;
      if (typeof m.radiusTiles === 'number' && Number.isFinite(m.radiusTiles)) {
        mineRadiusTiles = Math.max(2, Math.min(12, Math.round(m.radiusTiles)));
      }
      if (typeof m.globalMining === 'boolean') mineGlobalMining = m.globalMining;
      if (typeof m.energyBudget === 'number' && Number.isFinite(m.energyBudget)) {
        mineEnergyBudget = Math.max(0, Math.min(100, Math.round(m.energyBudget)));
      }
      if (Array.isArray(m.targets)) mineTargets = [...m.targets];
    }
  }

  function saveFeatureHelperSettings() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ featureHelperSettings: buildFeatureHelperSettings() });
    }
  }

  function buildLiveSettingsSnapshot(storageData) {
    const base = isPlainObject(storageData) ? storageData : {};
    return {
      rainPredictorSettings: isPlainObject(base.rainPredictorSettings) ? base.rainPredictorSettings : { overlayEnabled },
      fishingHelperSettings: { ...fishingSettings },
      bloomshireHudPreferences: { ...hudPreferences },
      bossCustomPositions: { ...bossCustomPositions },
      godModeEnabled: Boolean(isGodModeActive),
      softGodConfig: normalizeSoftGodConfig(softGodConfig),
      freezeBossEnabled: Boolean(isFreezeBossActive),
      freezeSummonsEnabled: Boolean(isFreezeSummonsActive),
      freezeAllEnabled: Boolean(isFreezeAllActive),
      autoAttackBossEnabled: Boolean(isAutoAttackBossActive),
      autoSkipDialogsEnabled: Boolean(isAutoSkipDialogsActive),
      vacuumFallenStarsEnabled: Boolean(isVacuumFallenStarsActive),
      featureHelperSettings: buildFeatureHelperSettings()
    };
  }

  function saveAllSettingsToStorage() {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      showActionNotice('error', 'Storage API unavailable.');
      return;
    }
    const snapshot = buildLiveSettingsSnapshot();
    chrome.storage.local.set(snapshot, () => {
      sendBridgeCommand('UPDATE_SETTINGS', { settings: fishingSettings });
      sendBridgeCommand('UPDATE_SOFT_GOD_CONFIG', { config: softGodConfig });
      sendBridgeCommand('SYNC_GOD_MODE', { enabled: isGodModeActive, config: softGodConfig });
      sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
      sendBridgeCommand('SYNC_AUTO_ATTACK_BOSS', { enabled: isAutoAttackBossActive });
      sendBridgeCommand('SYNC_AUTO_SKIP_DIALOGS', { enabled: isAutoSkipDialogsActive });
      sendBridgeCommand('SYNC_VACUUM_FALLEN_STARS', { enabled: isVacuumFallenStarsActive });
      sendBridgeCommand('SYNC_BOSS_POSITIONS', { positions: bossCustomPositions });
      showActionNotice('success', 'All settings saved — persists across browser & PC restarts.');
    });
  }

  // Farm Telemetry State

  // Fishing Helper State
  let fishingActive = false;
  let fishingSafetyReason = null;
  let fishingStats = {
    totalCasts: 0,
    successfulCatches: 0,
    doubleCatches: 0,
    energySpent: 0
  };
  let lastDiagnostics = [];
  let fishingSettings = {
    autoCastEnabled: true,
    perfectReelEnabled: true,
    luckyFishSolver: true,
    energyBudget: 20,
    stopOnLowDurability: true,
    syncFishingQuota: true
  };

  // Daily Task Tracker State
  let currentDailyBoard = null;
  let lastBonusClaimResult = null;
  let lastTaskActionResult = null;

  // Location & Sailing State
  let locationState = {
    ready: false,
    mapId: '',
    mapName: 'Unknown',
    isHomeIsland: false,
    isBloomshire: false,
    homeMapId: 'home_island',
    bloomshireMapId: 'bloomshire',
    isSailing: false,
    sailingTarget: null
  };

  // ==========================================
  // INITIALIZATION & STORAGE SYNCHRONIZATION
  // ==========================================

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get([
      'rainPredictorSettings',
      'fishingHelperSettings',
      'fishingSessionStats',
      'dailyBoardState',
      'storeOrdersState',
      'bloomshireHudPreferences',
      'bossCustomPositions',
      'userCheckpoint',
      'godModeEnabled',
      'softGodConfig',
      'freezeBossEnabled',
      'freezeSummonsEnabled',
      'freezeAllEnabled',
      'autoAttackBossEnabled',
  'autoSkipDialogsEnabled',
      'vacuumFallenStarsEnabled',
      'featureHelperSettings',
      'fpDailyLogs',
      'bs_license_session',
      'bs_device_hwid',
      'bs_license_endpoint',
      'bs_backup_license_endpoint'
    ], (res) => {
      if (res.bs_license_endpoint) {
        licenseApiEndpoint = sanitizeEndpoint(res.bs_license_endpoint);
      } else {
        licenseApiEndpoint = DEFAULT_API_ENDPOINT;
      }
      if (res.bs_backup_license_endpoint) {
        backupLicenseApiEndpoint = sanitizeOptionalEndpoint(res.bs_backup_license_endpoint);
      } else {
        backupLicenseApiEndpoint = DEFAULT_BACKUP_API_ENDPOINT;
      }
      if (res.bs_device_hwid) {
        deviceHwid = res.bs_device_hwid;
      } else if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
        // local was wiped (e.g. unpacked extension reload); recover from sync
        chrome.storage.sync.get(['bs_device_hwid'], (syncRes) => {
          if (syncRes && syncRes.bs_device_hwid) {
            deviceHwid = syncRes.bs_device_hwid;
            chrome.storage.local.set({ bs_device_hwid: deviceHwid });
          } else {
            deviceHwid = generateHwid();
            chrome.storage.local.set({ bs_device_hwid: deviceHwid });
            chrome.storage.sync.set({ bs_device_hwid: deviceHwid });
          }
        });
      }
      if (res.bs_license_session) {
        licenseSession = res.bs_license_session;
        featureGate = resolveFeatureGate(licenseSession);
        establishBridgeSession();
      } else {
        autoReactivateFromSync();
      }
      if (res.rainPredictorSettings && res.rainPredictorSettings.overlayEnabled === false) {
        overlayEnabled = false;
      }
      if (res.fishingHelperSettings) {
        fishingSettings = { ...fishingSettings, ...res.fishingHelperSettings };
        if (fishingSettings.energyBudget == null && fishingSettings.minEnergyReserve != null) fishingSettings.energyBudget = fishingSettings.minEnergyReserve;
        sendBridgeCommand('UPDATE_SETTINGS', { settings: fishingSettings });
      }
      if (res.fishingSessionStats) {
        fishingStats = { ...fishingStats, ...res.fishingSessionStats };
      }
      if (res.dailyBoardState) {
        currentDailyBoard = res.dailyBoardState;
      }
      if (res.storeOrdersState) {
        storeOrdersState = res.storeOrdersState;
      }
      if (res.softGodConfig) {
        softGodConfig = normalizeSoftGodConfig(res.softGodConfig);
        sendBridgeCommand('UPDATE_SOFT_GOD_CONFIG', { config: softGodConfig });
      }
      if (typeof res.godModeEnabled === 'boolean') {
        isGodModeActive = res.godModeEnabled;
        sendBridgeCommand('SYNC_GOD_MODE', { enabled: isGodModeActive, config: softGodConfig });
      }
      if (typeof res.freezeBossEnabled === 'boolean') isFreezeBossActive = res.freezeBossEnabled;
      if (typeof res.freezeSummonsEnabled === 'boolean') isFreezeSummonsActive = res.freezeSummonsEnabled;
      if (typeof res.freezeAllEnabled === 'boolean') isFreezeAllActive = res.freezeAllEnabled;
      if (typeof res.freezeBossEnabled === 'boolean' || typeof res.freezeSummonsEnabled === 'boolean' || typeof res.freezeAllEnabled === 'boolean') {
        sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
      }
      if (typeof res.autoAttackBossEnabled === 'boolean') {
        isAutoAttackBossActive = res.autoAttackBossEnabled;
        sendBridgeCommand('SYNC_AUTO_ATTACK_BOSS', { enabled: isAutoAttackBossActive });
      }
      syncPillCombatDomState();
      if (typeof res.autoSkipDialogsEnabled === 'boolean') {
        isAutoSkipDialogsActive = res.autoSkipDialogsEnabled;
        sendBridgeCommand('SYNC_AUTO_SKIP_DIALOGS', { enabled: isAutoSkipDialogsActive });
      }
      if (typeof res.vacuumFallenStarsEnabled === 'boolean') {
        isVacuumFallenStarsActive = res.vacuumFallenStarsEnabled;
        sendBridgeCommand('SYNC_VACUUM_FALLEN_STARS', { enabled: isVacuumFallenStarsActive });
      }
      if (res.bossCustomPositions) {
        bossCustomPositions = { ...res.bossCustomPositions };
        sendBridgeCommand('SYNC_BOSS_POSITIONS', { positions: bossCustomPositions });
      }
      if (res.userCheckpoint) {
        userCheckpointState = { ...res.userCheckpoint };
        sendBridgeCommand('SYNC_CHECKPOINT', { checkpoint: userCheckpointState });
      }
      if (res.bloomshireHudPreferences) {
        hudPreferences = { ...hudPreferences, ...res.bloomshireHudPreferences };
      }
      if (res.featureHelperSettings) {
        applyFeatureHelperSettings(res.featureHelperSettings);
      }
      if (isPlainObject(res.fpDailyLogs)) {
        fpDailyLogs = res.fpDailyLogs;
      }
      if (hudPreferences.defaultExpanded) openToolDeck();
      if (hudPreferences.pinnedTab) {
        if (hudPreferences.pinnedTab === 'tasks' || hudPreferences.pinnedTab === 'orders') {
          activeTab = 'both';
        } else if (hudPreferences.pinnedTab === 'weather' || hudPreferences.pinnedTab === 'energy') {
          activeTab = 'both'; // (weather/energy lived on the removed Environment tab)
        } else if (hudPreferences.pinnedTab === 'features') {
          activeTab = 'angling';
        } else if (hudPreferences.pinnedTab === 'custom-tp') {
          activeTab = 'custom_tp';
        } else {
          activeTab = hudPreferences.pinnedTab;
        }
      }

      if (overlayEnabled && featureGate.isUnlocked) {
        whenGameReady(createUnifiedHUD);
      }
    });

    // Storage change listener
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') {
        if (changes.rainPredictorSettings?.newValue) {
          const cfg = changes.rainPredictorSettings.newValue;
          if (cfg.overlayEnabled === false && hudContainer) {
            hudContainer.style.display = 'none';
          } else if (cfg.overlayEnabled !== false && featureGate.isUnlocked) {
            if (!hudContainer) whenGameReady(createUnifiedHUD);
            else hudContainer.style.display = '';
          }
        }
        if (changes.fishingHelperSettings?.newValue) {
          fishingSettings = { ...fishingSettings, ...changes.fishingHelperSettings.newValue };
          if (fishingSettings.energyBudget == null && fishingSettings.minEnergyReserve != null) fishingSettings.energyBudget = fishingSettings.minEnergyReserve;
          sendBridgeCommand('UPDATE_SETTINGS', { settings: fishingSettings });
          updateHUDContent();
        }
        if (changes.bloomshireHudPreferences?.newValue) {
          hudPreferences = { ...hudPreferences, ...changes.bloomshireHudPreferences.newValue };
          applyHudCustomization();
        }
        if (changes.autoAttackBossEnabled !== undefined) {
          isAutoAttackBossActive = Boolean(changes.autoAttackBossEnabled.newValue);
          sendBridgeCommand('SYNC_AUTO_ATTACK_BOSS', { enabled: isAutoAttackBossActive });
          const aa = hudContainer?.querySelector('#bs-pill-auto-attack-btn');
          if (aa) { aa.classList.toggle('is-active', isAutoAttackBossActive); aa.textContent = isAutoAttackBossActive ? 'Atk: ON' : 'Atk'; }
        }
        if (changes.autoSkipDialogsEnabled !== undefined) {
          isAutoSkipDialogsActive = Boolean(changes.autoSkipDialogsEnabled.newValue);
          sendBridgeCommand('SYNC_AUTO_SKIP_DIALOGS', { enabled: isAutoSkipDialogsActive });
          const cbSkip = hudContainer?.querySelector('#bs-set-skip-dialogs');
          if (cbSkip) cbSkip.checked = isAutoSkipDialogsActive;
        }
        if (changes.vacuumFallenStarsEnabled !== undefined) {
          isVacuumFallenStarsActive = Boolean(changes.vacuumFallenStarsEnabled.newValue);
          sendBridgeCommand('SYNC_VACUUM_FALLEN_STARS', { enabled: isVacuumFallenStarsActive });
          const cbStars = hudContainer?.querySelector('#bs-set-vacuum-stars');
          if (cbStars) cbStars.checked = isVacuumFallenStarsActive;
        }
        if (changes.freezeBossEnabled !== undefined || changes.freezeSummonsEnabled !== undefined || changes.freezeAllEnabled !== undefined) {
          if (changes.freezeBossEnabled !== undefined) isFreezeBossActive = Boolean(changes.freezeBossEnabled.newValue);
          if (changes.freezeSummonsEnabled !== undefined) isFreezeSummonsActive = Boolean(changes.freezeSummonsEnabled.newValue);
          if (changes.freezeAllEnabled !== undefined) isFreezeAllActive = Boolean(changes.freezeAllEnabled.newValue);
          sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
          const fb = hudContainer?.querySelector('#bs-toggle-freeze-boss');
          if (fb) fb.checked = isFreezeBossActive;
          const fs = hudContainer?.querySelector('#bs-toggle-freeze-summons');
          if (fs) fs.checked = isFreezeSummonsActive;
          const fa = hudContainer?.querySelector('#bs-pill-freeze-all-btn');
          if (fa) { fa.classList.toggle('is-active', isFreezeAllActive); fa.textContent = isFreezeAllActive ? 'Freeze: ON' : 'Freeze'; }
        }
        if (changes.godModeEnabled !== undefined) {
          isGodModeActive = Boolean(changes.godModeEnabled.newValue);
          if (softGodConfig) {
          sendBridgeCommand('UPDATE_SOFT_GOD_CONFIG', { config: softGodConfig });
        }
        sendBridgeCommand('SYNC_GOD_MODE', { enabled: isGodModeActive, config: softGodConfig });
          syncGodModeDomState();
        }
        if (changes.softGodConfig?.newValue) {
          softGodConfig = normalizeSoftGodConfig(changes.softGodConfig.newValue);
          sendBridgeCommand('UPDATE_SOFT_GOD_CONFIG', { config: softGodConfig });
        }
        if (changes.bossCustomPositions?.newValue) {
          bossCustomPositions = { ...changes.bossCustomPositions.newValue };
          sendBridgeCommand('SYNC_BOSS_POSITIONS', { positions: bossCustomPositions });
        }
        if (changes.featureHelperSettings?.newValue) {
          applyFeatureHelperSettings(changes.featureHelperSettings.newValue);
        }
        if (changes.bs_license_endpoint?.newValue) {
          licenseApiEndpoint = sanitizeEndpoint(changes.bs_license_endpoint.newValue);
        }
        if (changes.bs_backup_license_endpoint !== undefined) {
          backupLicenseApiEndpoint = sanitizeOptionalEndpoint(changes.bs_backup_license_endpoint.newValue) || DEFAULT_BACKUP_API_ENDPOINT;
        }
        if (changes.bs_license_session) {
          licenseSession = changes.bs_license_session.newValue || null;
          featureGate = resolveFeatureGate(licenseSession);
          establishBridgeSession();
          if (featureGate.isUnlocked) {
            if (!hudContainer && overlayEnabled) {
              whenGameReady(createUnifiedHUD);
            } else if (hudContainer) {
              hudContainer.style.display = '';
              syncLicenseLockoutUI();
            }
          } else {
            if (hudContainer) {
              hudContainer.style.display = 'none';
              syncLicenseLockoutUI();
            }
          }
        }
      }
    });

    // Browser Action Popup message listener
    chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
      if (req.type === 'LICENSE_EXPIRED' || req.type === 'LICENSE_LOCKOUT') {
        if (licenseSession) licenseSession.status = req.reason || 'EXPIRED';
        featureGate = resolveFeatureGate(licenseSession);
        establishBridgeSession();
        if (licenseSession) licenseSession.status = 'EXPIRED';
        featureGate = resolveFeatureGate(licenseSession);
        if (hudContainer) {
          hudContainer.style.display = 'none';
          syncLicenseLockoutUI();
        }
        showActionNotice('error', 'Subscription Expired! Automation paused.');
        return true;
      }
      if (req.type === 'GET_GOD_MODE') {
        sendResponse({ enabled: isGodModeActive });
        return true;
      }
      if (req.type === 'SET_GOD_MODE') {
        onGodModeToggled(req.enabled);
        sendResponse({ ok: true, enabled: isGodModeActive });
        return true;
      }
      if (req.type === 'GET_FISHING_STATE') {
        sendResponse({
          active: fishingActive,
          safetyReason: fishingSafetyReason,
          stats: fishingStats,
          settings: fishingSettings,
          diagnostics: lastDiagnostics
        });
        return true;
      }
      if (req.type === 'TOGGLE_FISHING') {
        toggleFishing(req.value);
        sendResponse({ active: fishingActive });
        return true;
      }
      if (req.type === 'UPDATE_FISHING_SETTINGS') {
        fishingSettings = { ...fishingSettings, ...req.settings };
        chrome.storage.local.set({ fishingHelperSettings: fishingSettings });
        sendBridgeCommand('UPDATE_SETTINGS', { settings: fishingSettings });
        updateHUDContent();
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'RESET_FISHING_STATS') {
        resetFishingStats();
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'GET_DAILY_TASKS') {
        sendResponse({ board: currentDailyBoard });
        return true;
      }
      if (req.type === 'CLAIM_DAILY_BONUS') {
        sendBridgeCommand('CLAIM_DAILY_BONUS', { pick: req.pick });
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'REFRESH_DAILY_TASKS') {
        sendBridgeCommand('REFRESH_DAILY_TASKS');
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'EXECUTE_QUICK_COOK') {
        sendBridgeCommand('EXECUTE_QUICK_COOK', req);
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'EXECUTE_QUICK_ORDER') {
        sendBridgeCommand('EXECUTE_QUICK_ORDER', req);
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'GET_STORE_ORDERS') {
        sendBridgeCommand('GET_STORE_ORDERS');
        sendResponse({ orders: storeOrdersState?.orders || [], summary: storeOrdersState?.summary || null });
        return true;
      }
      if (req.type === 'DELIVER_STORE_ORDER') {
        sendBridgeCommand('DELIVER_STORE_ORDER', { orderId: req.orderId, npc: req.npc || 'odette' });
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'DELIVER_ALL_READY_ORDERS') {
        sendBridgeCommand('DELIVER_ALL_READY_ORDERS');
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'REFRESH_STORE_ORDERS') {
        sendBridgeCommand('GET_STORE_ORDERS');
        sendResponse({ ok: true });
        return true;
      }
      if (req.type === 'GET_LOCATION_STATE') {
        sendBridgeCommand('GET_LOCATION_STATE');
        sendResponse({ location: locationState });
        return true;
      }
      if (req.type === 'SET_SAIL') {
        triggerSetSail(req.destination);
        sendResponse({ ok: true, location: locationState });
        return true;
      }
      if (req.type === 'TOGGLE_HUD_EXPAND') {
        toggleHudExpansion();
        sendResponse({ isToolOpen: isToolDeckOpen });
        return true;
      }
    });
  }
  function establishBridgeSession() {
    if (!featureGate || !featureGate.isUnlocked || !licenseSession) {
      if (activeBridgeNonce) {
        window.dispatchEvent(new CustomEvent('bloomshire:helper_command', {
          detail: { action: 'REVOKE_SESSION', nonce: activeBridgeNonce }
        }));
        activeBridgeNonce = null;
      }
      return;
    }
    if (!activeBridgeNonce) {
      activeBridgeNonce = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'sec-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }

    const leasePayload = {
      nonce: activeBridgeNonce,
      licenseKey: licenseSession.licenseKey,
      hwid: licenseSession.hwid,
      plan: licenseSession.plan,
      expiresAt: licenseSession.expiresAt,
      signature: licenseSession.signature,
      issuedAt: Date.now()
    };

    // 1. Private self-destructing DOM carrier (un-snoopable from window)
    try {
      const carrier = document.createElement('div');
      carrier.id = '__bs_fortress_carrier';
      carrier.style.display = 'none';
      carrier.setAttribute('data-lease', JSON.stringify(leasePayload));
      (document.head || document.documentElement).appendChild(carrier);
    } catch {}

    // 2. Fallback event for test harnesses or environments without DOM mutation
    window.dispatchEvent(new CustomEvent('bloomshire:auth_handshake', {
      detail: leasePayload
    }));
  }

  function sendBridgeCommand(action, data = {}) {
    if (!activeBridgeNonce) {
      establishBridgeSession();
    }
    window.dispatchEvent(new CustomEvent('bloomshire:helper_command', {
      detail: { action, nonce: activeBridgeNonce, ...data }
    }));
  }

  function triggerSetSail(destination) {
    if (!featureGate.isUnlocked) {
      showActionNotice('error', 'License required to Set Sail!');
      syncLicenseLockoutUI();
      return;
    }
    if (locationState.isSailing) return;
    sendBridgeCommand('SET_SAIL', { destination });
  }

  function toggleFishing(forcedValue) {
    const targetState = (typeof forcedValue === 'boolean') ? forcedValue : !fishingActive;
    if (targetState && !featureGate.canAutoFish) {
      showActionNotice('error', 'License required for Auto-Fishing!');
      syncLicenseLockoutUI();
      return;
    }
    fishingActive = targetState;
    sendBridgeCommand('TOGGLE_ACTIVE', { value: fishingActive });
    updateHUDContent();
    updatePillFpReadout();
  }

  function resetFishingStats() {
    fishingStats = { totalCasts: 0, successfulCatches: 0, doubleCatches: 0, energySpent: 0 };
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ fishingSessionStats: fishingStats });
    }
    sendBridgeCommand('RESET_STATS');
    updateHUDContent();
  }

  function saveHudPreferences() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ bloomshireHudPreferences: hudPreferences });
    }
  }

  function saveFishingSettings() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ fishingHelperSettings: fishingSettings });
    }
    sendBridgeCommand('UPDATE_SETTINGS', { settings: fishingSettings });
  }

  function syncPillCombatDomState() {
    if (!hudContainer) return;
    const fa = hudContainer.querySelector('#bs-pill-freeze-all-btn');
    if (fa) {
      fa.classList.toggle('is-active', Boolean(isFreezeAllActive));
      fa.textContent = isFreezeAllActive ? 'Freeze: ON' : 'Freeze';
    }
    const aa = hudContainer.querySelector('#bs-pill-auto-attack-btn');
    if (aa) {
      aa.classList.toggle('is-active', Boolean(isAutoAttackBossActive));
      aa.textContent = isAutoAttackBossActive ? 'Atk: ON' : 'Atk';
    }
  }

  function syncGodModeDomState() {
    const toggleSet = hudContainer?.querySelector('#bs-set-godmode');
    if (toggleSet) toggleSet.checked = isGodModeActive;
    const pillGodBtn = hudContainer?.querySelector('#bs-pill-godmode-btn');
    if (pillGodBtn) {
      pillGodBtn.classList.toggle('is-active', isGodModeActive);
      pillGodBtn.textContent = isGodModeActive ? 'God: ON' : 'God';
      pillGodBtn.title = isGodModeActive
        ? 'God Mode Active (Zero damage from monsters) - Click to Deactivate'
        : 'Toggle God Mode (Zero damage from monsters)';
    }
    syncPillCombatDomState();
  }

  function onGodModeToggled(enabled) {
    if (enabled && !featureGate.canGodMode) {
      showActionNotice('error', 'License required for God Mode!');
      syncLicenseLockoutUI();
      syncGodModeDomState();
      return;
    }
    isGodModeActive = Boolean(enabled);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ godModeEnabled: isGodModeActive });
    }
    sendBridgeCommand('TOGGLE_GOD_MODE', { enabled: isGodModeActive, config: softGodConfig });
    syncGodModeDomState();
    if (hudPreferences.showCelebrationToasts !== false) {
      showActionNotice('success', isGodModeActive ? 'God Mode Active: Immune to damage!' : 'God Mode Deactivated');
    }
  }

  // ==========================================
  // BRIDGE EVENT DISPATCH LISTENER
  // ==========================================

  let gameReadySeen = false;
  const pendingGameReadyCallbacks = [];
  let gameReadyFallbackTimer = null;

  function whenGameReady(cb) {
    if (typeof cb !== 'function') return;
    if (gameReadySeen) {
      cb();
      return;
    }
    pendingGameReadyCallbacks.push(cb);
    if (!gameReadyFallbackTimer) {
      gameReadyFallbackTimer = setTimeout(() => {
        gameReadyFallbackTimer = null;
        onGameReadySignal();
      }, 2500);
    }
  }

  function onGameReadySignal() {
    if (gameReadySeen) return;
    gameReadySeen = true;
    if (gameReadyFallbackTimer) {
      clearTimeout(gameReadyFallbackTimer);
      gameReadyFallbackTimer = null;
    }
    while (pendingGameReadyCallbacks.length) {
      const fn = pendingGameReadyCallbacks.shift();
      try { fn(); } catch (_) {}
    }
    if (overlayEnabled && featureGate?.isUnlocked && !hudContainer) createUnifiedHUD();
  }

  window.addEventListener('bloomshire:helper_event', (e) => {
    const d = e.detail;
    if (!d) return;

    if (!gameReadySeen && (d.type === 'GAME_READY' || d.energyTelemetry || d.type === 'STATE_SYNC')) {
      onGameReadySignal();
    }
    if (d.energyTelemetry) {
      lastPillTelemetry = d.energyTelemetry;
      updatePillFpReadout();
    }
    if ('safetyReason' in d) {
      lastSafetyReason = d.safetyReason;
      updatePillFpReadout();
    }
    if (typeof d.active === 'boolean') {
      fishingActive = d.active;
      updatePillFpReadout();
    }
    if (typeof d.godMode === 'boolean') {
      isGodModeActive = d.godMode;
      syncGodModeDomState();
    }
    if (d.stats) {
      fishingStats = { ...fishingStats, ...d.stats };
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ fishingSessionStats: fishingStats });
      }
    }
    if (Array.isArray(d.diagnostics)) {
      lastDiagnostics = d.diagnostics;
    }
    if (d.location && typeof d.location === 'object') {
      locationState = { ...locationState, ...d.location };
    }
    if (d.board !== undefined && d.board !== null) {
      currentDailyBoard = d.board;
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ dailyBoardState: currentDailyBoard });
      }
    }

    if (Array.isArray(d.bosses)) {
      bossesState = d.bosses;
      if (activeTab === 'bosses') renderBossesTab();
    }

    if (d.type === 'STRIKE_EXECUTED') {
      flashStrikeHUD('STRIKE!');
    } else if (d.type === 'DEEP_STRIKE_EXECUTED') {
      flashStrikeHUD('DEEP STRIKE!');
    } else if (d.type === 'DAILY_TASKS_UPDATED') {
      if (activeTab === 'both' || activeTab === 'tasks') {
        renderTasksTab();
      }
    } else if (d.type === 'DAILY_BONUS_CLAIM_RESULT') {
      lastBonusClaimResult = d.result;
      showActionNotice(
        d.result?.ok ? 'success' : 'error',
        d.result?.ok
          ? `Bonus Claimed: ${d.result.gold ? `${d.result.gold.toLocaleString()} Gold` : `${d.result.seeds ?? 10} Premium Seeds`}!`
          : (d.result?.reason || 'Failed to claim bonus')
      );
    } else if (d.type === 'TASK_ACTION_RESULT') {
      lastTaskActionResult = d;
      const ok = Boolean(d.ok ?? d.success);
      showActionNotice(
        ok ? 'success' : 'error',
        d.message || (ok ? 'Task completed successfully!' : 'Task action failed')
      );
      if (ok) {
        sendBridgeCommand('GET_STORE_ORDERS');
        if (activeTab === 'both') renderBothTab();
      }
    } else if (d.type === 'SAIL_STARTED') {
      locationState.isSailing = true;
      locationState.sailingTarget = d.sailingTarget || null;
      showActionNotice('success', `Setting sail for ${d.targetLabel || 'destination'}...`);
    } else if (d.type === 'SAIL_RESULT') {
      locationState.isSailing = false;
      locationState.sailingTarget = null;
      const ok = Boolean(d.success);
      showActionNotice(
        ok ? 'success' : 'error',
        d.message || (ok ? `Arrived at ${d.targetLabel || 'destination'}!` : 'Set Sail failed')
      );
    } else if (d.type === 'FISHING_QUOTA_REACHED') {
      fishingActive = false;
      flashStrikeHUD('QUOTA DONE!');
      showCelebrationToast(`Daily Fishing Quota Reached (${d.targetCatch}/${d.targetCatch})! Auto-Fish paused.`);
    } else if (d.type === 'STORE_ORDERS_UPDATED') {
      storeOrdersState = { orders: d.orders || [], summary: d.summary || null };
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ storeOrdersState });
      }
      updateHUDContent();
      if (activeTab === 'orders' || activeTab === 'both') {
        renderOrdersTab();
      }
      try {
        chrome.runtime?.sendMessage?.({
          type: 'STORE_ORDERS_BROADCAST',
          state: storeOrdersState
        }).catch(() => {});
      } catch (_) {}
    } else if (d.type === 'ORDER_NAVIGATING') {
      showActionNotice('success', d.message || 'Navigating to Odette\'s General Store...');
    } else if (d.type === 'ORDER_DELIVERY_RESULT') {
      const ok = Boolean(d.ok ?? d.success);
      showActionNotice(
        ok ? 'success' : 'error',
        d.message || (ok ? 'Order delivered to Odette!' : 'Order delivery failed')
      );
      if (ok) {
        flashStrikeHUD('ORDER DELIVERED!');
        sendBridgeCommand('REFRESH_DAILY_TASKS');
      }
      if (activeTab === 'orders' || activeTab === 'both') renderOrdersTab();
    } else if (d.type === 'BATCH_ORDER_DELIVERY_RESULT') {
      const ok = Boolean(d.ok ?? d.success);
      showActionNotice(
        ok ? 'success' : 'error',
        d.message || (ok ? `Delivered ${d.count || 0} orders to Odette!` : 'Batch delivery failed')
      );
      if (ok && d.count > 0) {
        showCelebrationToast(`Delivered ${d.count} orders to Odette!`);
        flashStrikeHUD(`${d.count} ORDERS!`);
        sendBridgeCommand('REFRESH_DAILY_TASKS');
      }
      if (activeTab === 'orders' || activeTab === 'both') renderOrdersTab();
    } else if (d.type === 'BOSS_TIMERS_UPDATED') {
      if (Array.isArray(d.bosses)) {
        bossesState = d.bosses;
      }
      if (activeTab === 'bosses') renderBossesTab();
    } else if (d.type === 'GOD_MODE_UPDATED') {
      isGodModeActive = Boolean(d.enabled);
      syncGodModeDomState();
    } else if (d.type === 'BOSS_NAVIGATING') {
      showActionNotice('success', d.message || 'Routing to boss arena...');
    } else if (d.type === 'BOSS_NAVIGATION_RESULT') {
      const ok = Boolean(d.success);
      showActionNotice(
        ok ? 'success' : 'error',
        d.message || (ok ? 'Arrived at boss arena!' : 'Boss navigation failed')
      );
      if (ok) {
        flashStrikeHUD('AT BOSS!');
        showCelebrationToast(d.message);
      }
      if (activeTab === 'bosses') renderBossesTab();
    } else if (d.type === 'QUEST_NAVIGATING') {
      showActionNotice('success', d.message || 'Routing to your quest...');
    } else if (d.type === 'QUEST_NAVIGATION_RESULT') {
      const okQ = Boolean(d.success);
      showActionNotice(
        okQ ? 'success' : 'error',
        d.message || (okQ ? 'At your quest!' : 'Quest navigation failed')
      );
      if (okQ) showCelebrationToast(d.message);
      renderQuestButtonState();
    } else if (d.type === 'BOSS_POSITION_UPDATED') {
      if (d.positions) {
        bossCustomPositions = { ...d.positions };
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ bossCustomPositions });
        }
      }
      showActionNotice('success', d.message || 'Boss position updated');
      if (activeTab === 'bosses') renderBossesTab();
    } else if (d.type === 'BOSS_POSITION_RESULT') {
      showActionNotice(d.success ? 'success' : 'error', d.message);
      if (activeTab === 'bosses') renderBossesTab();
    } else if (d.type === 'RECALL_STARTED') {
      showActionNotice('info', d.message || 'Recalling to town...');
    } else if (d.type === 'RECALL_RESULT') {
    } else if (d.type === 'TOWN_TP_RESULT') {
      const townTpBtnEl = hudContainer?.querySelector('#bs-btn-town-tp');
      if (townTpBtnEl) {
        townTpBtnEl.disabled = false;
        townTpBtnEl.textContent = 'Town Teleporter';
      }
      const pillTpBtnEl = hudContainer?.querySelector('#bs-pill-tp-btn');      if (pillTpBtnEl) {
        pillTpBtnEl.disabled = false;
        pillTpBtnEl.textContent = 'Teleport ▾';
      }
      showActionNotice(d.success ? 'success' : 'error', d.message);
      const ok = Boolean(d.success);
      if (ok) {
        flashStrikeHUD('AT TOWN!');
        showCelebrationToast(d.message);
      }
      const pillRecallBtn = hudContainer?.querySelector('#bs-pill-recall-btn');
      if (pillRecallBtn) {
        pillRecallBtn.disabled = false;
        pillRecallBtn.classList.remove('is-confirming');
        pillRecallBtn.textContent = 'Recall';
      }
    } else if (d.type === 'PLAYER_POSITION_RESULT') {
      const inputX = hudContainer?.querySelector('#bs-tp-coord-x');
      const inputY = hudContainer?.querySelector('#bs-tp-coord-y');
      const status = hudContainer?.querySelector('#bs-tp-status');
      if (inputX && typeof d.x === 'number') inputX.value = d.x;
      if (inputY && typeof d.y === 'number') inputY.value = d.y;
      if (status) status.textContent = `Live position loaded: (${d.x}, ${d.y}) on ${d.mapId || 'world'}`;
      showActionNotice('info', `Position captured: (${d.x}, ${d.y})`);
      const btnCurrent = hudContainer?.querySelector('#bs-btn-tp-current');
      if (btnCurrent) {
        btnCurrent.disabled = false;
        btnCurrent.textContent = 'Current Pos';
      }
    } else if (d.type === 'CUSTOM_TP_RESULT') {
      const ok = Boolean(d.success);
      const status = hudContainer?.querySelector('#bs-tp-status');
      if (status) status.textContent = d.message || (ok ? 'Teleported!' : 'Teleport failed');
      showActionNotice(ok ? 'success' : 'error', d.message);
      if (ok) {
        flashStrikeHUD('TELEPORTED!');
        showCelebrationToast(d.message);
      }
      const btnExec = hudContainer?.querySelector('#bs-btn-tp-exec');
      if (btnExec) {
        btnExec.disabled = false;
        btnExec.textContent = 'Teleport to Coordinates';
      }
    } else if (d.type === 'CUSTOM_WAYPOINT_RESULT') {
      const ok = Boolean(d.success);
      const status = hudContainer?.querySelector('#bs-tp-status');
      if (status) status.textContent = d.message || (ok ? 'Waypoint updated' : 'Waypoint failed');
      showActionNotice(ok ? 'info' : 'error', d.message);
      const btnWp = hudContainer?.querySelector('#bs-btn-tp-waypoint');
      if (btnWp) {
        btnWp.disabled = false;
        btnWp.textContent = d.cleared ? 'Set Waypoint' : 'Waypoint Active';
      }
    } else if (d.type === 'SHROOMIES_RADAR_RESULT') {
      if (d.radar) {
        lastShroomiesRadar = d.radar;
        renderShroomiesRadar(lastShroomiesRadar);
      }
    } else if (d.type === 'SHROOMIES_UPDATED') {
      if (typeof d.pickedTotal === 'number') shroomiesPickedTotal = d.pickedTotal;
      if (typeof d.caughtTotal === 'number') shroomiesCaughtTotal = d.caughtTotal;
      if (typeof d.auto === 'boolean') { shroomiesAutoEnabled = d.auto; paintFeatureCards(); }
      if (typeof d.autoMove === 'boolean') { shroomiesAutoMove = d.autoMove; syncRadarPillStates(document); }
      if (Array.isArray(d.targets) && mergeShroomiesTargetOptions(d.targets)) renderShroomiesTargetList(hudContainer);
      if (d.radar) { lastShroomiesRadar = d.radar; renderShroomiesRadar(lastShroomiesRadar); }
      if (d.message || d.lastReason) shroomiesStatusText = d.message || d.lastReason;
      const totalEl = hudContainer?.querySelector('#bs-shroomies-total');
      if (totalEl) totalEl.textContent = String(shroomiesPickedTotal);
      const caughtEl = hudContainer?.querySelector('#bs-shroomies-caught');
      if (caughtEl) caughtEl.textContent = String(shroomiesCaughtTotal);
      const statusEl = hudContainer?.querySelector('#bs-shroomies-status');
      if (statusEl && (d.message || d.lastReason)) statusEl.textContent = d.message || d.lastReason;
    } else if (d.type === 'SHROOMIES_RESULT') {
      if (d.energyStop) { forceShroomiesMasterOff(d.message || 'Energy budget used — Foraging turned off'); }
      if (d.message) shroomiesStatusText = d.message;
      const statusEl = hudContainer?.querySelector('#bs-shroomies-status');
      if (statusEl && d.message) statusEl.textContent = d.message;
    } else if (d.type === 'MINE_STATE') {
      applyMineSurveyState(d.state || null);
    } else if (d.type === 'MINE_UPDATED') {
      if (typeof d.auto === 'boolean') {
        mineAutoEnabled = d.auto;
        mineMasterEnabled = d.auto;
        paintFeatureCards();
      }
      if (typeof d.brokenTotal === 'number') mineRocksBroken = d.brokenTotal;
      if (typeof d.stoneTotal === 'number') mineStoneTotal = d.stoneTotal;
      const rocksEl = hudContainer?.querySelector('#bs-mine-rocks');
      if (rocksEl) rocksEl.textContent = String(mineRocksBroken);
      const stoneEl = hudContainer?.querySelector('#bs-mine-stone');
      if (stoneEl) stoneEl.textContent = String(mineStoneTotal);
      if (d.message) {
        mineStatusText = d.message;
        const mineSt = hudContainer?.querySelector('#bs-mine-status');
        if (mineSt) mineSt.textContent = d.message;
      }
      if (Array.isArray(d.targets) && mergeMineTargetOptions(d.targets)) renderMineTargetList(hudContainer);
    } else if (d.type === 'MINE_RESULT') {
      if (typeof d.brokenTotal === 'number') mineRocksBroken = d.brokenTotal;
      if (typeof d.stoneTotal === 'number') mineStoneTotal = d.stoneTotal;
      const mineRocks = hudContainer?.querySelector('#bs-mine-rocks');
      if (mineRocks) mineRocks.textContent = String(mineRocksBroken);
      const mineStone = hudContainer?.querySelector('#bs-mine-stone');
      if (mineStone) mineStone.textContent = String(mineStoneTotal);
      mineStatusText = d.message || (d.success ? 'Pass complete' : 'Pass failed');
      const mineStatus = hudContainer?.querySelector('#bs-mine-status');
      if (mineStatus) mineStatus.textContent = mineStatusText;
      if (d.state) applyMineSurveyState(d.state);
      if (d.energyStop) {
        mineAutoEnabled = false;
        mineMasterEnabled = false;
        paintFeatureCards();
      }
    } else if (d.type === 'FARM_STATE') {
      applyFarmSurveyState(d.state || null);
    } else if (d.type === 'FARM_UPDATED') {
      if (typeof d.auto === 'boolean') farmAutoEnabled = d.auto;
      if (d.message) {
        farmStatusText = d.message;
        const st = hudContainer?.querySelector('#bs-farm-status');
        if (st) st.textContent = farmStatusText;
      }
    } else if (d.type === 'FARM_RESULT') {
      if (typeof d.planted === 'number') farmStats.planted += d.planted;
      if (typeof d.watered === 'number') farmStats.watered += d.watered;
      if (typeof d.harvested === 'number') farmStats.harvested += d.harvested;
      farmStatusText = d.message || (d.success ? 'Pass complete' : 'Pass failed');
      const setStat = (id, v) => { const el = hudContainer?.querySelector(id); if (el) el.textContent = String(v); };
      setStat('#bs-farm-planted', farmStats.planted);
      setStat('#bs-farm-watered', farmStats.watered);
      setStat('#bs-farm-harvested', farmStats.harvested);
      const farmStatusEl = hudContainer?.querySelector('#bs-farm-status');
      if (farmStatusEl) farmStatusEl.textContent = farmStatusText;
      const farmActionLabels = { tend: 'Till, Plant & Water', harvest: 'Harvest' };
      Object.entries(farmActionLabels).forEach(([key, label]) => {
        const b = hudContainer?.querySelector(`#bs-btn-farm-${key}`);
        if (!b) return;
        b.disabled = !farmMasterEnabled;
        b.textContent = label;
        b.setAttribute('aria-busy', 'false');
      });
      if (d.energyStop) {
        farmAutoEnabled = false;
        sendBridgeCommand('FARM_AUTO', { value: false });
      }
      if (d.state) applyFarmSurveyState(d.state);
    } else if (d.type === 'CHECKPOINT_UPDATED') {
      if (d.checkpoint) {
        userCheckpointState = { ...d.checkpoint };
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ userCheckpoint: userCheckpointState });
        }
      }
      showActionNotice('success', d.message || 'Checkpoint updated');
      const btnSetCheckpoint = hudContainer?.querySelector('#bs-btn-set-checkpoint');
      if (btnSetCheckpoint) {
        btnSetCheckpoint.disabled = false;
        btnSetCheckpoint.textContent = 'Set Spot';
      }
    } else if (d.type === 'CHECKPOINT_RESULT') {
      const ok = Boolean(d.success);
      if (!ok) showActionNotice('error', d.message || 'Could not save checkpoint');
      const btnSetCheckpoint = hudContainer?.querySelector('#bs-btn-set-checkpoint');
      if (btnSetCheckpoint) {
        btnSetCheckpoint.disabled = false;
        btnSetCheckpoint.textContent = 'Set Spot';
      }
    } else if (d.type === 'CHECKPOINT_NAVIGATING') {
      showActionNotice('info', d.message || 'Moving to checkpoint...');
    } else if (d.type === 'CHECKPOINT_NAVIGATION_RESULT') {
      const ok = Boolean(d.success);
      showActionNotice(ok ? 'success' : 'error', d.message);
      if (ok) {
        flashStrikeHUD('AT CHECKPOINT!');
        showCelebrationToast(d.message);
      }
      const btnMoveCheckpoint = hudContainer?.querySelector('#bs-btn-move-checkpoint');
      if (btnMoveCheckpoint) {
        btnMoveCheckpoint.disabled = false;
        btnMoveCheckpoint.textContent = 'Checkpoint';
      }
    }

    fishingSafetyReason = d.safetyReason ?? null;
    updateHUDContent();
  });

  function getScaledHudDimensions() {
    const sc = Number(hudPreferences.scale) || 1.0;
    const baseW = hudContainer?.offsetWidth || 240;
    const baseH = hudContainer?.offsetHeight || 34;
    return {
      width: baseW * sc,
      height: baseH * sc,
      scale: sc
    };
  }

  function isInteractingWithFormControl(container) {
    if (!container) return false;
    const activeEl = document.activeElement;
    if (!activeEl || !container.contains(activeEl)) return false;
    return activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA';
  }

  // ==========================================
  // LICENSING LOCKOUT & ACTIVATION CONTROLLERS
  // ==========================================

  function syncLicenseLockoutUI() {
    if (!hudContainer) {
      if (featureGate?.isUnlocked && overlayEnabled) {
        whenGameReady(createUnifiedHUD);
      }
      return;
    }

    const isUnlocked = featureGate?.isUnlocked === true;
    if (!isUnlocked) {
      hudContainer.style.display = 'none';
      if (fishingActive) {
        toggleFishing(false);
      }
      if (isGodModeActive) {
        onGodModeToggled(false);
      }
    } else {
      if (overlayEnabled) {
        hudContainer.style.display = '';
      }
    }

    const badge = hudContainer.querySelector('#bs-license-badge-status');
    const planText = hudContainer.querySelector('#bs-license-plan-text');
    const cdVal = hudContainer.querySelector('#bs-license-countdown-val');
    if (badge && featureGate) {
      badge.textContent = featureGate.status;
      badge.className = `bs-license-badge ${isUnlocked ? 'is-active' : (featureGate.status === 'EXPIRED' ? 'is-expired' : 'is-warning')}`;
    }
    if (planText) {
      const planCap = (licenseSession?.plan || 'None').toUpperCase();
      planText.textContent = `${planCap} Pass`;
    }
    if (cdVal && featureGate) {
      cdVal.textContent = featureGate.countdownText;
      cdVal.classList.toggle('is-warning', Boolean(featureGate.isExpiringSoon));
    }
  }

  async function activateLicenseKey(rawKey) {
    if (!hudContainer) return;
    const modal = hudContainer.querySelector('#bs-license-lockout-modal');
    const errorMsg = modal?.querySelector('#bs-license-error-msg');
    const btnActivate = modal?.querySelector('#bs-btn-activate-license');
    const inputKey = modal?.querySelector('#bs-license-key-input');

    const clearError = () => {
      if (errorMsg) {
        errorMsg.style.display = 'none';
        errorMsg.textContent = '';
      }
    };

    const showError = (msg) => {
      if (errorMsg) {
        errorMsg.textContent = msg;
        errorMsg.style.display = 'block';
      }
    };

    clearError();

    const normalized = normalizeLicenseKey(rawKey);
    if (!isValidKeyFormat(normalized)) {
      showError('Invalid key format. Expected: BLM-XXXX-XXXX-XXXX');
      return;
    }

    if (btnActivate) {
      btnActivate.disabled = true;
      btnActivate.textContent = 'Verifying...';
    }

    try {
      const { resp, baseUsed } = await fetchApiWithFailover('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: normalized,
          hwid: deviceHwid
        })
      });

      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || !data.success) {
        showError(`${data.error || 'Activation failed. Please check key or network.'} — server: ${baseUsed.replace(/^https?:\/\//, '')}`);
        if (btnActivate) {
          btnActivate.disabled = false;
          btnActivate.textContent = 'Activate';
        }
        return;
      }

      // Success
      licenseSession = {
        licenseKey: data.licenseKey || normalized,
        plan: data.plan || 'standard',
        status: 'ACTIVE',
        activatedAt: data.activatedAt || Date.now(),
        expiresAt: data.expiresAt ?? null,
        lastServerTime: data.serverTime || Date.now(),
        hwid: deviceHwid
      };

      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ bs_license_session: licenseSession });
      }
      persistLicenseKeyBackup(licenseSession.licenseKey);

      featureGate = resolveFeatureGate(licenseSession);
      syncLicenseLockoutUI();
      showActionNotice('success', `License activated! Plan: ${licenseSession.plan}`);
      if (inputKey) inputKey.value = '';

      if (activeTab === 'settings') {
        renderSettingsTab();
      }
    } catch (err) {
      showError(`Network error connecting to activation server — server: ${sanitizeEndpoint(licenseApiEndpoint).replace(/^https?:\/\//, '')}`);
    } finally {
      if (btnActivate) {
        btnActivate.disabled = false;
        btnActivate.textContent = 'Activate';
      }
    }
  }

  async function deactivateLicenseKey() {
    if (!licenseSession) return;
    try {
      fetchApiWithFailover('/api/license/deactivate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: licenseSession.licenseKey,
          hwid: deviceHwid
        })
      }).catch(() => {});
    } catch (_) {}

    licenseSession = null;
    featureGate = resolveFeatureGate(null);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove('bs_license_session');
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
      chrome.storage.sync.remove(['bs_license_key_backup', 'bs_license_endpoint_backup']);
    }

    if (fishingActive) toggleFishing(false);
    if (isGodModeActive) onGodModeToggled(false);

    syncLicenseLockoutUI();
    showActionNotice('info', 'License deactivated. Machine unbound.');
    if (activeTab === 'settings') {
      renderSettingsTab();
    }
  }

  // ==========================================
  // ===== LICENSE SURVIVAL ACROSS BROWSER DATA WIPES =====
  // Brave/Chrome 'clear browsing data on exit' can wipe chrome.storage.local
  // (extension storage included in some builds), forcing a re-login. The key
  // and endpoint are mirrored to chrome.storage.sync, which clear-on-exit
  // does not touch, and the session is silently re-activated from it.

  function persistLicenseKeyBackup(key) {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) return;
    chrome.storage.sync.set({
      bs_license_key_backup: key,
      bs_license_endpoint_backup: licenseApiEndpoint
    });
  }

  function autoReactivateFromSync() {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) return;
    chrome.storage.sync.get(['bs_license_key_backup', 'bs_device_hwid', 'bs_license_endpoint_backup'], async (res) => {
      const savedKey = res && res.bs_license_key_backup;
      if (!savedKey) return;
      try {
        if (res.bs_device_hwid && !deviceHwid) {
          deviceHwid = res.bs_device_hwid;
          if (chrome.storage?.local) chrome.storage.local.set({ bs_device_hwid: deviceHwid });
        }
        if (!deviceHwid) {
          deviceHwid = generateHwid();
          if (chrome.storage?.local) chrome.storage.local.set({ bs_device_hwid: deviceHwid });
        }
        if (res.bs_license_endpoint_backup) {
          licenseApiEndpoint = sanitizeEndpoint(res.bs_license_endpoint_backup);
        }
        const { resp } = await fetchApiWithFailover('/api/license/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ licenseKey: savedKey, hwid: deviceHwid })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.success) return;
        licenseSession = {
          licenseKey: data.licenseKey || savedKey,
          plan: data.plan || 'standard',
          status: 'ACTIVE',
          activatedAt: data.activatedAt || Date.now(),
          expiresAt: data.expiresAt ?? null,
          lastServerTime: data.serverTime || Date.now(),
          hwid: deviceHwid
        };
        if (chrome.storage?.local) await chrome.storage.local.set({ bs_license_session: licenseSession });
        featureGate = resolveFeatureGate(licenseSession);
        establishBridgeSession();
        showActionNotice('info', 'License restored automatically.');
        if (activeTab === 'settings') renderSettingsTab();
      } catch (_) {}
    });
  }

  // DOM CREATION & UNIFIED HUD SHELL
  // ==========================================

  function createUnifiedHUD() {
    if (!featureGate?.isUnlocked) return;
    if (document.getElementById('bloomshire-unified-hud')) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => createUnifiedHUD(), { once: true });
      return;
    }

    hudContainer = document.createElement('div');
    hudContainer.id = 'bloomshire-unified-hud';
    hudContainer.className = `bs-unified-hud is-compact`;

    const sc = Number(hudPreferences.scale) || 1.0;
    const defaultW = 240 * sc;
    const defaultH = 34 * sc;
    const initPos = hudPreferences.savedPosition || {
      x: 18,
      y: Math.max(10, Math.round((window.innerHeight - defaultH) / 2))
    };
    const clampedPos = clampViewportPosition(
      initPos,
      { width: defaultW, height: defaultH },
      { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
    );
    hudContainer.style.left = `${clampedPos.x}px`;
    hudContainer.style.top = `${clampedPos.y}px`;

    hudContainer.innerHTML = `
      <!-- Draggable Header Bar (Minimal Floating Pill UI: strictly brand and expand/collapse control without embedded telemetry pills: bs-task-pill, bs-pill-orders, bs-pill-orders-count) -->
      <div class='bs-hud-header' id='bs-hud-drag-header'>
        <div class='bs-hud-brand'>
          <span class='bs-hud-grip' title='Drag to move'>⋮⋮</span>
          <span class='bs-hud-title' id='bs-hud-title'></span>
        </div>

        <!-- Controls: FP readout, God Mode, Recall & Expand/Collapse -->
        <div class='bs-hud-controls'>
          <div class='bs-pill-fp' id='bs-pill-fp' data-state='idle' role='status' aria-live='polite' title='Farming Points earned today & helper run state'>
            <span class='bs-pill-fp-dot' aria-hidden='true'></span>
            <span class='bs-pill-fp-val' id='bs-pill-fp-val'>FP —</span>
          </div>
          <button type='button' class='bs-pill-godmode-btn' id='bs-pill-godmode-btn' title='Toggle God Mode (Zero damage from monsters)'>God</button>
          <button type='button' class='bs-pill-godmode-btn' id='bs-pill-freeze-all-btn' title='Toggle Freeze All Monsters (Client/Solo Maps)'>Freeze</button>
          <button type='button' class='bs-pill-godmode-btn' id='bs-pill-auto-attack-btn' title='Toggle Auto-Attack Boss (Equipped Weapon)'>Atk</button>
          <div class='bs-town-tp-group bs-pill-tp-group'>
            <div class='bs-town-tp-menu bs-pill-tp-menu' id='bs-pill-tp-menu' style='display:none;' role='menu' aria-label='Pill teleporter destinations'>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bloomshire'>Dock</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='general_store'>General Store</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='seed_shop'>Seed Shop</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bakery'>Bakery</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='carpenter'>Carpenter</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='gloom'>The Gloom Cave</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='vault'>The Sunken Vault Cave</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='southvale'>The Southvale</button>
              <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bay'>Bloomshire Bay</button>
            </div>
          </div>
          <button type='button' class='bs-hud-btn-icon' id='bs-hud-btn-expand' title='Toggle Tools (~ / F10)' aria-expanded='false'>⤢</button>
        </div>
      </div>

      <!-- Anti-Bot Verification Alert Banner -->
      <div class='bs-hud-safety-banner' id='bs-hud-safety-banner' style='display:none;'>
        Anti-Bot Verification Active - Helpers Paused
      </div>

      <!-- Action notice banner -->
      <div class='bs-hud-notice-banner' id='bs-hud-notice-banner' style='display:none;'></div>

      <!-- Self-hosted 1-click update banner -->
      <div class='bs-hud-update-banner' id='bs-hud-update-banner' style='display:none;'>
        <div class='bs-update-info'>
          <b>Update <span id='bs-update-ver-label'></span></b>
          <span id='bs-update-note-label'></span>
        </div>
        <div class='bs-update-actions'>
          <button type='button' class='bs-update-download-btn' id='bs-btn-banner-update'>Download</button>
          <button type='button' class='bs-update-dismiss-btn' id='bs-btn-banner-dismiss' title='Dismiss'>✕</button>
        </div>
      </div>

      <!-- Pill Tool Deck: every feature lives here, not in the main panel -->
      <div class='bs-hud-tool-deck' id='bs-hud-tool-deck' style='display:none;' role='dialog' aria-label='Bloomshire tools'>
                <!-- Quick Travel / Dual Set Sail Bar -->
        <div class='bs-sail-banner' id='bs-sail-banner'>
          <div class='bs-sail-info'>
            <span class='bs-sail-loc-label'>At:</span>
            <b id='bs-sail-current-loc'>Detecting...</b>
          </div>
          <div class='bs-sail-btn-group'>
            <div class='bs-town-tp-group'>
              <button type='button' class='bs-sail-action-btn to-towntp' id='bs-btn-town-tp' title='Teleport to a town' aria-haspopup='menu' aria-expanded='false'>
                Town Teleporter
              </button>
              <div class='bs-town-tp-menu' id='bs-town-tp-menu' style='display:none;' role='menu' aria-label='Town teleporter destinations'>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bloomshire'>Dock</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='general_store'>General Store</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='seed_shop'>Seed Shop</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bakery'>Bakery</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='carpenter'>Carpenter</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='gloom'>The Gloom Cave</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='vault'>The Sunken Vault Cave</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='southvale'>The Southvale</button>
                <button type='button' class='bs-town-tp-item' role='menuitem' data-town='bay'>Bloomshire Bay</button>
              </div>
            </div>
            <button type='button' class='bs-sail-action-btn to-quest' id='bs-btn-move-quest' title='Teleport to where your tracked main quest happens'>
              Move to Quest
            </button>
            <div class='bs-checkpoint-group'>
              <button type='button' class='bs-sail-action-btn to-checkpoint' id='bs-btn-move-checkpoint' title='Move to your saved checkpoint'>
                Checkpoint
              </button>
              <button type='button' class='bs-checkpoint-set-btn' id='bs-btn-set-checkpoint' title='Save current spot as checkpoint'>
                Set Spot
              </button>
            </div>
          </div>
        </div>

        <!-- Tab Bar -->
        <div class='bs-hud-nav-tabs' id='bs-hud-tabs'>
          <button type='button' class='bs-hud-tab ${activeTab === 'angling' ? 'active' : ''}' data-tab='angling'>Features</button>
          <button type='button' class='bs-hud-tab ${activeTab === 'both' ? 'active' : ''}' data-tab='both'>Tasks&Orders</button>
          <button type='button' class='bs-hud-tab ${activeTab === 'bosses' ? 'active' : ''}' data-tab='bosses'>Bosses</button>
          <button type='button' class='bs-hud-tab ${activeTab === 'custom_tp' ? 'active' : ''}' data-tab='custom_tp'>Custom TP</button>
          <button type='button' class='bs-hud-tab ${activeTab === 'settings' ? 'active' : ''}' data-tab='settings'>Settings</button>
        </div>

        <!-- Tab Panels Container -->
        <div class='bs-hud-tab-content-wrap'>
          <!-- 1. Angling Studio -->
          <div class='bs-hud-panel ${activeTab === 'angling' ? 'active' : ''}' id='bs-panel-angling'></div>

          <!-- 2. Environment (Weather Radar, Energy Telemetry & Farm Plot Growth) -->
            <!-- 3. Consolidated Both: Daily Tasks & Odette's Orders -->
          <div class='bs-hud-panel ${activeTab === 'both' ? 'active' : ''}' id='bs-panel-both'>
            <div class='bs-both-subpanel bs-both-tasks' id='bs-both-tasks-container'>
              <div id='bs-panel-tasks'></div>
            </div>
            <div class='bs-both-divider'></div>
            <div class='bs-both-subpanel bs-both-orders' id='bs-both-orders-container'>
              <div id='bs-panel-orders'></div>
            </div>
          </div>

          <!-- 4. Bosses Arena & Timers -->
          <div class='bs-hud-panel ${activeTab === 'bosses' ? 'active' : ''}' id='bs-panel-bosses'></div>

          <!-- 5. Custom Coordinate Teleport -->
          <div class='bs-hud-panel ${activeTab === 'custom_tp' ? 'active' : ''}' id='bs-panel-custom-tp'>
            <div class='bs-custom-tp-container'>
              <div class='bs-tp-header'>
                <span class='bs-tp-title'>Custom Coordinate Teleport</span>
                <button type='button' class='bs-tp-btn-current' id='bs-btn-tp-current' title='Fill inputs with current hero coordinates'>Current Pos</button>
              </div>
              <div class='bs-tp-inputs-row'>
                <div class='bs-tp-input-group'>
                  <label for='bs-tp-coord-x'>X Coordinate</label>
                  <input type='number' id='bs-tp-coord-x' placeholder='e.g. 1250' step='1'>
                </div>
                <div class='bs-tp-input-group'>
                  <label for='bs-tp-coord-y'>Y Coordinate</label>
                  <input type='number' id='bs-tp-coord-y' placeholder='e.g. 840' step='1'>
                </div>
              </div>
              <div class='bs-tp-actions-row'>
                <button type='button' class='bs-tp-btn-exec' id='bs-btn-tp-exec'>Teleport</button>
                <button type='button' class='bs-tp-btn-waypoint' id='bs-btn-tp-waypoint' title='Set an in-game waypoint arrow pointing to these coordinates'>Set Waypoint</button>
              </div>
              <div class='bs-tp-status' id='bs-tp-status'>Enter map coordinates or click Current Pos</div>
            </div>
          </div>

          <!-- 6. Settings Customization -->
          <div class='bs-hud-panel ${activeTab === 'settings' ? 'active' : ''}' id='bs-panel-settings'></div>
        </div>
      </div>
    `;

    document.body.appendChild(hudContainer);
    if (!hudPreferences.savedPosition) {
      const dims = getScaledHudDimensions();
      hudContainer.style.left = '18px';
      hudContainer.style.top = `${Math.max(10, Math.round((window.innerHeight - dims.height) / 2))}px`;
    }
    applyHudCustomization();

    const dragHeader = hudContainer.querySelector('#bs-hud-drag-header');
    if (dragHeader) {
      dragHeader.addEventListener('pointerdown', onMouseDown);
    }

    const btnExpand = hudContainer.querySelector('#bs-hud-btn-expand');
    if (btnExpand) btnExpand.addEventListener('click', () => toggleHudExpansion());


    const pillFish = hudContainer.querySelector('#bs-pill-fish-toggle');
    if (pillFish) pillFish.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFishing();
    });

    const pillTasks = hudContainer.querySelector('#bs-pill-tasks-toggle');
    if (pillTasks) pillTasks.addEventListener('click', (e) => {
      e.stopPropagation();
      openHudTab('both');
    });

    const pillOrders = hudContainer.querySelector('#bs-pill-orders-toggle');
    if (pillOrders) pillOrders.addEventListener('click', (e) => {
      e.stopPropagation();
      openHudTab('both');
    });

    const pillGodModeBtn = hudContainer.querySelector('#bs-pill-godmode-btn');
    if (pillGodModeBtn) pillGodModeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onGodModeToggled(!isGodModeActive);
    });

    const pillFreezeAllBtn = hudContainer.querySelector('#bs-pill-freeze-all-btn');
    if (pillFreezeAllBtn) {
      pillFreezeAllBtn.classList.toggle('is-active', isFreezeAllActive);
      pillFreezeAllBtn.textContent = isFreezeAllActive ? 'Freeze: ON' : 'Freeze';
      pillFreezeAllBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        isFreezeAllActive = !isFreezeAllActive;
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ freezeAllEnabled: isFreezeAllActive });
        }
        sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
        pillFreezeAllBtn.classList.toggle('is-active', isFreezeAllActive);
        pillFreezeAllBtn.textContent = isFreezeAllActive ? 'Freeze: ON' : 'Freeze';
        showActionNotice('info', isFreezeAllActive ? 'Freeze All Monsters: ON' : 'Freeze All Monsters: OFF');
      });
    }

    const pillAutoAtkBtn = hudContainer.querySelector('#bs-pill-auto-attack-btn');
    if (pillAutoAtkBtn) {
      pillAutoAtkBtn.classList.toggle('is-active', isAutoAttackBossActive);
      pillAutoAtkBtn.textContent = isAutoAttackBossActive ? 'Atk: ON' : 'Atk';
      pillAutoAtkBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        isAutoAttackBossActive = !isAutoAttackBossActive;
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ autoAttackBossEnabled: isAutoAttackBossActive });
        }
        sendBridgeCommand('SYNC_AUTO_ATTACK_BOSS', { enabled: isAutoAttackBossActive });
        pillAutoAtkBtn.classList.toggle('is-active', isAutoAttackBossActive);
        pillAutoAtkBtn.textContent = isAutoAttackBossActive ? 'Atk: ON' : 'Atk';
        showActionNotice('info', isAutoAttackBossActive ? 'Auto-Attack Boss: ON' : 'Auto-Attack Boss: OFF');
      });
    }

    const toolDeckClose = hudContainer.querySelector('#bs-tool-deck-close');
    if (toolDeckClose) toolDeckClose.addEventListener('click', (e) => {
      e.stopPropagation();
      closeToolDeck(true);
    });

    const pillTpBtn = hudContainer.querySelector('#bs-pill-tp-btn');
    const pillTpMenu = hudContainer.querySelector('#bs-pill-tp-menu');

    function closePillTpMenu() {
      if (pillTpMenu) pillTpMenu.style.display = 'none';
      if (pillTpBtn) {
        pillTpBtn.setAttribute('aria-expanded', 'false');
        pillTpBtn.classList.remove('is-open');
      }
    }

    if (pillTpBtn && pillTpMenu) {
      pillTpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pillTpBtn.disabled) return;
        if (townTpMenu) townTpMenu.style.display = 'none';
        if (townTpBtn) townTpBtn.classList.remove('is-open');
        if (pillTpMenu.style.display !== 'none') {
          closePillTpMenu();
        } else {
          pillTpMenu.style.display = 'block';
          pillTpBtn.setAttribute('aria-expanded', 'true');
          pillTpBtn.classList.add('is-open');
        }
      });
      pillTpMenu.querySelectorAll('.bs-town-tp-item').forEach((item) => {
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          showTownTpConfirm(item.dataset.town);
        });
      });
      document.addEventListener('click', (e) => {
        if (pillTpMenu.style.display === 'none') return;
        if (e.target?.closest?.('.bs-pill-tp-group')) return;
        closePillTpMenu();
      });
    }

    wireCustomTpListeners(hudContainer);

    const btnDeactivate = hudContainer.querySelector('#bs-btn-deactivate-license');
    if (btnDeactivate) btnDeactivate.addEventListener('click', (e) => {
      e.stopPropagation();
      deactivateLicenseKey();
    });

    const btnMoveCheckpoint = hudContainer.querySelector('#bs-btn-move-checkpoint');
    if (btnMoveCheckpoint) btnMoveCheckpoint.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!featureGate.isUnlocked) {
        showActionNotice('error', 'License required for Checkpoints!');
        syncLicenseLockoutUI();
        return;
      }
      if (!userCheckpointState) {
        showActionNotice('error', 'No checkpoint saved! Click Set Spot first.');
        return;
      }
      btnMoveCheckpoint.disabled = true;
      btnMoveCheckpoint.textContent = 'Moving...';
      showActionNotice('info', 'Moving to checkpoint...');
      sendBridgeCommand('MOVE_TO_CHECKPOINT');
    });

    // Move to Quest lives in the sail bar (always rendered), so bind it here
    // at HUD creation, not in renderBossesTab. The data-bs-quest-bound guard
    // keeps this idempotent with the Bosses-tab binding.
    hudContainer.querySelectorAll('#bs-btn-move-quest:not([data-bs-quest-bound])').forEach((btn) => {
      btn.dataset.bsQuestBound = '1';
      btn.addEventListener('click', () => {
        if (!featureGate.canBossTeleport) {
          showActionNotice('error', 'License required for Quest Teleport!');
          syncLicenseLockoutUI();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Pathing...';
        showActionNotice('success', 'Navigating to your tracked quest...');
        sendBridgeCommand('NAVIGATE_TO_QUEST', {});
      });
    });

    const btnSetCheckpoint = hudContainer.querySelector('#bs-btn-set-checkpoint');
    if (btnSetCheckpoint) btnSetCheckpoint.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!featureGate.isUnlocked) {
        showActionNotice('error', 'License required for Checkpoints!');
        syncLicenseLockoutUI();
        return;
      }
      btnSetCheckpoint.disabled = true;
      btnSetCheckpoint.textContent = 'Saving...';
      sendBridgeCommand('SET_CHECKPOINT');
    });

    // --- Town Teleporter: dropdown + confirmation modal ---
    const TOWN_TP_NAMES = {
      home: 'Dock',
      bloomshire: 'Dock',
      seed_shop: 'Seed Shop',
      general_store: 'General Store',
      bakery: 'Bakery',
      carpenter: 'Carpenter',
      gloom: 'The Gloom Cave',
      vault: 'The Sunken Vault Cave',
      southvale: 'The Southvale',
      bay: 'Bloomshire Bay'
    };

    const townTpBtn = hudContainer.querySelector('#bs-btn-town-tp');
    const townTpMenu = hudContainer.querySelector('#bs-town-tp-menu');

    function closeTownTpMenu() {
      if (townTpMenu) townTpMenu.style.display = 'none';
      if (townTpBtn) {
        townTpBtn.setAttribute('aria-expanded', 'false');
        townTpBtn.classList.remove('is-open');
      }
    }

    function showTownTpConfirm(townId) {
      const townName = TOWN_TP_NAMES[townId];
      if (!townName) return;
      closeTownTpMenu();
      closePillTpMenu();
      const existing = document.getElementById('bs-town-tp-confirm');
      if (existing) existing.remove();

      const modal = document.createElement('div');
      modal.id = 'bs-town-tp-confirm';
      modal.className = 'bs-tp-confirm-backdrop';
      modal.innerHTML = `
        <div class='bs-tp-confirm-modal' role='dialog' aria-modal='true' aria-labelledby='bs-tp-confirm-title'>
          <div class='bs-tp-confirm-title' id='bs-tp-confirm-title'>Teleport to ${townName}?</div>
          <div class='bs-tp-confirm-body'>Your character will travel to <b>${townName}</b> now. Any running helper keeps its state.</div>
          <div class='bs-tp-confirm-actions'>
            <button type='button' class='bs-tp-confirm-cancel'>Cancel</button>
            <button type='button' class='bs-tp-confirm-ok'>Teleport</button>
          </div>
        </div>`;
      document.body.appendChild(modal);

      const close = () => {
        modal.remove();
        document.removeEventListener('keydown', onKey, true);
        if (townTpBtn) townTpBtn.focus();
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      };
      document.addEventListener('keydown', onKey, true);

      modal.querySelector('.bs-tp-confirm-cancel').addEventListener('click', (e) => {
        e.stopPropagation();
        close();
      });
      const okBtn = modal.querySelector('.bs-tp-confirm-ok');
      okBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        close();
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Town Teleporter!');
          syncLicenseLockoutUI();
          return;
        }
        if (townTpBtn) {
          townTpBtn.disabled = true;
          townTpBtn.textContent = 'Traveling...';
        }
        if (pillTpBtn) {
          pillTpBtn.disabled = true;
          pillTpBtn.textContent = 'Traveling...';
        }
        showActionNotice('info', `Traveling to ${townName}...`);
        sendBridgeCommand('EXECUTE_TOWN_TP', { townId });
      });
      modal.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target === modal) close();
      });
      okBtn.focus();
    }

    if (townTpBtn && townTpMenu) {
      townTpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (townTpBtn.disabled) return;
        if (townTpMenu.style.display !== 'none') {
          closeTownTpMenu();
        } else {
          townTpMenu.style.display = 'block';
          townTpBtn.setAttribute('aria-expanded', 'true');
          townTpBtn.classList.add('is-open');
        }
      });
      townTpMenu.querySelectorAll('.bs-town-tp-item').forEach((item) => {
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          showTownTpConfirm(item.dataset.town);
        });
      });
      document.addEventListener('click', (e) => {
        if (townTpMenu.style.display === 'none') return;
        if (e.target?.closest?.('.bs-town-tp-group')) return;
        closeTownTpMenu();
      });
    }

    const tabButtons = hudContainer.querySelectorAll('.bs-hud-tab');
    tabButtons.forEach((tab) => {
      tab.addEventListener('click', (e) => {
        e.stopPropagation();
        openHudTab(tab.dataset.tab);
      });
    });

    if (!globalsBound) {
      globalsBound = true;
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      document.addEventListener('pointermove', onMouseMove);
      document.addEventListener('pointerup', onMouseUp);
      document.addEventListener('pointercancel', onMouseUp);

      window.addEventListener('resize', () => {
        if (!hudContainer) return;
        const curX = parseInt(hudContainer.style.left, 10) || 10;
        const curY = parseInt(hudContainer.style.top, 10) || 10;
        const clamped = clampViewportPosition(
          { x: curX, y: curY },
          getScaledHudDimensions(),
          { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
        );
        hudContainer.style.left = `${clamped.x}px`;
        hudContainer.style.top = `${clamped.y}px`;
        hudPreferences.savedPosition = clamped;
        saveHudPreferences();
        clampToolDeckToViewport();
      });
    }

    sendBridgeCommand('REFRESH_DAILY_TASKS');
    sendBridgeCommand('GET_STORE_ORDERS');
    sendBridgeCommand('GET_BOSS_TIMERS');
    sendBridgeCommand('GET_LOCATION_STATE');
    updateHUDContent();
    syncGodModeDomState();
    syncPillCombatDomState();
    syncLicenseLockoutUI();

    if (!hudHoldBound) {
      hudHoldBound = true;
      document.addEventListener('pointerdown', (e) => {
        if (e.target?.closest?.('#bloomshire-unified-hud')) hudInteractionHoldUntil = Date.now() + 700;
      }, true);
    }

    if (!tickIntervalId) {
      tickIntervalId = setInterval(updatePeriodicTicks, 1000);
    }
    if (!pillFpIntervalId) {
      pillFpIntervalId = setInterval(() => sendBridgeCommand('GET_ENERGY_TELEMETRY'), 10000);
    }
    sendBridgeCommand('GET_ENERGY_TELEMETRY');
    const btnBannerUpdate = hudContainer.querySelector('#bs-btn-banner-update');
    if (btnBannerUpdate) {
      btnBannerUpdate.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerExtensionDownload(extensionUpdateState.downloadUrl, extensionUpdateState.latestVersion);
      });
    }
    const btnBannerDismiss = hudContainer.querySelector('#bs-btn-banner-dismiss');
    if (btnBannerDismiss) {
      btnBannerDismiss.addEventListener('click', (e) => {
        e.stopPropagation();
        extensionUpdateState.dismissed = true;
        renderUpdateBanner();
      });
    }
    renderUpdateBanner();
    checkForExtensionUpdate();
    if (hudPreferences.defaultExpanded) {
      openToolDeck(activeTab);
    }
  }

  function applyHudCustomization() {
    if (!hudContainer) return;
    const op = hudPreferences.opacity ?? 0.95;
    const sc = Number(hudPreferences.scale) || 1.0;
    hudContainer.style.setProperty('--bs-hud-opacity', String(op));
    hudContainer.style.setProperty('--bs-hud-scale', String(sc));
    hudContainer.style.transform = `scale(${sc})`;

    const curX = parseInt(hudContainer.style.left, 10) || 10;
    const curY = parseInt(hudContainer.style.top, 10) || 10;
    const clamped = clampViewportPosition(
      { x: curX, y: curY },
      getScaledHudDimensions(),
      { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
    );
    hudContainer.style.left = `${clamped.x}px`;
    hudContainer.style.top = `${clamped.y}px`;
    if (isToolDeckOpen) clampToolDeckToViewport();
  }

  function toggleHudExpansion(forceValue) {
    if (forceValue === false) { closeToolDeck(); return; }
    if (forceValue === true || !isToolDeckOpen) { openToolDeck(); return; }
    closeToolDeck();
  }

  let isToolDeckOpen = false;

  function normalizeHudTabName(tabName) {
    if (tabName === 'tasks' || tabName === 'orders') return 'both';
    if (tabName === 'features') return 'angling';
    if (tabName === 'custom-tp') return 'custom_tp';
    return tabName || 'angling';
  }

  function syncHudTabActiveClasses() {
    if (!hudContainer) return;
    hudContainer.querySelectorAll('.bs-hud-tab').forEach((t) => {
      const isTabMatch = t.dataset.tab === activeTab ||
                         t.dataset.tab === activeTab.replace(/_/g, '-') ||
                         t.dataset.tab === activeTab.replace(/-/g, '_');
      t.classList.toggle('active', isTabMatch);
    });
    hudContainer.querySelectorAll('.bs-hud-panel').forEach((p) => {
      const isPanelMatch = p.id === `bs-panel-${activeTab}` ||
                           p.id === `bs-panel-${activeTab.replace(/_/g, '-')}` ||
                           p.id === `bs-panel-${activeTab.replace(/-/g, '_')}`;
      p.classList.toggle('active', isPanelMatch);
    });
  }

  function clampToolDeckToViewport() {
    const deck = hudContainer?.querySelector('#bs-hud-tool-deck');
    if (!deck || deck.style.display === 'none' || !hudContainer) return;
    deck.style.left = '';
    deck.style.top = '';
    deck.style.bottom = '';
    deck.style.maxHeight = '';
    deck.style.maxWidth = '';
    deck.classList.remove('opens-up');

    const scale = Number(hudPreferences.scale) || 1.0;
    const margin = 10;
    let hudRect = hudContainer.getBoundingClientRect();
    const maxViewportW = Math.max(260, Math.floor((window.innerWidth - margin * 2) / scale));
    const maxCombinedH = Math.max(160, Math.floor((window.innerHeight - hudRect.height - 8 - margin * 2) / scale));
    deck.style.maxWidth = `${maxViewportW}px`;
    deck.style.maxHeight = `${maxCombinedH}px`;

    // 1. Move the floating pill UI itself if the expanded deck would overflow bottom/right/left
    let rect = deck.getBoundingClientRect();
    let curX = parseFloat(hudContainer.style.left) || hudRect.left;
    let curY = parseFloat(hudContainer.style.top) || hudRect.top;

    if (rect.bottom > window.innerHeight - margin) {
      const overflowBottom = rect.bottom - (window.innerHeight - margin);
      const canMoveUp = Math.max(0, hudRect.top - margin);
      const moveUp = Math.min(overflowBottom, canMoveUp);
      if (moveUp > 0) {
        curY -= moveUp;
        hudContainer.style.top = `${Math.round(curY)}px`;
      }
    }

    hudRect = hudContainer.getBoundingClientRect();
    rect = deck.getBoundingClientRect();
    if (rect.right > window.innerWidth - margin) {
      const overflowRight = rect.right - (window.innerWidth - margin);
      const canMoveLeft = Math.max(0, hudRect.left - margin);
      const moveLeft = Math.min(overflowRight, canMoveLeft);
      if (moveLeft > 0) {
        curX -= moveLeft;
        hudContainer.style.left = `${Math.round(curX)}px`;
      }
    } else if (rect.left < margin) {
      const overflowLeft = margin - rect.left;
      const canMoveRight = Math.max(0, (window.innerWidth - margin) - hudRect.right);
      const moveRight = Math.min(overflowLeft, canMoveRight);
      if (moveRight > 0) {
        curX += moveRight;
        hudContainer.style.left = `${Math.round(curX)}px`;
      }
    }

    // 2. Final safety clamp on the deck relative to the repositioned pill
    hudRect = hudContainer.getBoundingClientRect();
    const spaceBelow = Math.max(140, window.innerHeight - hudRect.bottom - 8 - margin);
    const spaceAbove = Math.max(140, hudRect.top - 8 - margin);
    rect = deck.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - margin) {
      if (spaceAbove > spaceBelow) {
        deck.classList.add('opens-up');
        deck.style.maxHeight = `${Math.floor(spaceAbove / scale)}px`;
      } else {
        deck.style.maxHeight = `${Math.floor(spaceBelow / scale)}px`;
      }
    }

    rect = deck.getBoundingClientRect();
    let shiftX = 0;
    if (rect.right > window.innerWidth - margin) shiftX = (window.innerWidth - margin) - rect.right;
    if (rect.left + shiftX < margin) shiftX = margin - rect.left;
    if (shiftX !== 0) {
      deck.style.left = `${Math.round(shiftX / scale)}px`;
    }
  }

  function openToolDeck(tabName) {
    const deck = hudContainer?.querySelector('#bs-hud-tool-deck');
    if (!deck) return;
    isToolDeckOpen = true;
    hudContainer.classList.add('is-tool-open');
    deck.style.display = 'flex';
    const btn = hudContainer.querySelector('#bs-hud-btn-expand');
    if (btn) {
      btn.setAttribute('aria-expanded', 'true');
      btn.textContent = '';
      btn.title = 'Close Tools (~ / F10)';
    }
    activeTab = normalizeHudTabName(tabName || activeTab);
    syncHudTabActiveClasses();
    sendBridgeCommand('REFRESH_DAILY_TASKS');
    sendBridgeCommand('GET_STORE_ORDERS');
    sendBridgeCommand('GET_BOSS_TIMERS');
    sendBridgeCommand('GET_LOCATION_STATE');
    if (tabName) {
      openHudTab(activeTab);
    } else {
      renderActiveTab(true);
      clampToolDeckToViewport();
    }
  }

  function closeToolDeck(restoreFocus = false) {
    const deck = hudContainer?.querySelector('#bs-hud-tool-deck');
    if (!deck) return;
    isToolDeckOpen = false;
    deck.style.display = 'none';
    hudContainer.classList.remove('is-tool-open');
    const btn = hudContainer.querySelector('#bs-hud-btn-expand');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.textContent = '⤢';
      btn.title = 'Toggle Tools (~ / F10)';
      if (restoreFocus) btn.focus();
    }
  }

  function openHudTab(tabName) {
    activeTab = normalizeHudTabName(tabName);
    if (activeTab === 'angling') {
      const anglingPanel = hudContainer?.querySelector('#bs-panel-angling');
      if (anglingPanel) delete anglingPanel.dataset.farmSurveyed;
    }
    if (!isToolDeckOpen) {
      openToolDeck();
    }
    syncHudTabActiveClasses();
    if (activeTab === 'both') {
      sendBridgeCommand('REFRESH_DAILY_TASKS');
      sendBridgeCommand('GET_STORE_ORDERS');
    } else if (activeTab === 'bosses') {
      sendBridgeCommand('GET_BOSS_TIMERS');
    }
    hudPreferences.pinnedTab = activeTab;
    saveHudPreferences();
    renderActiveTab(true);
    clampToolDeckToViewport();
  }

  // ==========================================
  // DRAG & VIEWPORT CLAMPING
  // ==========================================

  function onMouseDown(e) {
    if (e.button !== 0 || !hudContainer) return;
    if (e.target.closest('button, input, select, .bs-hud-btn-icon, .bs-hud-pill')) return;
    e.preventDefault();

    isDragging = true;
    const rect = hudContainer.getBoundingClientRect();
    dragOffset.x = e.clientX - rect.left;
    dragOffset.y = e.clientY - rect.top;
    hudContainer.classList.add('is-dragging');
  }

  function onMouseMove(e) {
    if (!isDragging || !hudContainer) return;
    const desiredX = e.clientX - dragOffset.x;
    const desiredY = e.clientY - dragOffset.y;

    const clamped = clampViewportPosition(
      { x: desiredX, y: desiredY },
      getScaledHudDimensions(),
      { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
    );

    hudContainer.style.left = `${clamped.x}px`;
    hudContainer.style.top = `${clamped.y}px`;
    if (isToolDeckOpen) clampToolDeckToViewport();
  }

  function onMouseUp() {
    if (!isDragging || !hudContainer) return;
    isDragging = false;
    hudContainer.classList.remove('is-dragging');

    const curX = parseInt(hudContainer.style.left, 10) || 10;
    const curY = parseInt(hudContainer.style.top, 10) || 10;
    hudPreferences.savedPosition = { x: curX, y: curY };
    saveHudPreferences();
  }

  // ==========================================
  // HUD CONTENT UPDATES & TAB RENDERING
  // ==========================================

  // A bridge reply can land while a panel is rendering: sendBridgeCommand dispatches
  // its command synchronously, the bridge answers synchronously, and that answer ends
  // in updateHUDContent() -> renderActiveTab() -> another command. Without this guard
  // the Features tab re-rendered itself forever and the game's frame loop starved.
  let hudRenderDepth = 0;
  // The periodic tick rebuilds the open tab once a second, which replaces the node the
  // user is mid-click on (the click then lands on a stale ancestor and is lost), and it
  // rebuilt the Shroomies picker while it was open. Hold rebuilds while a pointer is
  // down inside the HUD and while that picker is open.
  let hudInteractionHoldUntil = 0;
  let hudHoldBound = false;

  function updateHUDContent() {
    if (!hudContainer) return;

    const elFishBtn = hudContainer.querySelector('#bs-pill-fish-toggle');
    const elFishState = hudContainer.querySelector('#bs-pill-fish-state');
    if (elFishBtn && elFishState) {
      if (fishingSafetyReason) {
        elFishBtn.className = 'bs-hud-pill bs-pill-fish safety-paused';
        elFishState.textContent = 'PAUSED';
      } else if (fishingActive) {
        elFishBtn.className = 'bs-hud-pill bs-pill-fish active';
        elFishState.textContent = 'ON';
      } else {
        elFishBtn.className = 'bs-hud-pill bs-pill-fish';
        elFishState.textContent = 'OFF';
      }
    }

    const elTasksCount = hudContainer.querySelector('#bs-pill-tasks-count');
    const elTasksBadge = hudContainer.querySelector('#bs-pill-tasks-badge');
    const totalTasks = currentDailyBoard?.tasks?.length || 6;
    if (elTasksCount) {
      elTasksCount.textContent = `[${currentDailyBoard?.completedCount ?? 0}/${totalTasks}]`;
    }
    if (elTasksBadge) {
      elTasksBadge.style.display = currentDailyBoard?.bonusClaimable ? 'inline-flex' : 'none';
    }

    const elOrdersCount = hudContainer.querySelector('#bs-pill-orders-count');
    if (elOrdersCount) {
      const summary = storeOrdersState?.summary;
      const ready = summary?.readyCount ?? 0;
      const total = summary?.totalOrders ?? 0;
      elOrdersCount.textContent = `[${ready}/${total}]`;
    }

    // Update Set Sail buttons inside the extended HUD menu
    const elExpandedLoc = hudContainer.querySelector('#bs-sail-current-loc');
    if (elExpandedLoc) {
      elExpandedLoc.textContent = locationState.ready ? locationState.mapName : 'Detecting...';
    }

    const safetyBanner = hudContainer.querySelector('#bs-hud-safety-banner');
    if (safetyBanner) {
      safetyBanner.style.display = fishingSafetyReason === 'HUMAN_CHECK' ? 'block' : 'none';
    }

    if (isToolDeckOpen) {
      renderActiveTab(false);
    }
  }

  function renderActiveTab(force = true) {
    if (!isToolDeckOpen || !hudContainer) return;
    const activePanel = hudContainer.querySelector(`#bs-panel-${activeTab}`) ||
                        hudContainer.querySelector(`#bs-panel-${activeTab.replace(/_/g, '-')}`) ||
                        hudContainer.querySelector(`#bs-panel-${activeTab.replace(/-/g, '_')}`);
    if (!force && isInteractingWithFormControl(activePanel)) return;
    if (!force && activePanel?.matches?.(':hover')) return;
    if (!force && (shroomiesTargetsOpen || mineTargetsOpen || Date.now() < hudInteractionHoldUntil)) return;
    if (hudRenderDepth > 0) return;
    hudRenderDepth++;
    queueMicrotask(() => { hudRenderDepth = 0; });

    if (activeTab === 'angling') {
      renderAnglingTab();
    } else if (activeTab === 'both' || activeTab === 'tasks' || activeTab === 'orders') {
      renderBothTab();
    } else if (activeTab === 'bosses') {
      renderBossesTab();
    } else if (activeTab === 'custom_tp' || activeTab === 'custom-tp') {
      renderCustomTpTab();
    } else if (activeTab === 'settings') {
      renderSettingsTab();
    }
    clampToolDeckToViewport();
  }

  function renderCustomTpTab() {
    const panel = hudContainer?.querySelector('#bs-panel-custom-tp') ||
                  hudContainer?.querySelector('#bs-panel-custom_tp');
    if (!panel) return;

    if (!panel.querySelector('.bs-custom-tp-container')) {
      panel.innerHTML = `
        <div class='bs-custom-tp-container'>
          <div class='bs-tp-header'>
            <span class='bs-tp-title'>Custom Coordinate Teleport</span>
            <button type='button' class='bs-tp-btn-current' id='bs-btn-tp-current' title='Fill inputs with current hero coordinates'>Current Pos</button>
          </div>
          <div class='bs-tp-inputs-row'>
            <div class='bs-tp-input-group'>
              <label for='bs-tp-coord-x'>X Coordinate</label>
              <input type='number' id='bs-tp-coord-x' placeholder='e.g. 1250' step='1'>
            </div>
            <div class='bs-tp-input-group'>
              <label for='bs-tp-coord-y'>Y Coordinate</label>
              <input type='number' id='bs-tp-coord-y' placeholder='e.g. 840' step='1'>
            </div>
          </div>
          <div class='bs-tp-actions-row'>
            <button type='button' class='bs-tp-btn-exec' id='bs-btn-tp-exec'>Teleport</button>
            <button type='button' class='bs-tp-btn-waypoint' id='bs-btn-tp-waypoint' title='Set an in-game waypoint arrow pointing to these coordinates'>Set Waypoint</button>
          </div>
          <div class='bs-tp-status' id='bs-tp-status'>Enter map coordinates or click Current Pos</div>
        </div>
      `;
      wireCustomTpListeners(panel);
    } else {
      wireCustomTpListeners(panel);
    }
  }

  function wireCustomTpListeners(scope = hudContainer) {
    if (!scope) return;
    const btnTpCurrent = scope.querySelector('#bs-btn-tp-current');
    if (btnTpCurrent && !btnTpCurrent.dataset.wired) {
      btnTpCurrent.dataset.wired = 'true';
      btnTpCurrent.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Custom Teleport!');
          syncLicenseLockoutUI();
          return;
        }
        btnTpCurrent.disabled = true;
        btnTpCurrent.textContent = 'Fetching...';
        showActionNotice('info', 'Fetching current character coordinates...');
        sendBridgeCommand('GET_PLAYER_POSITION');
      });
    }

    const btnTpExec = scope.querySelector('#bs-btn-tp-exec');
    if (btnTpExec && !btnTpExec.dataset.wired) {
      btnTpExec.dataset.wired = 'true';
      btnTpExec.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Custom Teleport!');
          syncLicenseLockoutUI();
          return;
        }
        const inputX = scope.querySelector('#bs-tp-coord-x');
        const inputY = scope.querySelector('#bs-tp-coord-y');
        const valX = parseFloat(inputX?.value);
        const valY = parseFloat(inputY?.value);
        if (isNaN(valX) || isNaN(valY)) {
          showActionNotice('error', 'Please enter valid numbers for X and Y coordinates!');
          const status = scope.querySelector('#bs-tp-status');
          if (status) status.textContent = 'Error: Enter valid numeric coordinates';
          return;
        }
        btnTpExec.disabled = true;
        btnTpExec.textContent = 'Teleporting...';
        showActionNotice('info', `Teleporting to (${Math.round(valX)}, ${Math.round(valY)})...`);
        sendBridgeCommand('EXECUTE_CUSTOM_TP', { x: Math.round(valX), y: Math.round(valY) });
      });
    }

    const btnTpWaypoint = scope.querySelector('#bs-btn-tp-waypoint');
    if (btnTpWaypoint && !btnTpWaypoint.dataset.wired) {
      btnTpWaypoint.dataset.wired = 'true';
      btnTpWaypoint.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Waypoints!');
          syncLicenseLockoutUI();
          return;
        }
        const inputX = scope.querySelector('#bs-tp-coord-x');
        const inputY = scope.querySelector('#bs-tp-coord-y');
        const valX = parseFloat(inputX?.value);
        const valY = parseFloat(inputY?.value);
        if (isNaN(valX) || isNaN(valY)) {
          showActionNotice('error', 'Please enter valid numbers for X and Y coordinates!');
          const status = scope.querySelector('#bs-tp-status');
          if (status) status.textContent = 'Error: Enter valid numeric coordinates';
          return;
        }
        btnTpWaypoint.disabled = true;
        btnTpWaypoint.textContent = 'Setting...';
        showActionNotice('info', `Setting waypoint to (${Math.round(valX)}, ${Math.round(valY)})...`);
        sendBridgeCommand('SET_CUSTOM_WAYPOINT', { x: Math.round(valX), y: Math.round(valY) });
      });
    }
  }

  // 3. CONSOLIDATED BOTH TAB (TASKS & ODETTE'S ORDERS)
  function renderBothTab() {
    renderTasksTab();
    renderOrdersTab();
  }

  // 1. ANGLING STUDIO TAB
  // Shroomies (mushroom pickup) state
  let shroomiesPickedTotal = 0;
  let shroomiesCaughtTotal = 0;
  let shroomiesTargets = ['mush:silvercap']; // default: only Silvercap Mushroom checked
  let shroomiesTargetsOpen = false; // the picker survives the HUD's once-a-second re-render
  let shroomiesTargetClickBound = false;
  let shroomiesTargetOptions = [
    { id: 'mush:silvercap', label: 'Silvercap Mushroom', group: 'Mushroom' },
    { id: 'mush:glowcap', label: 'Glowcap Mushroom', group: 'Mushroom' },
    { id: 'bug:Butterfly', label: 'Butterfly', group: 'Butterfly' },
    { id: 'bag:others', label: 'Player Bags', group: 'Player Bag' }
  ];

  const shroomiesTargetChecked = (id) => shroomiesTargets === null || shroomiesTargets.includes(id);
  const shroomiesSelectedTargets = () => shroomiesTargetOptions.filter((t) => shroomiesTargetChecked(t.id)).map((t) => t.id);
  const shroomiesTargetSummary = () => {
    const n = shroomiesTargetOptions.filter((t) => shroomiesTargetChecked(t.id)).length;
    if (!n) return 'Nothing selected';
    return n === shroomiesTargetOptions.length ? 'All targets' : `${n} target${n === 1 ? '' : 's'}`;
  };

  /** The bridge names every species it can see; merge them in without touching what the user picked. */
  function mergeShroomiesTargetOptions(list) {
    if (!Array.isArray(list)) return false;
    let changed = false;
    for (const t of list) {
      if (!t || typeof t.id !== 'string' || !t.id) continue;
      const known = shroomiesTargetOptions.find((o) => o.id === t.id);
      if (known) continue;
      shroomiesTargetOptions.push({ id: t.id, label: String(t.label || t.id), group: String(t.group || 'Other') });
      changed = true;
    }
    return changed;
  }

  function renderShroomiesTargetList(panel) {
    const list = panel?.querySelector?.('#bs-shroomies-target-list');
    const summary = panel?.querySelector?.('#bs-shroomies-target-summary');
    if (summary) summary.textContent = shroomiesTargetSummary();
    if (!list) return;
    list.textContent = '';
    for (const group of [...new Set(shroomiesTargetOptions.map((t) => t.group))]) {
      const head = document.createElement('div');
      head.className = 'bs-multi-group';
      head.textContent = group === 'Butterfly' ? 'Butterflies' : `${group}s`;
      list.appendChild(head);
      for (const t of shroomiesTargetOptions.filter((o) => o.group === group)) {
        const row = document.createElement('label');
        row.className = 'bs-multi-item';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = t.id;
        box.checked = shroomiesTargetChecked(t.id);
        const name = document.createElement('span');
        name.textContent = t.label;
        row.append(box, name);
        list.appendChild(row);
      }
    }
  }
  let fishingEnabled = false; // the master arms the Run Once trigger; the run itself is fishingActive
  let shroomiesRadiusTiles = 6;
  let shroomiesAutoEnabled = false;
  let shroomiesMasterEnabled = false;
  let shroomiesRadarIntervalId = null;
  let lastShroomiesRadar = null;
  let shroomiesAutoPickup = true;
  let shroomiesAutoMove = false;
  let radarModalEl = null;
  let radarModalHidden = false;
  let shroomiesEnergyBudget = 20;
  let shroomiesGlobalClaim = false;
  let shroomiesStatusText = 'Ready — walk near mushrooms, then pick.';
  // Farm (auto plant / water / harvest on the field) state
  let farmMasterEnabled = false;
  let farmAutoEnabled = false;
  let farmEnergyBudget = 20;
  let farmSeedId = null;
  let farmSeeds = [];
  let farmStats = { planted: 0, watered: 0, harvested: 0 };
  let farmStatusText = 'Ready — stand on your field, then run a pass.';
  const farmSeedOptions = () => {
    if (!farmSeeds.length) return "<option value=''>No seeds in your hotbar</option>";
    return farmSeeds.map((s) => {
      const sel = farmSeedId === s.id ? ' selected' : '';
      return `<option value='${s.id}'${sel}>${s.name} x${s.n}</option>`;
    }).join('');
  };
  // Mining (break the rocks on this map) state
  let mineMasterEnabled = false;
  let mineAutoEnabled = false;
  let mineRadiusTiles = 6;
  let mineGlobalMining = false; // break rocks anywhere on the map, radius ignored
  let mineEnergyBudget = 20;
  let mineTargets = [];
  let mineTargetOptions = [];
  const MINE_ORE_TARGETS = [
    ['Copper Ore', 1], ['Quartz', 1], ['Rose Quartz', 1],
    ['Topaz', 2], ['Sapphire', 2], ['Moonstone', 2],
    ['Emerald', 3], ['Amethyst', 3], ['Ruby', 3],
    ['Gold Ore', 4], ['Diamond', 4]
  ].map(([label, tier]) => ({ id: `ore:${label}`, label, group: 'Ore', tier, breakable: true }));
  for (const t of [{ id: 'rock:stone', label: 'Stone', group: 'Stone', tier: 1, breakable: true }, ...MINE_ORE_TARGETS]) mineTargetOptions.push(t);
  let mineTargetsOpen = false; // the picker survives the HUD's once-a-second re-render
  let minePickaxe = null;
  let mineStatusText = 'Ready — stand near rocks, then run a pass.';
  let mineRocksBroken = 0;
  let mineStoneTotal = 0;

  const mineTargetChecked = (id) => mineTargets.includes(id);
  const mineSelectedTargets = () => mineTargetOptions.filter((t) => mineTargetChecked(t.id)).map((t) => t.id);
  const minePickaxeText = () => (minePickaxe ? `${minePickaxe.name} pickaxe, slot ${minePickaxe.index + 1}` : 'No pickaxe in your hotbar');
  const mineTargetSummary = () => {
    const n = mineTargetOptions.filter((t) => mineTargetChecked(t.id)).length;
    if (!mineTargetOptions.length) return 'Nothing here yet';
    if (!n) return 'Nothing selected';
    return n === mineTargetOptions.length ? 'All targets' : `${n} target${n === 1 ? '' : 's'}`;
  };

  /** The bridge names every rock it can see; merge them in without touching what the user picked. */
  function mergeMineTargetOptions(list) {
    if (!Array.isArray(list)) return false;
    let changed = false;
    const byId = new Map(mineTargetOptions.map((o) => [o.id, o]));
    for (const t of list) {
      if (!t || typeof t.id !== 'string' || !t.id) continue;
      const tier = Number(t.tier) || 1;
      const have = byId.get(t.id);
      if (have) {
        const breakable = t.breakable !== false;
        if (have.breakable !== breakable || have.tier !== tier) {
          have.breakable = breakable;
          have.tier = tier;
          changed = true;
        }
        continue;
      }
      const opt = { id: t.id, label: String(t.label || t.id), group: String(t.group || 'Other'), tier, breakable: t.breakable !== false };
      mineTargetOptions.push(opt);
      byId.set(opt.id, opt);
      changed = true;
    }
    if (changed) mineTargetOptions.sort((a, b) => (a.group === b.group ? 0 : a.group === 'Stone' ? -1 : 1) || (a.tier || 1) - (b.tier || 1) || a.label.localeCompare(b.label));
    return changed;
  }

  function renderMineTargetList(panel) {
    const list = panel?.querySelector?.('#bs-mine-target-list');
    const summary = panel?.querySelector?.('#bs-mine-target-summary');
    if (summary) summary.textContent = mineTargetSummary();
    if (!list) return;
    list.textContent = '';
    if (!mineTargetOptions.length) {
      const empty = document.createElement('div');
      empty.className = 'bs-multi-note';
      empty.textContent = 'Stand on a map with rocks to list what it yields';
      list.appendChild(empty);
      return;
    }
    for (const group of [...new Set(mineTargetOptions.map((t) => t.group))]) {
      const head = document.createElement('div');
      head.className = 'bs-multi-group';
      head.textContent = group === 'Stone' ? 'Stone' : `${group}s`;
      list.appendChild(head);
      for (const t of mineTargetOptions.filter((o) => o.group === group)) {
        const row = document.createElement('label');
        row.className = 'bs-multi-item';
        if (!t.breakable) row.classList.add('is-locked');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = t.id;
        box.checked = mineTargetChecked(t.id);
        box.disabled = !t.breakable;
        const name = document.createElement('span');
        name.textContent = t.group === 'Stone' ? t.label : `${t.label} · T${t.tier || 1}`;
        if (!t.breakable) name.textContent += ' — better pickaxe needed';
        row.title = t.breakable ? `Break ${t.label}` : `${t.label} needs a tier ${t.tier || 1} pickaxe`;
        row.append(box, name);
        list.appendChild(row);
      }
    }
  }

  /** A survey from the bridge: the pickaxe in hand, what this map yields, how many rocks stand. */
  function applyMineSurveyState(state) {
    if (!state) {
      minePickaxe = null;
      return;
    }
    minePickaxe = state.pickaxe ? { index: state.pickaxe.index, tier: state.pickaxe.tier, name: state.pickaxe.name } : null;
    if (mergeMineTargetOptions(state.targets)) renderMineTargetList(hudContainer);
    const pickEl = hudContainer?.querySelector('#bs-mine-pickaxe');
    if (pickEl) pickEl.textContent = minePickaxeText();
    if (mineMasterEnabled) {
      if (!state.pickaxe) mineStatusText = 'No pickaxe in your hotbar — put one there first';
      else if (state.standing === 0) mineStatusText = 'No standing rock here — go to a quarry or cave';
      else mineStatusText = `${state.standing} standing rock${state.standing === 1 ? '' : 's'} · ${minePickaxeText()}`;
    }
    const st = hudContainer?.querySelector('#bs-mine-status');
    if (st) st.textContent = mineStatusText;
  }

  const forceShroomiesMasterOff = (reason) => {
    shroomiesMasterEnabled = false;
    shroomiesAutoEnabled = false;
    if (reason) shroomiesStatusText = reason;
    const masterEl = hudContainer?.querySelector('#bs-shroomies-master');
    if (masterEl) masterEl.checked = false;
    paintFeatureCards();
    const statusEl = hudContainer?.querySelector('#bs-shroomies-status');
    if (statusEl && reason) statusEl.textContent = reason;
    sendBridgeCommand('SHROOMIES_AUTO', { value: false });
  };

  function featureCardHead(tag, title, sub, on, badgeId, switchId, switchLabel) {
    return `<div class='bs-feat-card-head'>
          <span class='bs-feat-tag'>${tag}</span>
          <div class='bs-feat-card-id'>
            <div class='bs-feat-card-title'>${title}</div>
            <div class='bs-feat-card-sub'>${sub}</div>
          </div>
          <div class='bs-feat-head-control'>
            <span class='bs-feat-badge${on ? ' is-on' : ''}' id='${badgeId}'>${on ? 'ON' : 'OFF'}</span>
            <label class='bs-switch bs-feat-head-switch' title='${switchLabel}'>
              <input type='checkbox' id='${switchId}' aria-label='${switchLabel}' ${on ? 'checked' : ''}>
              <span class='bs-slider'></span>
            </label>
          </div>
        </div>`;
  }

  function paintFeatureCard(panel, cardId, badgeId, on) {
    const card = panel.querySelector(`#${cardId}`);
    if (card) card.classList.toggle('is-active', Boolean(on));
    const badge = panel.querySelector(`#${badgeId}`);
    if (badge) {
      badge.textContent = on ? 'ON' : 'OFF';
      badge.classList.toggle('is-on', Boolean(on));
    }
  }

  function paintFeatureCards() {
    const panel = hudContainer?.querySelector('#bs-panel-angling');
    if (!panel) return;
    paintFeatureCard(panel, 'bs-feat-card-fishing', 'bs-feat-fishing-badge', fishingEnabled);
    paintFeatureCard(panel, 'bs-feat-card-farm', 'bs-feat-farm-badge', farmMasterEnabled);
    paintFeatureCard(panel, 'bs-feat-card-mining', 'bs-feat-mine-badge', mineMasterEnabled);
    paintFeatureCard(panel, 'bs-feat-card-mushroom', 'bs-feat-shroomies-badge', shroomiesMasterEnabled);
    const mineSwitch = panel.querySelector('#bs-mine-master');
    if (mineSwitch) mineSwitch.checked = mineMasterEnabled;
    const shroomSwitch = panel.querySelector('#bs-shroomies-master');
    if (shroomSwitch) shroomSwitch.checked = shroomiesMasterEnabled;
    const fishingSwitch = panel.querySelector('#bs-tab-toggle-fish');
    if (fishingSwitch) fishingSwitch.checked = fishingEnabled;
    const count = panel.querySelector('#bs-feat-running');
    if (count) count.textContent = String([fishingEnabled, farmMasterEnabled, mineMasterEnabled, shroomiesMasterEnabled].filter(Boolean).length);
  }

  function renderAnglingTab() {
    const panel = hudContainer?.querySelector('#bs-panel-angling');
    if (!panel) return;

    const biteState = fishingSafetyReason
      ? `PAUSED (${fishingSafetyReason})`
      : (fishingActive ? `Casting — ${fishingSettings.autoCastEnabled ? 'auto-recast on' : 'recast off'}` : 'Idle');
    const runningHelpers = [fishingEnabled, farmMasterEnabled, mineMasterEnabled, shroomiesMasterEnabled]
      .filter(Boolean).length;
    const cardHead = featureCardHead;

    panel.innerHTML = `
      <div class='bs-features-wrap'>
        <div class='bs-feat-summary'>
          <div class='bs-feat-summary-text'>
            <div class='bs-feat-summary-title'>Field automation</div>
            <div class='bs-feat-summary-sub'>Master switches unlock the Run Once triggers</div>
          </div>
          <div class='bs-feat-summary-count'><b id='bs-feat-running'>${runningHelpers}</b><span> of 4 running</span></div>
        </div>
        <div class='bs-features-grid'>

          <section class='bs-feat-card${fishingEnabled ? ' is-active' : ''}' id='bs-feat-card-fishing'>
            ${cardHead('FSH', 'Fishing', 'Cast, reel, recast', fishingEnabled, 'bs-feat-fishing-badge', 'bs-tab-toggle-fish', 'Enable Fishing')}
            <div class='bs-feat-stats'>
              <div class='bs-feat-stat'><b>${fishingStats.successfulCatches}</b><span>Landed</span></div>
              <div class='bs-feat-stat'><b>${fishingStats.totalCasts}</b><span>Casts</span></div>
              <div class='bs-feat-stat'><b class='text-gold'>${fishingStats.doubleCatches}</b><span>Double</span></div>
            </div>
            <div class='bs-feat-actions'>
              <button type='button' class='bs-hero-action-btn btn-start' id='bs-btn-fish-run' title='Cast until the energy budget is used up'${fishingEnabled ? '' : ' disabled'}>Run Once</button>
            </div>
            <div class='bs-setting-slider-box'>
              <div class='bs-slider-header'>
                <span>Energy to Consume</span>
                <input type='number' id='bs-tab-energy-input' min='0' max='100' step='1' value='${fishingSettings.energyBudget}' class='bs-shroomies-energy-input'>
              </div>
              <div class='bs-slider-hint'>Stops fishing after consuming this much energy</div>
            </div>
            <div class='bs-setting-row'>
              <div>
                <div class='bs-setting-name'>Auto-Recast Line</div>
                <div class='bs-setting-desc'>Re-casts after landing with humanized jitter</div>
              </div>
              <label class='bs-switch'>
                <input type='checkbox' id='bs-tab-autocast' ${fishingSettings.autoCastEnabled ? 'checked' : ''}>
                <span class='bs-slider'></span>
              </label>
            </div>
            <div class='bs-setting-row'>
              <div>
                <div class='bs-setting-name'>Rod Breakage Protection</div>
                <div class='bs-setting-desc'>Stops when the rod has &le;1 durability</div>
              </div>
              <label class='bs-switch'>
                <input type='checkbox' id='bs-tab-durability-guard' ${fishingSettings.stopOnLowDurability ? 'checked' : ''}>
                <span class='bs-slider'></span>
              </label>
            </div>
            <div class='bs-setting-row'>
              <div>
                <div class='bs-setting-name'>Sync Daily Quota</div>
                <div class='bs-setting-desc'>Stops when the daily catch goal is met</div>
              </div>
              <label class='bs-switch'>
                <input type='checkbox' id='bs-tab-sync-quota' ${fishingSettings.syncFishingQuota !== false ? 'checked' : ''}>
                <span class='bs-slider'></span>
              </label>
            </div>
            <div class='bs-feat-footer'>
              <span class='bs-feat-state${fishingSafetyReason ? ' is-warn' : (fishingActive ? ' is-live' : '')}' id='bs-feat-fishing-state'>${biteState}</span>
              <button type='button' class='bs-btn-link' id='bs-tab-reset-stats'>Reset stats</button>
            </div>
          </section>

      <!-- Farm: till, plant, water and harvest -->
      <section class='bs-feat-card${farmMasterEnabled ? ' is-active' : ''}' id='bs-feat-card-farm'>
        ${cardHead('FRM', 'Farm', 'Till, plant, water, harvest', farmMasterEnabled, 'bs-feat-farm-badge', 'bs-farm-master', 'Enable Farm')}
        <div class='bs-feat-stats'>
          <div class='bs-feat-stat'><b id='bs-farm-planted'>${farmStats.planted}</b><span>Planted</span></div>
          <div class='bs-feat-stat'><b id='bs-farm-watered'>${farmStats.watered}</b><span>Watered</span></div>
          <div class='bs-feat-stat'><b id='bs-farm-harvested'>${farmStats.harvested}</b><span>Harvested</span></div>
        </div>
        <div class='bs-feat-actions'>
          <button type='button' class='bs-hero-action-btn btn-start' id='bs-btn-farm-tend'>Till, Plant &amp; Water</button>
          <button type='button' class='bs-hero-action-btn btn-start' id='bs-btn-farm-harvest'>Harvest</button>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Seed to Plant</span>
          </div>
          <select id='bs-farm-seed' class='bs-farm-select'>${farmSeedOptions()}</select>
          <div class='bs-slider-hint'>Only seeds in your hotbar can be sown</div>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Energy to Consume</span>
            <input type='number' id='bs-farm-energy' min='0' max='100' step='1' value='${farmEnergyBudget}' class='bs-shroomies-energy-input'>
          </div>
          <div class='bs-slider-hint'>Planting and harvesting cost 1 energy each; hoes and cans are free</div>
        </div>
        <div class='bs-feat-footer'>
          <span class='bs-feat-state' id='bs-farm-status'>${farmStatusText}</span>
        </div>
        <div class='bs-slider-hint' id='bs-farm-plot'>Stand on your field to read the plot</div>
      </section>

      <!-- Mining: break the rocks on this map -->
      <section class='bs-feat-card${mineMasterEnabled ? ' is-active' : ''}' id='bs-feat-card-mining'>
        ${cardHead('MIN', 'Mining', 'Break rocks and seams', mineMasterEnabled, 'bs-feat-mine-badge', 'bs-mine-master', 'Enable Mining')}
        <div class='bs-feat-stats'>
          <div class='bs-feat-stat'><b id='bs-mine-rocks'>${mineRocksBroken}</b><span>Rocks</span></div>
          <div class='bs-feat-stat'><b id='bs-mine-stone'>${mineStoneTotal}</b><span>Stone</span></div>
        </div>
        <div class='bs-feat-actions'>
          <button type='button' class='bs-hero-action-btn btn-start' id='bs-btn-mine-run' title='Break rocks until the energy budget is used up'${mineMasterEnabled ? '' : ' disabled'}>Run Once</button>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Mining Targets</span>
            <b id='bs-mine-target-summary'>${mineTargetSummary()}</b>
          </div>
          <div class='bs-multi${mineTargetsOpen ? ' is-open' : ''}' id='bs-mine-targets'>
            <button type='button' class='bs-multi-head' id='bs-mine-target-toggle' aria-expanded='${mineTargetsOpen ? 'true' : 'false'}' aria-controls='bs-mine-target-list'>Choose what to mine</button>
            <div class='bs-multi-menu' id='bs-mine-target-list'${mineTargetsOpen ? '' : ' hidden'}></div>
          </div>
          <div class='bs-slider-hint'>Tick the rocks Mining may break; a seam above your pickaxe stays locked</div>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Energy to Consume</span>
            <input type='number' id='bs-mine-energy' min='0' max='100' step='1' value='${mineEnergyBudget}' class='bs-shroomies-energy-input'>
          </div>
          <div class='bs-slider-hint'>Plain stone costs 1 energy a blow; a seam at your pickaxe's tier costs 2</div>
        </div>
        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Global Mining</div>
            <div class='bs-setting-desc'>Break rocks anywhere on the map, ignoring radius</div>
          </div>
          <label class='bs-switch'>
            <input type='checkbox' id='bs-mine-global' ${mineGlobalMining ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>
        <div class='bs-setting-slider-box' id='bs-mine-radius-box'${mineGlobalMining ? ' hidden' : ''}>
          <div class='bs-slider-header'>
            <span>Mining Radius</span>
            <b id='bs-mine-val-radius'>${mineRadiusTiles} tiles</b>
          </div>
          <input type='range' id='bs-mine-slider-radius' min='2' max='12' step='1' value='${mineRadiusTiles}' class='bs-range-slider'>
          <div class='bs-slider-hint'>Breaks rocks within this many tiles of you</div>
        </div>
        <div class='bs-slider-hint' id='bs-mine-pickaxe'>${minePickaxeText()}</div>
        <div class='bs-feat-footer'>
          <span class='bs-feat-state' id='bs-mine-status'>${mineStatusText}</span>
        </div>
      </section>

      <section class='bs-feat-card${shroomiesMasterEnabled ? ' is-active' : ''}' id='bs-feat-card-mushroom'>
        ${cardHead('FRG', 'Foraging', 'Mushrooms and butterflies', shroomiesMasterEnabled, 'bs-feat-shroomies-badge', 'bs-shroomies-master', 'Enable Foraging')}
        <div class='bs-feat-stats'>
          <div class='bs-feat-stat'><b id='bs-shroomies-total'>${shroomiesPickedTotal}</b><span>Picked</span></div>
          <div class='bs-feat-stat'><b id='bs-shroomies-caught'>${shroomiesCaughtTotal}</b><span>Caught</span></div>
        </div>
        <div class='bs-feat-actions'>
          <button type='button' class='bs-hero-action-btn btn-start' id='bs-btn-forage-run' title='Collect until the energy budget is used up'${shroomiesMasterEnabled ? '' : ' disabled'}>Run Once</button>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Targets to Farm</span>
            <b id='bs-shroomies-target-summary'>${shroomiesTargetSummary()}</b>
          </div>
          <div class='bs-multi${shroomiesTargetsOpen ? ' is-open' : ''}' id='bs-shroomies-targets'>
            <button type='button' class='bs-multi-head' id='bs-shroomies-target-toggle' aria-expanded='${shroomiesTargetsOpen ? 'true' : 'false'}' aria-controls='bs-shroomies-target-list'>Choose what to farm</button>
            <div class='bs-multi-menu' id='bs-shroomies-target-list'${shroomiesTargetsOpen ? '' : ' hidden'}></div>
          </div>
          <div class='bs-slider-hint'>Species appear here as the map loads, named by the game</div>
        </div>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>Energy to Consume</span>
            <input type='number' id='bs-shroomies-energy' min='0' max='100' step='1' value='${shroomiesEnergyBudget}' class='bs-shroomies-energy-input'>
          </div>
          <div class='bs-slider-hint'>Turn on Foraging to open the standalone Radar window & auto-pick within 3.5 tiles</div>
        </div>
        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Auto-Pickup in Range</div>
            <div class='bs-setting-desc'>Automatically pick up targets within 3.5 tiles</div>
          </div>
          <label class='bs-switch'>
            <input type='checkbox' id='bs-shroomies-autopickup' ${shroomiesAutoPickup ? 'checked' : ''}>
            <span class='bs-switch-track'></span>
          </label>
        </div>
        <div class='bs-setting-slider-box' id='bs-shroomies-radius-box'${shroomiesGlobalClaim ? ' hidden' : ''}>
          <div class='bs-slider-header'>
            <span>Pickup Radius</span>
            <b id='bs-shroomies-val-radius'>${shroomiesRadiusTiles} tiles</b>
          </div>
          <input type='range' id='bs-shroomies-slider-radius' min='3' max='12' step='1' value='${shroomiesRadiusTiles}' class='bs-range-slider'>
          <div class='bs-slider-hint'>Collects mushrooms and butterflies within this many tiles of you</div>
        </div>
        <div class='bs-feat-footer'>
          <span class='bs-feat-state' id='bs-shroomies-status'>${shroomiesStatusText}</span>
        </div>
      </section>

        </div>
      </div>
    `;

    wireFarmSection(panel);
    wireMiningSection(panel);
    const btnToggle = panel.querySelector('#bs-tab-toggle-fish');
    if (btnToggle) btnToggle.addEventListener('change', () => {
      const want = btnToggle.checked;
      if (want && !featureGate.canAutoFish) {
        btnToggle.checked = fishingEnabled;
        showActionNotice('error', 'License required for Auto-Fishing!');
        syncLicenseLockoutUI();
        return;
      }
      fishingEnabled = want;
      if (!fishingEnabled && fishingActive) toggleFishing(false);
      paintFeatureCard(panel, 'bs-feat-card-fishing', 'bs-feat-fishing-badge', fishingEnabled);
      const trigger = panel.querySelector('#bs-btn-fish-run');
      if (trigger) trigger.disabled = !fishingEnabled;
    });

    const btnFishRun = panel.querySelector('#bs-btn-fish-run');
    if (btnFishRun) btnFishRun.addEventListener('click', () => {
      if (!fishingEnabled) {
        showActionNotice('error', 'Turn on the Fishing master switch first');
        return;
      }
      if (!fishingActive) toggleFishing(true);
      if (fishingActive) {
        const card = panel.querySelector('#bs-feat-card-fishing');
        const badge = panel.querySelector('#bs-feat-fishing-badge');
        if (card) card.classList.add('is-active');
        if (badge) { badge.textContent = 'ON'; badge.classList.add('is-on'); }
        if (btnToggle) btnToggle.checked = true;
      }
    });

    const btnReset = panel.querySelector('#bs-tab-reset-stats');
    if (btnReset) btnReset.addEventListener('click', resetFishingStats);

    const fishingEnergyInput = panel.querySelector('#bs-tab-energy-input');
    if (fishingEnergyInput) fishingEnergyInput.addEventListener('change', () => {
      const n = parseInt(fishingEnergyInput.value, 10);
      fishingSettings.energyBudget = Number.isFinite(n) && n >= 0 ? Math.min(n, 100) : 20;
      fishingEnergyInput.value = String(fishingSettings.energyBudget);
      saveFishingSettings();
    });

    const cbQuota = panel.querySelector('#bs-tab-sync-quota');
    if (cbQuota) cbQuota.addEventListener('change', () => {
      fishingSettings.syncFishingQuota = cbQuota.checked;
      saveFishingSettings();
    });

    const cbDur = panel.querySelector('#bs-tab-durability-guard');
    if (cbDur) cbDur.addEventListener('change', () => {
      fishingSettings.stopOnLowDurability = cbDur.checked;
      saveFishingSettings();
    });

    const cbAuto = panel.querySelector('#bs-tab-autocast');
    if (cbAuto) cbAuto.addEventListener('change', () => {
      fishingSettings.autoCastEnabled = cbAuto.checked;
      saveFishingSettings();
    });

    const syncShroomiesRadius = () => {
      const box = panel.querySelector('#bs-shroomies-radius-box');
      if (box) box.hidden = shroomiesGlobalClaim;
    };
    syncShroomiesRadius();

    const sliderRadius = panel.querySelector('#bs-shroomies-slider-radius');
    const valRadius = panel.querySelector('#bs-shroomies-val-radius');
    if (sliderRadius && valRadius) {
      sliderRadius.addEventListener('input', () => {
        valRadius.textContent = `${sliderRadius.value} tiles`;
      });
      sliderRadius.addEventListener('change', () => {
        shroomiesRadiusTiles = parseInt(sliderRadius.value, 10);
        saveFeatureHelperSettings();
        if (shroomiesAutoEnabled) sendBridgeCommand('SHROOMIES_AUTO', { value: true, radiusTiles: shroomiesRadiusTiles, globalClaim: shroomiesGlobalClaim, energyBudget: shroomiesEnergyBudget, targets: shroomiesSelectedTargets() });
      });
    }

    const cbShroomAutoPickup = panel.querySelector('#bs-shroomies-autopickup');
    if (cbShroomAutoPickup) cbShroomAutoPickup.addEventListener('change', () => {
      shroomiesAutoPickup = cbShroomAutoPickup.checked;
      saveFeatureHelperSettings();
      if (shroomiesMasterEnabled) {
        sendBridgeCommand('SHROOMIES_AUTO', { value: shroomiesAutoPickup, radiusTiles: 3.5, energyBudget: shroomiesEnergyBudget, globalClaim: false, targets: shroomiesSelectedTargets() });
      }
    });

    const energyStopInput = panel.querySelector('#bs-shroomies-energy');
    if (energyStopInput) energyStopInput.addEventListener('change', () => {
      const n = parseInt(energyStopInput.value, 10);
      shroomiesEnergyBudget = Number.isFinite(n) && n >= 0 ? Math.min(n, 100) : 20;
      energyStopInput.value = String(shroomiesEnergyBudget);
      saveFeatureHelperSettings();
      if (shroomiesAutoEnabled) sendBridgeCommand('SHROOMIES_AUTO', { value: true, radiusTiles: shroomiesRadiusTiles, globalClaim: shroomiesGlobalClaim, energyBudget: shroomiesEnergyBudget, targets: shroomiesSelectedTargets() });
    });

    const targetList = panel.querySelector('#bs-shroomies-target-list');
    renderShroomiesTargetList(panel);
    if (shroomiesMasterEnabled && lastShroomiesRadar) renderShroomiesRadar(lastShroomiesRadar);
    if (!shroomiesTargetClickBound) {
      shroomiesTargetClickBound = true;
      document.addEventListener('click', (e) => {
        const toggle = e.target?.closest?.('#bs-shroomies-target-toggle');
        if (!toggle) return;
        shroomiesTargetsOpen = !shroomiesTargetsOpen;
        const box = toggle.closest('.bs-multi');
        const menu = box?.querySelector('.bs-multi-menu');
        if (box) box.classList.toggle('is-open', shroomiesTargetsOpen);
        if (menu) menu.hidden = !shroomiesTargetsOpen;
        toggle.setAttribute('aria-expanded', shroomiesTargetsOpen ? 'true' : 'false');
      }, true);
    }
    if (featureGate.isUnlocked) sendBridgeCommand('SHROOMIES_TARGETS', {});
    if (targetList) targetList.addEventListener('change', (e) => {
      if (e.target?.type === 'checkbox') {
        const id = e.target.value, cur = shroomiesSelectedTargets(), next = e.target.checked ? [...new Set([...cur, id])] : cur.filter((t) => t !== id); shroomiesTargets = next.length ? next : null; renderShroomiesTargetList(panel); saveFeatureHelperSettings();
        if (shroomiesAutoEnabled || (shroomiesMasterEnabled && shroomiesAutoPickup)) sendBridgeCommand('SHROOMIES_AUTO', { value: true, radiusTiles: 3.5, globalClaim: false, energyBudget: shroomiesEnergyBudget, targets: shroomiesSelectedTargets() });
        if (shroomiesMasterEnabled) sendBridgeCommand('SHROOMIES_RADAR', { targets: shroomiesSelectedTargets() });
      }
    });

    const cbShroomMaster = panel.querySelector('#bs-shroomies-master');
    const applyShroomiesMaster = (notifyBridge = false) => {
      shroomiesAutoEnabled = false; // the master only arms the trigger; nothing auto-starts
      if (cbShroomAutoPickup) cbShroomAutoPickup.disabled = false;
      if (sliderRadius) sliderRadius.disabled = false;
      if (energyStopInput) energyStopInput.disabled = false;
      if (targetList) targetList.querySelectorAll('input').forEach((r) => { r.disabled = false; });
      paintFeatureCard(panel, 'bs-feat-card-mushroom', 'bs-feat-shroomies-badge', shroomiesMasterEnabled);
      const btn = panel.querySelector('#bs-btn-forage-run');
      if (btn) btn.disabled = !shroomiesMasterEnabled;
      if (notifyBridge && !shroomiesMasterEnabled) sendBridgeCommand('SHROOMIES_AUTO', { value: false });
      if (notifyBridge && !shroomiesMasterEnabled && shroomiesAutoMove) {
        shroomiesAutoMove = false;
        sendBridgeCommand('SHROOMIES_AUTO_MOVE', { value: false });
        syncRadarPillStates(document);
      }
      syncShroomiesRadarLoop();
    };
    if (cbShroomMaster) cbShroomMaster.addEventListener('change', () => {
      if (!featureGate.isUnlocked) {
        cbShroomMaster.checked = shroomiesMasterEnabled;
        showActionNotice('error', 'License required for Foraging!');
        syncLicenseLockoutUI();
        return;
      }
      shroomiesMasterEnabled = cbShroomMaster.checked;
      if (shroomiesMasterEnabled) {
        radarModalHidden = false;
        if (shroomiesAutoPickup) sendBridgeCommand('SHROOMIES_AUTO', { value: true, radiusTiles: 3.5, energyBudget: shroomiesEnergyBudget, globalClaim: false, targets: shroomiesSelectedTargets() });
      }
      applyShroomiesMaster(true);
    });

    const btnForageRun = panel.querySelector('#bs-btn-forage-run');
    if (btnForageRun) btnForageRun.addEventListener('click', () => {
      if (!shroomiesMasterEnabled) {
        showActionNotice('error', 'Turn on the Foraging master switch first');
        return;
      }
      if (!featureGate.isUnlocked) {
        showActionNotice('error', 'License required for Foraging!');
        syncLicenseLockoutUI();
        return;
      }
      sendBridgeCommand('SHROOMIES_PICK', {
        radiusTiles: shroomiesRadiusTiles,
        globalClaim: shroomiesGlobalClaim,
        energyBudget: shroomiesEnergyBudget,
        targets: shroomiesSelectedTargets()
      });
      shroomiesStatusText = `Collecting until ${shroomiesEnergyBudget} energy is spent…`;
      const statusEl = panel.querySelector('#bs-shroomies-status');
      if (statusEl) statusEl.textContent = shroomiesStatusText;
    });
    applyShroomiesMaster();
  }

  // The field survey the bridge sends: keeps the seed picker and the plot line current.
  function applyFarmSurveyState(state) {
    if (state && state.seeds) {
      farmSeeds = state.seeds;
      if (!farmSeeds.some((s) => s.id === farmSeedId)) farmSeedId = farmSeeds[0]?.id ?? null;
      const sel = hudContainer?.querySelector('#bs-farm-seed');
      if (sel) {
        sel.innerHTML = farmSeedOptions();
        if (farmSeedId) sel.value = farmSeedId;
      }
    }
    const plot = hudContainer?.querySelector('#bs-farm-plot');
    if (plot) {
      plot.textContent = !state
        ? 'No field here — stand on your plot'
        : `Plot: ${state.cells} squares · ripe ${state.ripe} · thirsty ${state.thirsty} · empty ${state.empty} · untilled ${state.untilled}`;
    }
  }

  function wireFarmSection(panel) {
    const farmActionBtns = {
      tend: panel.querySelector('#bs-btn-farm-tend'),
      harvest: panel.querySelector('#bs-btn-farm-harvest')
    };
    const farmActionLabels = { tend: 'Till, Plant & Water', harvest: 'Harvest' };
    const farmActionKeys = Object.keys(farmActionBtns);
    const setFarmActions = (busy, busyKey) => {
      farmActionKeys.forEach((key) => {
        const b = farmActionBtns[key];
        if (!b) return;
        b.disabled = !farmMasterEnabled || busy;
        b.textContent = busy && key === busyKey ? 'Working...' : farmActionLabels[key];
        b.setAttribute('aria-busy', busy && key === busyKey ? 'true' : 'false');
      });
    };
    const selFarmSeed = panel.querySelector('#bs-farm-seed');
    const farmEnergyInput = panel.querySelector('#bs-farm-energy');
    const cbFarmMaster = panel.querySelector('#bs-farm-master');

    const applyFarmMaster = () => {
      setFarmActions(false);
      paintFeatureCard(panel, 'bs-feat-card-farm', 'bs-feat-farm-badge', farmMasterEnabled);
    };

    if (cbFarmMaster) cbFarmMaster.addEventListener('change', () => {
      if (!featureGate.isUnlocked) {
        cbFarmMaster.checked = farmMasterEnabled;
        showActionNotice('error', 'License required for Farm Helper!');
        syncLicenseLockoutUI();
        return;
      }
      farmMasterEnabled = cbFarmMaster.checked;
      applyFarmMaster();
      if (farmMasterEnabled) sendBridgeCommand('FARM_STATE');
    });

    if (selFarmSeed) selFarmSeed.addEventListener('change', () => {
      farmSeedId = selFarmSeed.value || null;
      saveFeatureHelperSettings();
    });

    if (farmEnergyInput) farmEnergyInput.addEventListener('change', () => {
      const n = parseInt(farmEnergyInput.value, 10);
      farmEnergyBudget = Number.isFinite(n) && n >= 0 ? Math.min(n, 100) : 20;
      farmEnergyInput.value = String(farmEnergyBudget);
      saveFeatureHelperSettings();
    });

    farmActionKeys.forEach((key) => {
      const b = farmActionBtns[key];
      if (!b) return;
      b.addEventListener('click', () => {
        if (!farmMasterEnabled) return;
        setFarmActions(true, key);
        const st = panel.querySelector('#bs-farm-status');
        if (st) st.textContent = `Reading the field... (${farmActionLabels[key].toLowerCase()})`;
        sendBridgeCommand('FARM_PASS', { seedId: farmSeedId, mode: key, energyBudget: farmEnergyBudget });
      });
    });

    applyFarmMaster();
    if (panel.dataset.farmSurveyed !== '1') {
      panel.dataset.farmSurveyed = '1';
      sendBridgeCommand('FARM_STATE');
    }
  }

  function wireMiningSection(panel) {
    const cbMaster = panel.querySelector('#bs-mine-master');
    const radiusBox = panel.querySelector('#bs-mine-radius-box');
    const radiusInput = panel.querySelector('#bs-mine-slider-radius');
    const radiusValue = panel.querySelector('#bs-mine-val-radius');
    const energyInput = panel.querySelector('#bs-mine-energy');
    const statusEl = panel.querySelector('#bs-mine-status');
    const pickaxeEl = panel.querySelector('#bs-mine-pickaxe');
    const targetList = panel.querySelector('#bs-mine-target-list');

    const setStatus = (text) => {
      mineStatusText = text;
      if (statusEl) statusEl.textContent = text;
    };

    const autoPayload = () => ({
      value: true,
      targets: mineSelectedTargets(),
      radiusTiles: mineRadiusTiles,
      energyBudget: mineEnergyBudget,
      globalClaim: mineGlobalMining
    });

    const syncMineRadius = () => {
      if (radiusBox) radiusBox.hidden = mineGlobalMining;
    };

    const applyMineMaster = (notifyBridge = false) => {
      mineAutoEnabled = false; // the master only arms the trigger; nothing auto-starts
      syncMineRadius();
      paintFeatureCard(panel, 'bs-feat-card-mining', 'bs-feat-mine-badge', mineMasterEnabled);
      const btn = panel.querySelector('#bs-btn-mine-run');
      if (btn) btn.disabled = !mineMasterEnabled;
      if (notifyBridge && !mineMasterEnabled) sendBridgeCommand('MINE_AUTO', { value: false });
    };

    if (cbMaster) cbMaster.addEventListener('change', () => {
      if (!featureGate.isUnlocked) {
        cbMaster.checked = mineMasterEnabled;
        showActionNotice('error', 'License required for Mining!');
        syncLicenseLockoutUI();
        return;
      }
      if (!mineSelectedTargets().length) {
        cbMaster.checked = mineMasterEnabled;
        showActionNotice('error', 'Tick at least one mining target first');
        return;
      }
      mineMasterEnabled = cbMaster.checked;
      applyMineMaster(true);
      if (mineMasterEnabled) sendBridgeCommand('MINE_STATE');
    });

    const btnMineRun = panel.querySelector('#bs-btn-mine-run');
    if (btnMineRun) btnMineRun.addEventListener('click', () => {
      if (!mineMasterEnabled) {
        showActionNotice('error', 'Turn on the Mining master switch first');
        return;
      }
      if (!featureGate.isUnlocked) {
        showActionNotice('error', 'License required for Mining!');
        syncLicenseLockoutUI();
        return;
      }
      if (!mineSelectedTargets().length) {
        showActionNotice('error', 'Tick at least one mining target first');
        return;
      }
      sendBridgeCommand('MINE_PASS', autoPayload());
      mineStatusText = `Breaking rocks until ${mineEnergyBudget} energy is spent…`;
      const statusEl = panel.querySelector('#bs-mine-status');
      if (statusEl) statusEl.textContent = mineStatusText;
    });

    if (radiusInput) {
      const paintRadius = () => {
        mineRadiusTiles = Math.max(2, Math.min(12, parseInt(radiusInput.value, 10) || 6));
        if (radiusValue) radiusValue.textContent = `${mineRadiusTiles} tiles`;
      };
      radiusInput.addEventListener('input', paintRadius);
      radiusInput.addEventListener('change', () => {
        paintRadius();
        saveFeatureHelperSettings();
        if (mineAutoEnabled) sendBridgeCommand('MINE_AUTO', autoPayload());
      });
    }

    if (energyInput) energyInput.addEventListener('change', () => {
      const n = parseInt(energyInput.value, 10);
      mineEnergyBudget = Number.isFinite(n) && n >= 0 ? Math.min(n, 100) : 20;
      energyInput.value = String(mineEnergyBudget);
      saveFeatureHelperSettings();
      if (mineAutoEnabled) sendBridgeCommand('MINE_AUTO', autoPayload());
    });

    const globalInput = panel.querySelector('#bs-mine-global');
    if (globalInput) globalInput.addEventListener('change', () => {
      mineGlobalMining = globalInput.checked;
      syncMineRadius();
      saveFeatureHelperSettings();
      if (mineAutoEnabled) sendBridgeCommand('MINE_AUTO', autoPayload());
    });

    const targetsBox = panel.querySelector('#bs-mine-targets');
    if (targetsBox) {
      targetsBox.addEventListener('click', (e) => {
        const toggle = e.target?.closest?.('#bs-mine-target-toggle');
        if (!toggle) return;
        e.preventDefault();
        e.stopPropagation();
        mineTargetsOpen = !mineTargetsOpen;
        const menu = panel.querySelector('#bs-mine-target-list');
        if (menu) menu.hidden = !mineTargetsOpen;
        targetsBox.classList.toggle('is-open', mineTargetsOpen);
        toggle.setAttribute('aria-expanded', mineTargetsOpen ? 'true' : 'false');
      });
      targetsBox.addEventListener('change', (e) => {
        if (e.target?.type !== 'checkbox') return;
        const id = e.target.value;
        const cur = mineSelectedTargets();
        const next = e.target.checked ? [...new Set([...cur, id])] : cur.filter((t) => t !== id);
        mineTargets = next;
        saveFeatureHelperSettings();
        renderMineTargetList(panel);
        if (mineAutoEnabled && next.length) sendBridgeCommand('MINE_AUTO', autoPayload());
      });
    }

    if (pickaxeEl) pickaxeEl.textContent = minePickaxeText();
    renderMineTargetList(panel);
    applyMineMaster();
    if (panel.dataset.mineSurveyed !== '1') {
      panel.dataset.mineSurveyed = '1';
      sendBridgeCommand('MINE_STATE');
    }
  }


  // 3. DAILY TASKS & SOLVERS TAB
  function renderTasksTab() {
    const panel = hudContainer?.querySelector('#bs-panel-tasks');
    if (!panel) return;

    const board = currentDailyBoard;
    let tasksHtml = '';
    if (!board || !Array.isArray(board.tasks) || board.tasks.length === 0) {
      tasksHtml = '<div class="bs-task-empty">Connecting to Town Hall daily board...</div>';
    } else {
      tasksHtml = board.tasks.map((task) => {
        const starsCount = Math.max(1, Math.min(3, Number(task.stars) || 1));
        const starStr = '★'.repeat(starsCount) + '☆'.repeat(3 - starsCount);
        const percent = Math.round((task.progressRatio ?? 0) * 100);
        const doneClass = task.done ? 'is-done' : '';
        const toolBadge = task.toolNeeded ? (
          task.hasTool
            ? `<span class='bs-tag bs-tool-ready'>${task.toolNeeded.replace('tool:', '')} ready</span>`
            : `<span class='bs-tag bs-tool-missing'>Missing ${task.toolNeeded.replace('tool:', '')}</span>`
        ) : '';
        const recipeBadge = task.recipeTip ? (
          `<span class='bs-tag bs-recipe-tip'>${task.recipeTip.recipeName} (${task.recipeTip.portionsPossible}x ready)</span>`
        ) : '';

        let actionBtnHtml = '';
        if (!task.done && task.actionPlan) {
          if (task.actionPlan.canExecute) {
            actionBtnHtml = `
              <div class='bs-task-action-row'>
                <button type='button' class='bs-quick-action-btn' data-action='${task.actionPlan.actionType}' data-task='${task.id}' data-portions='${task.actionPlan.portionsNeeded || 1}' data-recipe='${task.actionPlan.recipeName || 'Grilled Fish'}' data-count='${task.actionPlan.countNeeded || 1}'>
                  ${task.actionPlan.buttonLabel} <span class='bs-btn-fp' style='opacity:.75;font-size:.9em'>+${task.fpReward ?? 800} FP</span>
                </button>
              </div>
            `;
          } else if (task.actionPlan.disabledReason) {
            actionBtnHtml = `
              <div class='bs-task-action-row'>
                <button type='button' class='bs-quick-action-btn disabled' disabled title='${task.actionPlan.disabledReason}'>
                  ${task.actionPlan.buttonLabel} <span class='bs-btn-fp' style='opacity:.75;font-size:.9em'>+${task.fpReward ?? 800} FP</span>
                </button>
              </div>
            `;
          }
        }

        return `
          <div class='bs-task-item ${doneClass}'>
            <div class='bs-task-item-top'>
              <span class='bs-task-stars' title='${(task.tier || 'easy').toUpperCase()}'>${starStr} <span class='bs-task-fp'>+${task.fpReward ?? 800} FP</span></span>
              <span class='bs-task-status'>${task.done ? '✔ DONE' : `${task.current ?? 0}/${task.goal ?? 1}`}</span>
            </div>
            <div class='bs-task-desc'>${task.text || task.id}</div>
            <div class='bs-task-bar-bg'>
              <div class='bs-task-bar-fill' style='width: ${percent}%;'></div>
            </div>
            <div class='bs-task-tags'>
              <span class='bs-tag bs-zone-tag'>${task.zoneHint || 'Valley'}</span>
              ${toolBadge}
              ${recipeBadge}
            </div>
            ${actionBtnHtml}
          </div>
        `;
      }).join('');
    }

    let bonusHtml = '';
    if (board && board.bonusClaimable) {
      bonusHtml = `
        <div class='bs-bonus-card'>
          <div class='bs-bonus-title'>All 6 Tasks Done! Choose Daily Bonus:</div>
          <div class='bs-bonus-actions'>
            <button type='button' class='bs-bonus-btn bs-seeds-btn' id='bs-tab-claim-seeds'>10 Premium Seeds</button>
            <button type='button' class='bs-bonus-btn bs-gold-btn' id='bs-tab-claim-gold'>5,000 Gold</button>
          </div>
        </div>
      `;
    } else if (board && board.bonusClaimed) {
      bonusHtml = `
        <div class='bs-bonus-card claimed'>
          <span>Daily Bonus claimed for today!</span>
        </div>
      `;
    } else {
      bonusHtml = `
        <div class='bs-bonus-card pending'>
          <span>Complete all 6 tasks to unlock 10 Seeds or 5,000 Gold</span>
        </div>
      `;
    }

    panel.innerHTML = `
      <div class='bs-task-summary-card'>
        <div class='bs-task-summary-row'>
          <span>UTC Midnight Reset</span>
          <span>${board ? board.resetCountdownFormatted : '--:--'}</span>
        </div>
        <div class='bs-task-summary-row'>
          <span>Task rewards:</span>
          <span><b>${board ? (board.totalFpEarned ?? 0).toLocaleString() : 0}</b> / 8,100 FP</span>
        </div>
        <div class='bs-task-bar-bg'>
          <div class='bs-task-bar-fill' style='width: ${board ? Math.min(100, Math.round(((board.totalFpEarned ?? 0) / 8100) * 100)) : 0}%;'></div><div class='bs-task-summary-row'><span>Total gain today:</span><span id='bs-task-fp-today' title='FP total gain this day'><b>0</b> FP</span></div><div class='bs-task-summary-row'><span>Gain this session:</span><span id='bs-task-fp-session' title='FP received since the page loaded (every FP the game paid you, summed)'><b>0</b> FP</span></div>
        </div>
        <div class='bs-fp-breakdown' id='bs-fp-breakdown'></div>
      </div>

      <div class='bs-task-footer'>${bonusHtml}</div>
      <div class='bs-task-list'>${tasksHtml}</div>
    `;

    panel.querySelectorAll('.bs-quick-action-btn:not(.disabled)').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        const taskId = btn.dataset.task;
        btn.disabled = true;
        btn.textContent = 'Executing...';
        if (action === 'COOK' || action === 'COOK_BATCH') {
          const recipe = btn.dataset.recipe;
          const portions = parseInt(btn.dataset.portions, 10) || 1;
          sendBridgeCommand('EXECUTE_QUICK_COOK', { recipe, portions, count: portions, taskId });
        } else if (action === 'ORDER' || action === 'DELIVER_ORDER') {
          const count = parseInt(btn.dataset.count, 10) || 1;
          sendBridgeCommand('EXECUTE_QUICK_ORDER', { count, taskId });
        } else if (action === 'SYNC_FISHING') {
          toggleFishing(true);
        }
      });
    });

    const btnSeeds = panel.querySelector('#bs-tab-claim-seeds');
    if (btnSeeds) btnSeeds.addEventListener('click', () => sendBridgeCommand('CLAIM_DAILY_BONUS', { pick: 'seeds' }));

    const btnGold = panel.querySelector('#bs-tab-claim-gold');
    if (btnGold) btnGold.addEventListener('click', () => sendBridgeCommand('CLAIM_DAILY_BONUS', { pick: 'gold' }));
  }

  // 3.5 GENERAL STORE ORDERS TAB
  function renderOrdersTab() {
    const panel = hudContainer?.querySelector('#bs-panel-orders');
    if (!panel) return;

    const data = storeOrdersState;
    const summary = data?.summary;
    const orders = filterOrders(data?.orders || [], ordersFilter);

    let ordersListHtml = '';
    if (!data) {
      ordersListHtml = '<div class="bs-task-empty">Connecting to Odette\'s General Store orders board...</div>';
    } else if (!Array.isArray(data.orders) || data.orders.length === 0) {
      ordersListHtml = '<div class="bs-task-empty">No active General Store orders found. Odette will post new orders at reset.</div>';
    } else if (orders.length === 0) {
      ordersListHtml = `<div class="bs-task-empty">No orders matching "${ordersFilter}" filter.</div>`;
    } else {
      ordersListHtml = orders.map((order) => {
        const isDone = order.isDone;
        const isReady = order.isReady;
        const percent = Math.min(100, Math.max(0, Math.round(((order.carriedCount ?? 0) / (order.countRequired ?? 1)) * 100)));
        const chestCount = Math.max(0, Number(order.chestCount) || 0);
        const chestText = chestCount > 0 ? ` · ${chestCount} in chests` : '';
        const statusText = isDone ? '✔ DONE' : (isReady ? 'READY' : `${order.carriedCount ?? 0}/${order.countRequired ?? 1}${chestText}`);

        const source = order.sourceInfo || {};
        const rainBadge = source.rainAffinity ? '<span class="bs-tag bs-tag-rain" title="Rain boosts bite/spawn rate">Rain Boost</span>' : '';

        let deliverBtnHtml = '';
        if (!isDone) {
          if (isReady) {
            deliverBtnHtml = `
              <button type="button" class="bs-quick-action-btn bs-btn-deliver-order" data-order-id="${order.id}">
                Deliver Order
              </button>
            `;
          } else {
            deliverBtnHtml = `
              <button type="button" class="bs-quick-action-btn disabled" disabled title="Insufficient inventory: ${order.carriedCount}/${order.countRequired}${chestText}">
                Missing Stock (${Math.max(0, order.countRequired - order.allocatedCount)} left)
              </button>
            `;
          }
        }

        return `
          <div class="bs-task-item bs-order-item ${isDone ? 'is-done' : ''} ${isReady ? 'is-ready' : ''}">
            <div class="bs-task-item-top bs-order-item-top">
              <span class="bs-task-stars">
                <span class="bs-task-fp">+${order.rewardFp} FP</span>
                <span class="bs-order-gold">+${order.rewardGold}g</span>
              </span>
              <span class="bs-task-status ${isDone ? 'status-done' : (isReady ? 'status-ready' : '')}">
                ${statusText}
              </span>
            </div>

            <div class="bs-task-desc bs-order-item-title">
              <b>${order.itemName}</b>
              <span class="bs-order-count">x${order.countRequired}</span>
            </div>

            <div class="bs-task-bar-bg">
              <div class="bs-task-bar-fill ${isReady ? 'is-ready' : ''}" style="width: ${percent}%;"></div>
            </div>

            <div class="bs-task-tags bs-order-source-row">
              <span class="bs-tag bs-zone-tag">${source.location || 'Bloomshire'}</span>
              <span class="bs-tag bs-tag-tool bs-source-category">${source.category || 'GENERAL'}</span>
              ${rainBadge}
              ${source.detail ? `<span class="bs-tag bs-tag-tip bs-order-hint">${source.detail}</span>` : ''}
            </div>

            ${deliverBtnHtml ? `<div class="bs-task-action-row">${deliverBtnHtml}</div>` : ''}
          </div>
        `;
      }).join('');
    }

    const readyCount = summary?.readyCount || 0;
    const totalOrders = summary?.totalOrders || 0;
    const claimableGold = summary?.claimableGold || 0;
    const claimableFp = summary?.claimableFp || 0;

    panel.innerHTML = `
      <div class="bs-task-summary-card bs-orders-summary-card">
        <div class="bs-task-summary-row">
          <span>Odette's Orders Board</span>
          <span><b>${readyCount}</b> of ${totalOrders} Ready</span>
        </div>
        <div class="bs-task-summary-row">
          <span>Claimable Rewards:</span>
          <span><b>+${claimableFp} FP</b> &bull; <b>${claimableGold.toLocaleString()} Gold</b></span>
        </div>
        <div class="bs-task-bar-bg">
          <div class="bs-task-bar-fill" style="width: ${totalOrders > 0 ? Math.min(100, Math.round((readyCount / totalOrders) * 100)) : 0}%;"></div>
        </div>
        <div class="bs-orders-batch-row">
          <button type="button" class="bs-quick-action-btn ${readyCount > 0 ? '' : 'disabled'}" id="bs-btn-deliver-all-orders" ${readyCount > 0 ? '' : 'disabled'}>
            Fulfill All Ready (${readyCount})
          </button>
        </div>
      </div>

      <!-- Filter Chips -->
      <div class="bs-filter-row">
        <button type="button" class="bs-filter-chip ${ordersFilter === 'all' ? 'active' : ''}" data-filter="all">All (${totalOrders})</button>
        <button type="button" class="bs-filter-chip ${ordersFilter === 'ready' ? 'active' : ''}" data-filter="ready">Ready (${readyCount})</button>
        <button type="button" class="bs-filter-chip ${ordersFilter === 'missing' ? 'active' : ''}" data-filter="missing">Missing (${Math.max(0, (summary?.pendingCount || 0) - readyCount)})</button>
      </div>

      <div class="bs-orders-list">
        ${ordersListHtml}
      </div>
    `;

    // Filter chip listeners
    panel.querySelectorAll('.bs-filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        ordersFilter = chip.dataset.filter || 'all';
        renderOrdersTab();
      });
    });

    // Batch deliver listener
    const btnDeliverAll = panel.querySelector('#bs-btn-deliver-all-orders');
    if (btnDeliverAll && readyCount > 0) {
      btnDeliverAll.addEventListener('click', () => {
        btnDeliverAll.disabled = true;
        btnDeliverAll.textContent = 'Delivering...';
        sendBridgeCommand('DELIVER_ALL_READY_ORDERS');
      });
    }

    // Individual deliver listener
    panel.querySelectorAll('.bs-btn-deliver-order').forEach((btn) => {
      btn.addEventListener('click', () => {
        const orderId = btn.dataset.orderId;
        if (!orderId) return;
        btn.disabled = true;
        btn.textContent = 'Delivering...';
        sendBridgeCommand('DELIVER_STORE_ORDER', { orderId });
      });
    });
  }

  // 4. BOSSES HELPER TAB
  function renderBossesTab() {
    const panel = hudContainer?.querySelector('#bs-panel-bosses');
    if (!panel) return;

    const list = Array.isArray(bossesState) && bossesState.length > 0
      ? bossesState
      : [
          {
            kind: 'storm_slime_king',
            name: 'Storm Slime King',
            place: 'The Storm Hollow',
            region: 'Whisperwood',
            weaponWeakness: 'staff',
            weaponImmunity: 'blade',
            tip: 'Blades do it no harm, so bring a staff. Strike and step back.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'goblin_warchief',
            name: 'Goblin Warchief',
            place: 'The Goblin Camp',
            region: 'Whisperwood',
            weaponWeakness: 'blade',
            weaponImmunity: 'arrow',
            tip: 'His shield takes every arrow. Close in with a blade.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'orc_warlord',
            name: 'Orc Warlord',
            place: "The Warlord's Camp",
            region: 'Stonepeak',
            weaponWeakness: 'bow',
            weaponImmunity: 'blade',
            tip: 'His shield takes every blade. Keep distance with bow.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'boss_crystal_golem',
            name: 'Great Crystal Golem',
            place: "The Delvers' Court",
            region: 'Stonepeak',
            weaponWeakness: 'blade',
            weaponImmunity: 'staff',
            tip: 'Crystal turns magic aside, use blade. Watch 3rd hit leap.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'bone_spider',
            name: 'Bone Spider',
            place: 'The Gloom, the red deep',
            region: 'Stonepeak',
            weaponWeakness: 'blade',
            weaponImmunity: 'arrow',
            tip: 'Arrows pass through bones. Fight up close with blade.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'vault_queen',
            name: 'Vault Queen',
            place: "The Sunken Vault",
            region: 'Stonepeak',
            weaponWeakness: 'staff',
            weaponImmunity: 'blade',
            tip: 'Shell turns blade. Staff hurts her most. Beware poison.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'boss_frost_golem',
            name: 'Frost Golem',
            place: 'The failing frost',
            region: 'Frosthaven',
            weaponWeakness: 'staff',
            weaponImmunity: 'arrow',
            tip: 'Arrows glance off ice. Staff hurts most. Leaps 2nd hit.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          },
          {
            kind: 'lich',
            name: 'Arch-Lich',
            place: 'The Necropolis',
            region: 'The Barrowmire',
            weaponWeakness: 'bow',
            weaponImmunity: 'staff',
            tip: 'Magic does him no harm. Use bow, avoid soulfire.',
            icon: '',
            isReady: true,
            cooldownFormatted: 'READY',
            chestsClaimedToday: 0
          }
        ];

    const readyCount = list.filter((b) => b.isReady).length;
    const totalCount = list.length;

    const cardsHtml = list.map((b) => {
      const isReady = Boolean(b.isReady);
      const cdText = isReady ? 'READY' : (b.cooldownFormatted || 'Respawning...');
      const weaponWeaknessLabel = b.weaponWeakness === 'staff' ? 'Staff' : (b.weaponWeakness === 'bow' ? 'Bow' : 'Blade');
      const weaponImmunityLabel = b.weaponImmunity === 'staff' ? 'Staff' : (b.weaponImmunity === 'blade' ? 'Blade' : (b.weaponImmunity === 'arrow' ? 'Bow' : b.weaponImmunity));
      const claimedChests = Number(b.chestsClaimedToday) || 0;
      const maxChests = Number(b.chestsMaxPerDay) || 2;
      const chestClass = claimedChests >= maxChests ? 'claimed-full' : (claimedChests > 0 ? 'claimed-partial' : 'claimed-none');
      const chestText = `${claimedChests} / ${maxChests} Chests Claimed`;

      const customPos = bossCustomPositions[b.kind];
      const isCustom = Boolean(customPos && typeof customPos.x === 'number');
      const targetX = isCustom ? customPos.x : (b.perimeterX ?? b.x ?? 0);
      const targetY = isCustom ? customPos.y : (b.perimeterY ?? b.y ?? 0);

      const sharePercent = typeof b.shareReady === 'number' ? Math.round(b.shareReady * 100) : (isReady ? 100 : 0);
      const goldPreview = b.lootPreview?.goldRange ? `${b.lootPreview.goldRange[0].toLocaleString()}–${b.lootPreview.goldRange[1].toLocaleString()}g` : '1,200–2,000g';
      const fpPreview = b.lootPreview?.fpDropRange ? `${b.lootPreview.fpDropRange[0].toLocaleString()}–${b.lootPreview.fpDropRange[1].toLocaleString()}` : '1,100–1,300';
      const seedsPreview = b.lootPreview?.guaranteedSeeds ?? 3;

      return `
        <div class="bs-boss-card" data-boss-kind="${b.kind}">
          <div class="bs-boss-card-header">
            <div class="bs-boss-title-row">
              <span class="bs-boss-icon">${b.icon || ''}</span>
              <div class="bs-boss-meta">
                <span class="bs-boss-name">${b.name}</span>
                <span class="bs-boss-location">${b.place}, ${b.region}</span>
              </div>
            </div>
            <span class="bs-boss-badge ${isReady ? 'ready' : 'is-cooldown'}">${cdText}</span>
          </div>

          ${!isReady ? `
            <div class="bs-boss-cooldown-bar-wrap" title="Respawn Cooldown: ${cdText} (${sharePercent}% elapsed of 120m)">
              <div class="bs-boss-cooldown-bar-fill" style="width: ${sharePercent}%;"></div>
            </div>
          ` : ''}

          <div class="bs-boss-tactics">
            <div class="bs-boss-tags">
              <span class="bs-weapon-tag weakness" title="Vulnerable to this weapon type">Weakness: <b>${weaponWeaknessLabel}</b></span>
              ${b.weaponImmunity ? `<span class="bs-weapon-tag immunity" title="Immune / blocks this attack type">Resists: <b>${weaponImmunityLabel}</b></span>` : ''}
              <span class="bs-boss-chest-tag ${chestClass}">${chestText}</span>
            </div>
            <div class="bs-boss-loot-row">
              <span class="bs-boss-loot-tag fp" title="Flat FP: Dropped on kill, bypasses daily labor soft cap!">${fpPreview} Flat FP</span>
              <span class="bs-boss-loot-tag seeds" title="Guaranteed seed drops">${seedsPreview} Seeds</span>
              <span class="bs-boss-loot-tag gold" title="Gold range">${goldPreview}</span>
            </div>
            ${b.tip ? `<div class="bs-boss-tip"><i>${b.tip}</i></div>` : ''}
          </div>

          <div class="bs-boss-pos-row">
            <span class="bs-boss-coord-badge ${isCustom ? 'custom' : 'default'}" title="${isCustom ? 'Custom tactical arena coordinates' : 'Default perimeter coordinates'}">
              (${targetX}, ${targetY}) <i>${isCustom ? 'Custom' : 'Default'}</i>
            </span>
            <div class="bs-boss-pos-btns">
              <button type="button" class="bs-btn-set-spot" data-boss-kind="${b.kind}" title="Save current standing position as arena spot">Set Spot</button>
              ${isCustom ? `<button type="button" class="bs-btn-reset-spot" data-boss-kind="${b.kind}" title="Reset to default coordinates">↺ Reset</button>` : ''}
            </div>
          </div>

          <div class="bs-boss-actions">
            <button type="button" class="bs-quick-action-btn bs-btn-move-boss" data-boss-kind="${b.kind}">
              Move to Arena
            </button>
          </div>
        </div>
      `;
    }).join('');

    panel.innerHTML = `
      <div class="bs-bosses-wrap">
        <div class="bs-tab-hero">
          <div class="bs-tab-hero-left">
            <span class="bs-tab-hero-icon"></span>
            <div>
              <div class="bs-tab-hero-title">World Bosses & Arena Nav</div>
              <div class="bs-tab-hero-sub">Ready to fight: <b class="text-teal">${readyCount} / ${totalCount}</b> bosses</div>
            </div>
          </div>
          <div class="bs-tab-hero-right">
            <button type="button" class="bs-action-btn-sm" id="bs-btn-refresh-bosses" title="Refresh Boss Timers">Refresh</button>
          </div>
        </div>

        <div class="bs-freeze-grid">
          <div class="bs-godmode-banner">
            <div class="bs-godmode-info">
              <div>
                <div class="bs-godmode-title">Freeze Boss</div>
                <div class="bs-godmode-desc">Locks boss position & attacks (client/solo maps)</div>
              </div>
            </div>
            <label class="bs-switch" title="Toggle Freeze Boss">
              <input type="checkbox" id="bs-toggle-freeze-boss" ${isFreezeBossActive ? 'checked' : ''}>
              <span class="bs-slider"></span>
            </label>
          </div>

          <div class="bs-godmode-banner">
            <div class="bs-godmode-info">
              <div>
                <div class="bs-godmode-title">Freeze Summoned Mobs</div>
                <div class="bs-godmode-desc">Locks boss-summoned adds in place</div>
              </div>
            </div>
            <label class="bs-switch" title="Toggle Freeze Summoned Mobs">
              <input type="checkbox" id="bs-toggle-freeze-summons" ${isFreezeSummonsActive ? 'checked' : ''}>
              <span class="bs-slider"></span>
            </label>
          </div>
        </div>

        <div class="bs-bosses-grid">
          ${cardsHtml}
        </div>
      </div>
    `;

    const btnRefresh = panel.querySelector('#bs-btn-refresh-bosses');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        btnRefresh.textContent = 'Refreshing...';
        sendBridgeCommand('REFRESH_BOSS_TIMERS');
      });
    }

    const toggleFreezeBoss = panel.querySelector('#bs-toggle-freeze-boss');
    if (toggleFreezeBoss) {
      toggleFreezeBoss.addEventListener('change', (e) => {
        e.stopPropagation();
        isFreezeBossActive = Boolean(e.target.checked);
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ freezeBossEnabled: isFreezeBossActive });
        }
        sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
        showActionNotice('info', isFreezeBossActive ? 'Freeze Boss: ON' : 'Freeze Boss: OFF');
      });
    }

    const toggleFreezeSummons = panel.querySelector('#bs-toggle-freeze-summons');
    if (toggleFreezeSummons) {
      toggleFreezeSummons.addEventListener('change', (e) => {
        e.stopPropagation();
        isFreezeSummonsActive = Boolean(e.target.checked);
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          chrome.storage.local.set({ freezeSummonsEnabled: isFreezeSummonsActive });
        }
        sendBridgeCommand('SYNC_COMBAT_FREEZE', { freezeBoss: isFreezeBossActive, freezeSummons: isFreezeSummonsActive, freezeAll: isFreezeAllActive });
        showActionNotice('info', isFreezeSummonsActive ? 'Freeze Summoned Mobs: ON' : 'Freeze Summoned Mobs: OFF');
      });
    }

    panel.querySelectorAll('.bs-btn-move-boss').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bossKind = btn.dataset.bossKind;
        if (!bossKind) return;
        if (!featureGate.canBossTeleport) {
          showActionNotice('error', 'License required for Boss Navigation!');
          syncLicenseLockoutUI();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Pathing...';
        showActionNotice('success', `Navigating to ${bossKind} arena...`);
        sendBridgeCommand('NAVIGATE_TO_BOSS', { bossKind });
      });
    });

    hudContainer.querySelectorAll('#bs-btn-move-quest:not([data-bs-quest-bound])').forEach((btn) => {
      btn.dataset.bsQuestBound = '1';
      btn.addEventListener('click', () => {
        if (!featureGate.canBossTeleport) {
          showActionNotice('error', 'License required for Quest Teleport!');
          syncLicenseLockoutUI();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Pathing...';
        showActionNotice('success', 'Navigating to your tracked quest...');
        sendBridgeCommand('NAVIGATE_TO_QUEST', {});
      });
    });

    panel.querySelectorAll('.bs-btn-set-spot').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bossKind = btn.dataset.bossKind;
        if (!bossKind) return;
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Boss Spots!');
          syncLicenseLockoutUI();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Saving...';
        showActionNotice('info', 'Capturing current standing coordinates...');
        sendBridgeCommand('SET_BOSS_POSITION', { bossKind, captureLive: true });
      });
    });

    panel.querySelectorAll('.bs-btn-reset-spot').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bossKind = btn.dataset.bossKind;
        if (!bossKind) return;
        if (!featureGate.isUnlocked) {
          showActionNotice('error', 'License required for Boss Spots!');
          syncLicenseLockoutUI();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Resetting...';
        sendBridgeCommand('RESET_BOSS_POSITION', { bossKind });
      });
    });
  }

  // 5. IN-GAME SETTINGS TAB
  function renderSettingsTab() {
    const panel = hudContainer?.querySelector('#bs-panel-settings');
    if (!panel) return;

    const op = Math.round((hudPreferences.opacity ?? 0.95) * 100);
    const sc = Math.round((hudPreferences.scale ?? 1.0) * 100);

    panel.innerHTML = `
      <div class='bs-settings-group'>
        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>HUD Window Opacity</span>
            <b id='bs-set-opacity-val'>${op}%</b>
          </div>
          <input type='range' id='bs-set-opacity' min='50' max='100' step='5' value='${op}' class='bs-range-slider'>
        </div>

        <div class='bs-setting-slider-box'>
          <div class='bs-slider-header'>
            <span>HUD Window Scale</span>
            <b id='bs-set-scale-val'>${sc}%</b>
          </div>
          <input type='range' id='bs-set-scale' min='80' max='120' step='5' value='${sc}' class='bs-range-slider'>
        </div>

        <div class='bs-setting-dock-box'>
          <div class='bs-setting-name'>Snap Dock Anchor</div>
          <div class='bs-dock-btn-row'>
            <button type='button' class='bs-btn-dock' data-dock='top-right'>Top Right</button>
            <button type='button' class='bs-btn-dock' data-dock='top-left'>Top Left</button>
            <button type='button' class='bs-btn-dock' data-dock='bottom-right'>Bottom Right</button>
            <button type='button' class='bs-btn-dock' data-dock='bottom-left'>Bottom Left</button>
          </div>
        </div>

        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Invulnerable / God Mode</div>
            <div class='bs-setting-desc'>Damage-through soft godmode; never faints</div>
          </div>
          <label class='bs-switch' title="Toggle God Mode Invulnerability">
            <input type='checkbox' id='bs-set-godmode' ${isGodModeActive ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>

        <div class='bs-setting-subcard'>
          <div class='bs-setting-row'>
            <div>
              <div class='bs-setting-name'>Trigger HP Range</div>
              <div class='bs-setting-desc'>Random lowest / trigger HP (rerolls when HP rises above it)</div>
            </div>
            <div class='bs-num-pair'>
              <input type='number' id='bs-set-god-trig-min' class='bs-num-input' min='1' max='999' value='${softGodConfig.triggerMin}' title='Trigger HP Min'>
              <span class='bs-num-sep'>–</span>
              <input type='number' id='bs-set-god-trig-max' class='bs-num-input' min='1' max='999' value='${softGodConfig.triggerMax}' title='Trigger HP Max'>
            </div>
          </div>

          <div class='bs-setting-row'>
            <div>
              <div class='bs-setting-name'>Auto Restore HP</div>
              <div class='bs-setting-desc'>Restore random HP amount once trigger HP is hit</div>
            </div>
            <label class='bs-switch' title="Toggle Auto Restore HP">
              <input type='checkbox' id='bs-set-god-autorestore' ${softGodConfig.autoRestoreEnabled ? 'checked' : ''}>
              <span class='bs-slider'></span>
            </label>
          </div>

          <div class='bs-setting-row'>
            <div>
              <div class='bs-setting-name'>Auto Restore Range</div>
              <div class='bs-setting-desc'>Random HP restored (Min – Max)</div>
            </div>
            <div class='bs-num-pair'>
              <input type='number' id='bs-set-god-rest-min' class='bs-num-input' min='1' max='999' value='${softGodConfig.restoreMin}' title='Restore HP Min'>
              <span class='bs-num-sep'>–</span>
              <input type='number' id='bs-set-god-rest-max' class='bs-num-input' min='1' max='999' value='${softGodConfig.restoreMax}' title='Restore HP Max'>
            </div>
          </div>
        </div>

        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Show Celebration Toasts</div>
            <div class='bs-setting-desc'>Popups on fishing quota and task completions</div>
          </div>
          <label class='bs-switch'>
            <input type='checkbox' id='bs-set-toasts' ${hudPreferences.showCelebrationToasts !== false ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>

        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Start In Expanded Mode</div>
            <div class='bs-setting-desc'>Open dashboard automatically on load</div>
          </div>
          <label class='bs-switch'>
            <input type='checkbox' id='bs-set-def-expanded' ${hudPreferences.defaultExpanded ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>

        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Auto-Skip Dialogs</div>
            <div class='bs-setting-desc'>Automatically hurry cutscenes and advance NPC dialogues</div>
          </div>
          <label class='bs-switch' title="Toggle Auto-Skip Dialogs">
            <input type='checkbox' id='bs-set-skip-dialogs' ${isAutoSkipDialogsActive ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>

        <div class='bs-setting-row'>
          <div>
            <div class='bs-setting-name'>Vacuum Fallen Stars</div>
            <div class='bs-setting-desc'>Auto-collect meteor shower fallen stars for gold</div>
          </div>
          <label class='bs-switch' title="Toggle Vacuum Fallen Stars">
            <input type='checkbox' id='bs-set-vacuum-stars' ${isVacuumFallenStarsActive ? 'checked' : ''}>
            <span class='bs-slider'></span>
          </label>
        </div>

        <div class='bs-setting-dock-box'>
          <div class='bs-setting-name'>Persistent Settings</div>
          <div class='bs-setting-desc'>Save all HUD, combat, fishing, farm, mine, shroomies & boss settings</div>
          <button type='button' class='bs-btn-dock' id='bs-btn-save-settings'>Save Settings</button>
        </div>

        <div class='bs-setting-dock-box'>
          <div class='bs-setting-name'>Extension Updates (v${extensionUpdateState.currentVersion})</div>
          <div class='bs-setting-desc'>${extensionUpdateState.available ? `Update v${extensionUpdateState.latestVersion} ready to download` : 'Check for new releases from your server'}</div>
          <div class='bs-dock-btn-row'>
            <button type='button' class='bs-btn-dock' id='bs-btn-check-updates'>Check Updates</button>
            <button type='button' class='bs-btn-dock' id='bs-btn-download-update' ${extensionUpdateState.available ? '' : 'disabled'}>${extensionUpdateState.available ? `Download v${extensionUpdateState.latestVersion}` : 'Up to Date'}</button>
          </div>
        </div>

        <div class='bs-hotkey-guide'>
          <div class='bs-hotkey-row'><span>Toggle Full Floating HUD:</span> <b>~ / F10</b></div>
          <div class='bs-hotkey-row'><span>Jump to Both (Tasks & Orders):</span> <b>F9</b></div>
          <div class='bs-hotkey-row'><span>Minimize to Pill:</span> <b>Escape</b></div>
        </div>

        <div class='bs-license-settings-group'>
          <div class='bs-setting-name' style='margin-bottom:6px;'>License & Subscription</div>
          <div class='bs-license-status-card'>
            <div class='bs-license-status-row'>
              <span>Status:</span>
              <span class='bs-license-badge ${featureGate.isUnlocked ? 'is-active' : (featureGate.status === 'EXPIRED' ? 'is-expired' : 'is-warning')}' id='bs-license-badge-status'>${featureGate.status}</span>
            </div>
            <div class='bs-license-status-row'>
              <span>Plan:</span>
              <b id='bs-license-plan-text'>${(licenseSession?.plan || 'None').toUpperCase()} Pass</b>
            </div>
            <div class='bs-license-status-row'>
              <span>Remaining:</span>
              <b class='bs-license-countdown-val ${featureGate.isExpiringSoon ? 'is-warning' : ''}' id='bs-license-countdown-val'>${featureGate.countdownText}</b>
            </div>
            <div class='bs-license-status-row'>
              <span>Device ID:</span>
              <span class='bs-license-hwid-code' id='bs-license-hwid-display' title='Bound Device HWID'>${deviceHwid ? deviceHwid.slice(0, 8) + '...' : 'Unknown'}</span>
            </div>
            <div class='bs-license-actions-row'>
              <button type='button' class='bs-license-deactivate-btn' id='bs-btn-deactivate-license' ${!licenseSession ? 'disabled' : ''}>Deactivate / Transfer</button>
              <a href='https://gumroad.com' target='_blank' rel='noopener noreferrer' class='bs-license-renew-link'>Renew Pass ↗</a>
            </div>
          </div>
        </div>
      </div>
    `;

    const sliderOp = panel.querySelector('#bs-set-opacity');
    const valOp = panel.querySelector('#bs-set-opacity-val');
    if (sliderOp && valOp) {
      sliderOp.addEventListener('input', () => {
        valOp.textContent = `${sliderOp.value}%`;
        hudPreferences.opacity = parseInt(sliderOp.value, 10) / 100;
        applyHudCustomization();
      });
      sliderOp.addEventListener('change', saveHudPreferences);
    }

    const sliderSc = panel.querySelector('#bs-set-scale');
    const valSc = panel.querySelector('#bs-set-scale-val');
    if (sliderSc && valSc) {
      sliderSc.addEventListener('input', () => {
        valSc.textContent = `${sliderSc.value}%`;
        hudPreferences.scale = parseInt(sliderSc.value, 10) / 100;
        applyHudCustomization();
      });
      sliderSc.addEventListener('change', saveHudPreferences);
    }

    const cbGodMode = panel.querySelector('#bs-set-godmode');
    if (cbGodMode) cbGodMode.addEventListener('change', () => {
      onGodModeToggled(cbGodMode.checked);
    });

    const inpTrigMin = panel.querySelector('#bs-set-god-trig-min');
    const inpTrigMax = panel.querySelector('#bs-set-god-trig-max');
    const cbAutoRestore = panel.querySelector('#bs-set-god-autorestore');
    const inpRestMin = panel.querySelector('#bs-set-god-rest-min');
    const inpRestMax = panel.querySelector('#bs-set-god-rest-max');

    const syncSoftGodInputs = () => {
      softGodConfig = normalizeSoftGodConfig({
        triggerMin: inpTrigMin?.value,
        triggerMax: inpTrigMax?.value,
        autoRestoreEnabled: cbAutoRestore?.checked,
        restoreMin: inpRestMin?.value,
        restoreMax: inpRestMax?.value
      });
      if (inpTrigMin) inpTrigMin.value = String(softGodConfig.triggerMin);
      if (inpTrigMax) inpTrigMax.value = String(softGodConfig.triggerMax);
      if (inpRestMin) inpRestMin.value = String(softGodConfig.restoreMin);
      if (inpRestMax) inpRestMax.value = String(softGodConfig.restoreMax);
      persistAndSyncSoftGodConfig();
    };

    if (inpTrigMin) inpTrigMin.addEventListener('change', syncSoftGodInputs);
    if (inpTrigMax) inpTrigMax.addEventListener('change', syncSoftGodInputs);
    if (cbAutoRestore) cbAutoRestore.addEventListener('change', syncSoftGodInputs);
    if (inpRestMin) inpRestMin.addEventListener('change', syncSoftGodInputs);
    if (inpRestMax) inpRestMax.addEventListener('change', syncSoftGodInputs);

    const cbToasts = panel.querySelector('#bs-set-toasts');
    if (cbToasts) cbToasts.addEventListener('change', () => {
      hudPreferences.showCelebrationToasts = cbToasts.checked;
      saveHudPreferences();
    });

    const cbDefExp = panel.querySelector('#bs-set-def-expanded');
    if (cbDefExp) cbDefExp.addEventListener('change', () => {
      hudPreferences.defaultExpanded = cbDefExp.checked;
      saveHudPreferences();
    });

    const cbSkipDialogs = panel.querySelector('#bs-set-skip-dialogs');
    if (cbSkipDialogs) cbSkipDialogs.addEventListener('change', () => {
      isAutoSkipDialogsActive = Boolean(cbSkipDialogs.checked);
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ autoSkipDialogsEnabled: isAutoSkipDialogsActive });
      }
      sendBridgeCommand('SYNC_AUTO_SKIP_DIALOGS', { enabled: isAutoSkipDialogsActive });
      showActionNotice('info', `Auto-Skip Dialogs ${isAutoSkipDialogsActive ? 'enabled' : 'disabled'}.`);
    });

    const cbVacuumStars = panel.querySelector('#bs-set-vacuum-stars');
    if (cbVacuumStars) cbVacuumStars.addEventListener('change', () => {
      isVacuumFallenStarsActive = Boolean(cbVacuumStars.checked);
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ vacuumFallenStarsEnabled: isVacuumFallenStarsActive });
      }
      sendBridgeCommand('SYNC_VACUUM_FALLEN_STARS', { enabled: isVacuumFallenStarsActive });
      showActionNotice('info', `Vacuum Fallen Stars ${isVacuumFallenStarsActive ? 'enabled' : 'disabled'}.`);
    });

    const btnSaveSettings = panel.querySelector('#bs-btn-save-settings');
    if (btnSaveSettings) {
      btnSaveSettings.addEventListener('click', () => {
        saveAllSettingsToStorage();
      });
    }

    const btnCheckUpdates = panel.querySelector('#bs-btn-check-updates');
    if (btnCheckUpdates) {
      btnCheckUpdates.addEventListener('click', () => {
        checkForExtensionUpdate({ manual: true });
      });
    }

    const btnDownloadUpdate = panel.querySelector('#bs-btn-download-update');
    if (btnDownloadUpdate) {
      btnDownloadUpdate.addEventListener('click', () => {
        triggerExtensionDownload(extensionUpdateState.downloadUrl, extensionUpdateState.latestVersion);
      });
    }

    const btnDeactivate = panel.querySelector('#bs-btn-deactivate-license');
    if (btnDeactivate) {
      btnDeactivate.addEventListener('click', (e) => {
        e.stopPropagation();
        deactivateLicenseKey();
      });
    }

    panel.querySelectorAll('.bs-btn-dock[data-dock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dock = btn.dataset.dock;
        if (dock) snapHudToAnchor(dock);
      });
    });
  }

  function snapHudToAnchor(anchor) {
    if (!hudContainer) return;
    const { width: w, height: h } = getScaledHudDimensions();
    let target = { x: 18, y: 18 };

    if (anchor === 'top-right') {
      target = { x: window.innerWidth - w - 18, y: 18 };
    } else if (anchor === 'top-left') {
      target = { x: 18, y: 18 };
    } else if (anchor === 'bottom-right') {
      target = { x: window.innerWidth - w - 18, y: window.innerHeight - h - 18 };
    } else if (anchor === 'bottom-left') {
      target = { x: 18, y: window.innerHeight - h - 18 };
    }

    const clamped = clampViewportPosition(
      target,
      { width: w, height: h },
      { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
    );
    hudContainer.style.left = `${clamped.x}px`;
    hudContainer.style.top = `${clamped.y}px`;
    hudPreferences.savedPosition = clamped;
    saveHudPreferences();
  }

  // ==========================================
  // FLOATING PILL FP READOUT (idle / running / capped / error)
  // ==========================================

  // ==========================================
  // FP CLOUD LEDGER (Workers KV, one key per game day)
  // The day stamp is the game's own daily reset stamp, so the server total starts
  // from zero exactly when the daily tasks reset. It survives closing the game.
  // ==========================================

  const FP_CLOUD_MIN_PUSH_MS = 30000;
  const FP_GAIN_VISIBLE_MS = 120000;
  const FP_CLOUD_RETRY_BACKOFFS_MS = [30000, 120000, 600000];
  let fpCloud = { day: null, total: 0, lastGain: 0, fetched: false, fetching: false, lastPushAt: 0, lastPushedTotal: 0, synced: false, failed: false, fetchAttempts: 0, nextRetryAt: 0, hardStop: false };
  let fpDailyLogs = {};
  let fpGainEvent = { value: 0, at: 0, seq: 0, label: '' };
  let fpGainHideTimer = null;

  function bumpFpGainEvent(gained, seq = 0, label = '') {
    const g = Math.max(0, Number(gained) || 0);
    if (g <= 0) return;
    const s = Math.max(0, Math.floor(Number(seq) || 0));
    if (s > 0) {
      if (s !== fpGainEvent.seq) {
        fpGainEvent = { value: g, at: Date.now(), seq: s, label: String(label || '') };
      }
      return;
    }
    if (g !== fpGainEvent.value) {
      fpGainEvent = { value: g, at: Date.now(), seq: 0, label: String(label || '') };
    }
  }

  function fpGainVisibleNow() {
    return fpGainEvent.value > 0 && Date.now() - fpGainEvent.at < FP_GAIN_VISIBLE_MS ? fpGainEvent.value : 0;
  }

  function fpCloudAvailable() {
    return Boolean(featureGate?.isUnlocked && licenseSession?.licenseKey && deviceHwid);
  }

  function fpCloudTotal(localTotal) {
    return Math.max(Math.max(0, Number(localTotal) || 0), fpCloud.total);
  }

  function fpCloudLastGain(localLastGain) {
    const local = Math.max(0, Number(localLastGain) || 0);
    return local > 0 ? local : Math.max(0, Number(fpCloud.lastGain) || 0);
  }

  function resetFpCloud(day) {
    fpCloud = { day, total: 0, lastGain: 0, fetched: false, fetching: false, lastPushAt: 0, lastPushedTotal: 0, synced: false, failed: false, fetchAttempts: 0, nextRetryAt: 0, hardStop: false };
    fpGainEvent = { value: 0, at: 0, seq: 0, label: '' };
    if (fpGainHideTimer) { clearTimeout(fpGainHideTimer); fpGainHideTimer = null; }
  }

  function scheduleFpCloudBackoff(status = 0) {
    fpCloud.failed = true;
    if (status === 401 || status === 403 || status === 404) {
      fpCloud.hardStop = true;
      return;
    }
    const idx = Math.min(fpCloud.fetchAttempts, FP_CLOUD_RETRY_BACKOFFS_MS.length - 1);
    fpCloud.fetchAttempts += 1;
    if (fpCloud.fetchAttempts > FP_CLOUD_RETRY_BACKOFFS_MS.length) {
      fpCloud.hardStop = true;
      return;
    }
    fpCloud.nextRetryAt = Date.now() + FP_CLOUD_RETRY_BACKOFFS_MS[idx];
  }

  function recordLocalFpEntry(day, total, lastGain, label = '') {
    if (!day) return;
    const prev = fpDailyLogs[day] && typeof fpDailyLogs[day] === 'object'
      ? fpDailyLogs[day]
      : { day, total: 0, lastGain: 0, updatedAt: null, logs: [] };
    const nextTotal = Math.max(Math.max(0, Number(prev.total) || 0), Math.max(0, Number(total) || 0));
    const nextGain = Math.max(0, Number(lastGain) || 0);
    const logs = Array.isArray(prev.logs) ? [...prev.logs] : [];
    if (nextTotal > (Number(prev.total) || 0)) {
      logs.push({
        ts: new Date().toISOString(),
        total: nextTotal,
        lastGain: nextGain,
        label: String(label || '')
      });
      if (logs.length > 500) logs.splice(0, logs.length - 500);
    }
    fpDailyLogs[day] = {
      day,
      total: nextTotal,
      lastGain: nextGain > 0 ? nextGain : (Number(prev.lastGain) || 0),
      updatedAt: new Date().toISOString(),
      logs
    };
    const dayKeys = Object.keys(fpDailyLogs).sort();
    while (dayKeys.length > 14) {
      delete fpDailyLogs[dayKeys.shift()];
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ fpDailyLogs });
    }
  }

  async function fpCloudFetch(day) {
    if (!fpCloudAvailable() || !day || fpCloud.fetching || fpCloud.hardStop) return;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      fpCloud.fetching = true;
      chrome.storage.local.get(['fpDailyLogs'], (res) => {
        try {
          if (res && res.fpDailyLogs && typeof res.fpDailyLogs === 'object') {
            fpDailyLogs = res.fpDailyLogs;
          }
          const entry = fpDailyLogs[day];
          if (fpCloud.day === day) {
            fpCloud.fetched = true;
            fpCloud.failed = false;
            if (entry) {
              fpCloud.total = Math.max(fpCloud.total, Math.max(0, Number(entry.total) || 0));
              fpCloud.lastGain = Math.max(fpCloud.lastGain, Math.max(0, Number(entry.lastGain) || 0));
              updatePillFpReadout();
            }
          }
        } finally {
          fpCloud.fetching = false;
        }
      });
      return;
    }
    if (Date.now() < fpCloud.nextRetryAt) return;
    fpCloud.fetching = true;
    try {
      const params = new URLSearchParams({ day, licenseKey: licenseSession.licenseKey, hwid: deviceHwid });
      const reqPath = `/api/fp?${params.toString()}`;
      const { resp } = typeof fetchApiWithFailover === 'function'
        ? await fetchApiWithFailover(reqPath)
        : { resp: await fetch(`${sanitizeEndpoint(licenseApiEndpoint)}${reqPath}`) };
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok && fpCloud.day === day) {
        fpCloud.fetched = true;
        fpCloud.failed = false;
        fpCloud.fetchAttempts = 0;
        fpCloud.nextRetryAt = 0;
        fpCloud.total = Math.max(fpCloud.total, Math.max(0, Number(data.total) || 0));
        fpCloud.lastGain = Math.max(fpCloud.lastGain, Math.max(0, Number(data.lastGain) || 0));
        updatePillFpReadout();
      } else {
        scheduleFpCloudBackoff(resp.status);
      }
    } catch (_) {
      scheduleFpCloudBackoff(0);
    } finally {
      fpCloud.fetching = false;
    }
  }

  async function fpCloudPush(day, total, lastGain, label = '') {
    if (!fpCloudAvailable() || !day || fpCloud.hardStop) return false;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      recordLocalFpEntry(day, total, lastGain, label);
      fpCloud.failed = false;
      fpCloud.synced = true;
      fpCloud.fetched = true;
      return true;
    }
    try {
      const reqInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: licenseSession.licenseKey, hwid: deviceHwid, day, total, lastGain }),
        keepalive: true
      };
      const { resp } = typeof fetchApiWithFailover === 'function'
        ? await fetchApiWithFailover('/api/fp/sync', reqInit)
        : { resp: await fetch(`${sanitizeEndpoint(licenseApiEndpoint)}/api/fp/sync`, reqInit) };
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        scheduleFpCloudBackoff(resp.status);
        return false;
      }
      fpCloud.failed = false;
      fpCloud.synced = true;
      fpCloud.fetched = true;
      fpCloud.fetchAttempts = 0;
      fpCloud.nextRetryAt = 0;
      if (fpCloud.day === day) {
        fpCloud.total = Math.max(fpCloud.total, Math.max(0, Number(data.total) || 0));
        fpCloud.lastGain = Math.max(0, Number(data.lastGain) || 0);
      }
      return true;
    } catch (_) {
      scheduleFpCloudBackoff(0);
      return false;
    }
  }

  // Called on every telemetry tick: adopt the saved total for a new game day, then
  // log locally and sync only when the total grew.
  function observeFp(day, localTotal, lastGain, seq = 0, label = '') {
    if (!day) return;
    if (fpCloud.day !== day) {
      resetFpCloud(day);
    }
    if (!fpCloud.fetched && !fpCloud.fetching && !fpCloud.hardStop && Date.now() >= fpCloud.nextRetryAt) fpCloudFetch(day);
    const total = Math.max(0, Number(localTotal) || 0);
    if (total <= fpCloud.total) return;
    fpCloud.total = total;
    const latest = Math.max(0, Number(lastGain) || 0);
    if (latest > 0) fpCloud.lastGain = latest;
    bumpFpGainEvent(fpCloud.lastGain, seq, label);
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      recordLocalFpEntry(day, total, fpCloud.lastGain, label);
    }
    if (Date.now() - fpCloud.lastPushAt < FP_CLOUD_MIN_PUSH_MS) return;
    fpCloud.lastPushAt = Date.now();
    fpCloud.lastPushedTotal = total;
    fpCloudPush(day, total, fpCloud.lastGain, label).then((ok) => {
      if (ok) updatePillFpReadout();
    });
  }

  window.addEventListener('pagehide', () => {
    const t = lastPillTelemetry;
    if (!t || !t.fpFarmedDay || !fpCloudAvailable()) return;
    const localTotal = typeof t.realFpToday === 'number' ? t.realFpToday : (t.fpFarmedToday || 0) + (t.fpPrizeToday || 0);
    const total = fpCloudTotal(localTotal);
    const rawLast = typeof t.realLastGain === 'number' ? t.realLastGain : Math.max(t.fpLastGain || 0, t.fpPrizeLastGain || 0);
    if (total > fpCloud.lastPushedTotal) {
      fpCloud.lastPushedTotal = total;
      fpCloudPush(t.fpFarmedDay, total, fpCloudLastGain(rawLast));
    }
  });

  function escapeFpText(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function renderFpBreakdown(el, telemetry) {
    if (!el) return;
    const byAction = telemetry?.fpByAction && typeof telemetry.fpByAction === 'object' ? telemetry.fpByAction : {};
    const entries = Object.entries(byAction)
      .filter(([, info]) => (Number(info?.total) || 0) > 0)
      .sort((a, b) => (Number(b[1]?.total) || 0) - (Number(a[1]?.total) || 0));
    if (entries.length === 0) {
      el.innerHTML = `<div class='bs-fp-breakdown-empty'>All FP drops (farming, fishing, mining, chests, orders, daily, bosses, dungeon, arena, events) appear here as you earn them.</div>`;
      return;
    }
    const chipsHtml = entries.map(([label, info]) => {
      const amt = Math.round(Number(info.total) || 0).toLocaleString('en-US');
      const cnt = Number(info.count) || 0;
      const last = Math.round(Number(info.lastAmount) || 0).toLocaleString('en-US');
      const safeLabel = escapeFpText(label);
      return `<div class='bs-fp-action-chip' title='${safeLabel}: ${cnt} drop${cnt === 1 ? '' : 's'} · last +${last} FP'><span>${safeLabel}</span><b>+${amt}</b></div>`;
    }).join('');
    const recent = Array.isArray(telemetry?.fpRecentDrops) ? telemetry.fpRecentDrops.slice(0, 4) : [];
    const recentHtml = recent.length > 0
      ? `<div class='bs-fp-recent-list'>${recent.map((r) => `<span class='bs-fp-recent-item'>+${Math.round(Number(r.amount) || 0).toLocaleString('en-US')} ${escapeFpText(r.label || 'Other')}</span>`).join('')}</div>`
      : '';
    el.innerHTML = `<div class='bs-fp-breakdown-title'>FP drops by action</div><div class='bs-fp-breakdown-grid'>${chipsHtml}</div>${recentHtml}`;
  }

  function ensureRadarModal() {
    if (radarModalEl && document.body.contains(radarModalEl)) return radarModalEl;
    const el = document.createElement('div');
    el.id = 'bs-forage-radar-modal';
    el.className = 'bs-radar-standalone';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Forage Radar');
    el.style.display = 'none';
    el.innerHTML = `
      <div class='bs-radar-modal-head' id='bs-radar-modal-drag'>
        <span>Forage Radar</span>
        <div class='bs-radar-modal-actions'>
          <span class='bs-radar-pill' id='bs-radar-autopick-pill'>Auto-Pick</span><span class='bs-radar-pill' id='bs-radar-automove-pill' role='button' tabindex='0' title='Walk to the nearest selected forage, pick it, then the next one'>Auto-Move</span>
          <button type='button' class='bs-radar-modal-close' id='bs-radar-modal-close' title='Hide Radar'>×</button>
        </div>
      </div>
      <div class='bs-radar-modal-body' id='bs-radar-modal-body'>
        <div class='bs-radar-empty'>Scanning map...</div>
      </div>
      <div class='bs-radar-modal-foot' id='bs-radar-modal-foot'>Ready — walk within 3.5 tiles</div>
    `;
    document.body.appendChild(el);
    const closeBtn = el.querySelector('#bs-radar-modal-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        radarModalHidden = true;
        el.style.display = 'none';
      });
    }
    const autoPill = el.querySelector('#bs-radar-autopick-pill');
    if (autoPill) {
      autoPill.addEventListener('click', (e) => {
        e.stopPropagation();
        shroomiesAutoPickup = !shroomiesAutoPickup;
        autoPill.classList.toggle('is-on', shroomiesAutoPickup);
        const cardCb = hudContainer?.querySelector('#bs-shroomies-autopickup');
        if (cardCb) cardCb.checked = shroomiesAutoPickup;
        if (shroomiesMasterEnabled) {
          sendBridgeCommand('SHROOMIES_AUTO', { value: shroomiesAutoPickup, radiusTiles: 3.5, energyBudget: shroomiesEnergyBudget, globalClaim: false, targets: shroomiesSelectedTargets() });
        }
      });
    }
    const autoMovePill = el.querySelector('#bs-radar-automove-pill');
    const toggleAutoMove = (e) => {
      if (e) e.stopPropagation();
      if (!shroomiesMasterEnabled) {
        showActionNotice('error', 'Turn on the Foraging master switch first');
        return;
      }
      shroomiesAutoMove = !shroomiesAutoMove;
      autoMovePill.classList.toggle('is-on', shroomiesAutoMove);
      sendBridgeCommand('SHROOMIES_AUTO_MOVE', { value: shroomiesAutoMove, targets: shroomiesSelectedTargets(), radiusTiles: 3.5, energyBudget: shroomiesEnergyBudget });
      showActionNotice('info', shroomiesAutoMove ? 'Auto-move on — nearest selected forage first' : 'Auto-move off');
    };
    if (autoMovePill) {
      autoMovePill.addEventListener('click', toggleAutoMove);
      autoMovePill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggleAutoMove(e); });
    }
    const modalBodyClick = el.querySelector('#bs-radar-modal-body');
    if (modalBodyClick) {
      modalBodyClick.addEventListener('click', (e) => {
        const row = e.target.closest('.bs-radar-row[data-x][data-y]');
        if (!row) return;
        e.stopPropagation();
        const tx = Number(row.dataset.x);
        const ty = Number(row.dataset.y);
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          sendBridgeCommand('SHROOMIES_TP_SPOT', { x: tx, y: ty, targets: shroomiesSelectedTargets() });
        }
      });
    }
    const head = el.querySelector('#bs-radar-modal-drag');
    if (head) {
      let dragging = false, startX = 0, startY = 0, origLeft = 0, origTop = 0;
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, .bs-radar-pill')) return;
        dragging = true;
        const rect = el.getBoundingClientRect();
        origLeft = rect.left;
        origTop = rect.top;
        startX = e.clientX;
        startY = e.clientY;
        el.style.right = 'auto';
        el.style.transform = 'none';
        el.style.left = origLeft + 'px';
        el.style.top = origTop + 'px';
        head.setPointerCapture?.(e.pointerId);
      });
      head.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        el.style.left = Math.max(8, Math.min(window.innerWidth - 100, origLeft + (e.clientX - startX))) + 'px';
        el.style.top = Math.max(8, Math.min(window.innerHeight - 60, origTop + (e.clientY - startY))) + 'px';
      });
      head.addEventListener('pointerup', () => { dragging = false; });
      head.addEventListener('pointercancel', () => { dragging = false; });
    }
    radarModalEl = el;
    return el;
  }

  function syncRadarPillStates(root) {
    const autoPill = root.querySelector('#bs-radar-autopick-pill');
    if (autoPill) autoPill.classList.toggle('is-on', shroomiesAutoPickup);
    const autoMovePill = root.querySelector('#bs-radar-automove-pill');
    if (autoMovePill) autoMovePill.classList.toggle('is-on', shroomiesAutoMove && shroomiesMasterEnabled);
  }

  function syncShroomiesRadarLoop() {
    if (shroomiesRadarIntervalId) {
      clearInterval(shroomiesRadarIntervalId);
      shroomiesRadarIntervalId = null;
    }
    const modal = ensureRadarModal();
    syncRadarPillStates(modal);
    const autoPill = modal.querySelector('#bs-radar-autopick-pill');
    if (autoPill) autoPill.classList.toggle('is-on', shroomiesAutoPickup);
    if (!shroomiesMasterEnabled) {
      modal.style.display = 'none';
      return;
    }
    if (!radarModalHidden) modal.style.display = 'block';
    const poll = () => {
      if (!shroomiesMasterEnabled) return;
      sendBridgeCommand('SHROOMIES_RADAR', { targets: shroomiesSelectedTargets() });
      if (shroomiesAutoMove) sendBridgeCommand('SHROOMIES_AUTO_MOVE', { value: true, targets: shroomiesSelectedTargets(), radiusTiles: 3.5, energyBudget: shroomiesEnergyBudget });
    };
    poll();
    shroomiesRadarIntervalId = setInterval(poll, 1000);
  }

  function renderShroomiesRadar(radar) {
    const modalEl = ensureRadarModal();
    const modalBody = modalEl.querySelector('#bs-radar-modal-body');
    const modalFoot = modalEl.querySelector('#bs-radar-modal-foot');
    syncRadarPillStates(modalEl);
    const autoPill = modalEl.querySelector('#bs-radar-autopick-pill');
    if (autoPill) autoPill.classList.toggle('is-on', shroomiesAutoPickup);
    modalEl.style.display = (shroomiesMasterEnabled && !radarModalHidden) ? 'block' : 'none';
    if (!radar || !modalBody) return;
    const nearest = Array.isArray(radar.nearest) ? radar.nearest : [];
    if (!nearest.length) {
      modalBody.innerHTML = `<div class='bs-radar-empty'>No matching targets on this map</div>`;
      if (modalFoot) modalFoot.textContent = '0 targets on current map';
      return;
    }
    const maxTiles = Math.max(15, ...nearest.map((s) => Number(s.distTiles) || 0));
    const scale = 88 / maxTiles;
    const reachR = Math.min(88, Math.max(6, 3.5 * scale)).toFixed(1);
    const dots = nearest.map((s) => {
      const tx = (Number(s.dx) || 0) / 16;
      const ty = (Number(s.dy) || 0) / 16;
      const cx = Math.max(-92, Math.min(92, tx * scale)).toFixed(1);
      const cy = Math.max(-92, Math.min(92, ty * scale)).toFixed(1);
      const color = s.inRange ? '#4fd1a5' : (s.type === 'bag' ? '#f472b6' : (s.type === 'bug' ? '#60a5fa' : '#fbbf24'));
      const r = s.inRange ? '4.5' : '3.5';
      return `<circle cx='${cx}' cy='${cy}' r='${r}' fill='${color}'><title>${escapeFpText(s.label)} (${s.distTiles}t ${s.dir})</title></circle>`;
    }).join('');
    const svg = `<svg class='bs-radar-map' viewBox='-100 -100 200 200' aria-label='Foraging Radar Map'>
      <circle cx='0' cy='0' r='92' fill='rgba(11,19,48,0.65)' stroke='rgba(255,255,255,0.14)' stroke-width='1.5'/>
      <circle cx='0' cy='0' r='46' fill='none' stroke='rgba(255,255,255,0.08)' stroke-width='1' stroke-dasharray='3 3'/>
      <circle cx='0' cy='0' r='${reachR}' fill='rgba(79,209,165,0.08)' stroke='rgba(79,209,165,0.55)' stroke-width='1.2' stroke-dasharray='3 2'/>
      <line x1='-92' y1='0' x2='92' y2='0' stroke='rgba(255,255,255,0.07)' stroke-width='1'/>
      <line x1='0' y1='-92' x2='0' y2='92' stroke='rgba(255,255,255,0.07)' stroke-width='1'/>
      ${dots}
      <circle cx='0' cy='0' r='3.5' fill='#ffffff'/>
    </svg>`;
    const list = nearest.slice(0, 5).map((s) => {
      const cls = s.inRange ? 'bs-radar-row in-range' : 'bs-radar-row';
      const tag = s.inRange ? 'IN RANGE' : `${s.distTiles}t ${s.dir}`;
      return `<div class='${cls}' data-x='${Number(s.x) || 0}' data-y='${Number(s.y) || 0}' title='Click to teleport to ${escapeFpText(s.label)}'><span>${escapeFpText(s.label)}</span><b>${tag}</b></div>`;
    }).join('');
    modalBody.innerHTML = `<div class='bs-radar-wrap'>${svg}<div class='bs-radar-list'>${list}</div></div>`;
    if (modalFoot) {
      const inR = Number(radar.inRangeCount) || 0;
      modalFoot.textContent = `${radar.total || nearest.length} target${(radar.total || nearest.length) === 1 ? '' : 's'} · ${inR} in range`;
    }
  }

  function updatePillFpReadout() {
    const pill = hudContainer?.querySelector('#bs-pill-fp');
    if (!pill) return;
    let state = 'idle';
    if (!featureGate.isUnlocked || lastSafetyReason) state = 'error';
    else if (fishingActive) state = 'running';
    else if (lastPillTelemetry && (Number(lastPillTelemetry.fpEarnedToday) || 0) > PILL_FP_SOFT_CAP) state = 'capped';
    pill.dataset.state = state;

    const localDailyTotal = lastPillTelemetry
      ? (typeof lastPillTelemetry.realFpToday === 'number'
        ? lastPillTelemetry.realFpToday
        : (lastPillTelemetry.fpFarmedToday || 0) + (lastPillTelemetry.fpPrizeToday || 0))
      : 0;
    const rawLastGain = lastPillTelemetry
      ? (typeof lastPillTelemetry.realLastGain === 'number'
        ? lastPillTelemetry.realLastGain
        : Math.max(lastPillTelemetry.fpLastGain || 0, lastPillTelemetry.fpPrizeLastGain || 0))
      : 0;
    const lastLabel = lastPillTelemetry?.realLastLabel || fpGainEvent.label || '';
    if (lastPillTelemetry) {
      observeFp(lastPillTelemetry.fpFarmedDay || lastPillTelemetry.fpCycleDay, localDailyTotal, rawLastGain, lastPillTelemetry.fpDropSeq || 0, lastLabel);
    }

    const val = hudContainer?.querySelector('#bs-pill-fp-val');
    if (val) {
      if (lastPillTelemetry && lastPillTelemetry.hasHandle === false) {
        val.textContent = 'FP —';
        val.title = 'Game handle not exposed - FP unavailable on this page load';
      } else {
        const total = lastPillTelemetry ? fpCloudTotal(localDailyTotal) : null;
        const effectiveGain = lastPillTelemetry ? fpCloudLastGain(rawLastGain) : 0;
        if (lastPillTelemetry) bumpFpGainEvent(effectiveGain, lastPillTelemetry.fpDropSeq || 0, lastLabel);
        const visibleGain = fpGainVisibleNow();
        const labelSuffix = fpGainEvent.label ? ` · ${fpGainEvent.label}` : '';
        val.textContent = total === null ? 'FP —' : `FP ${total.toLocaleString('en-US')}`;
        val.title = visibleGain > 0
          ? `Total FP earned today · +${visibleGain.toLocaleString('en-US')} last earned${labelSuffix} (shown for 2 min)`
          : 'Total FP earned today';
      }
    }
    const oldBadge = hudContainer?.querySelector('.bs-pill-fp-gain');
    if (oldBadge) oldBadge.remove();
    const gainedNow = fpGainVisibleNow();
    const dailyFpEl = hudContainer?.querySelector('#bs-task-fp-today');
    if (dailyFpEl) {
      const farmedToday = fpCloudTotal(localDailyTotal);
      const lastNow = fpGainVisibleNow();
      const actionTag = fpGainEvent.label ? ` · ${escapeFpText(fpGainEvent.label)}` : '';
      dailyFpEl.innerHTML = `<b>${farmedToday.toLocaleString('en-US')}</b> FP${lastNow > 0 ? ` <small>(+${lastNow.toLocaleString('en-US')} FP)${actionTag}</small>` : ''}`;
      dailyFpEl.title = `FP total gain this day${fpCloud.synced ? ' · synced to your license' : ''}`;
    }
    const breakdownEl = hudContainer?.querySelector('#bs-fp-breakdown');
    if (breakdownEl) renderFpBreakdown(breakdownEl, lastPillTelemetry);
    const sessionFpEl = hudContainer?.querySelector('#bs-task-fp-session');
    if (sessionFpEl && lastPillTelemetry) sessionFpEl.innerHTML = `<b>${Math.round(Number(lastPillTelemetry.sessionFpReceived) || 0).toLocaleString('en-US')}</b> FP`;
    if (fpGainHideTimer) { clearTimeout(fpGainHideTimer); fpGainHideTimer = null; }
    if (gainedNow > 0 && val) {
      fpGainHideTimer = setTimeout(() => { fpGainHideTimer = null; updatePillFpReadout(); }, Math.max(50, FP_GAIN_VISIBLE_MS - (Date.now() - fpGainEvent.at)));
      const badge = document.createElement('span');
      badge.className = 'bs-pill-fp-gain';
      badge.textContent = `+${gainedNow.toLocaleString('en-US')}`;
      badge.title = fpGainEvent.label
        ? `Last FP earned (${fpGainEvent.label}) · disappears after 2 minutes`
        : 'Last FP earned · disappears after 2 minutes';
      val.appendChild(badge);
    }
  }

  // ==========================================
  // PERIODIC TICKS & HOTKEYS
  // ==========================================

  function updatePeriodicTicks() {
    const now = Date.now();
    if (licenseSession) {
      const prevUnlocked = featureGate.isUnlocked;
      featureGate = resolveFeatureGate(licenseSession, now);
      if (prevUnlocked && !featureGate.isUnlocked) {
        if (fishingActive) toggleFishing(false);
        if (isGodModeActive) onGodModeToggled(false);
        syncLicenseLockoutUI();
        showActionNotice('error', featureGate.isClockTampered ? 'Clock tampering detected!' : 'Subscription Expired!');
      } else if (featureGate.isUnlocked) {
        const cdVal = hudContainer?.querySelector('#bs-license-countdown-val');
        if (cdVal) {
          cdVal.textContent = featureGate.countdownText;
          cdVal.classList.toggle('is-warning', Boolean(featureGate.isExpiringSoon));
        }
      }
    }

    updateHUDContent();
  }


  function flashStrikeHUD(msg) {
    const elFishState = hudContainer?.querySelector('#bs-pill-fish-state');
    if (elFishState) {
      elFishState.textContent = msg;
      setTimeout(() => {
        if (elFishState) {
          elFishState.textContent = fishingActive ? 'ON' : 'OFF';
        }
      }, 900);
    }
  }

  function renderQuestButtonState() {
    const btn = hudContainer?.querySelector('#bs-btn-move-quest');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Move to Quest';
    }
  }

  function showActionNotice(type, text) {
    const banner = hudContainer?.querySelector('#bs-hud-notice-banner');
    if (!banner) return;
    banner.className = `bs-hud-notice-banner ${type}`;
    banner.textContent = text;
    banner.style.display = 'block';
    setTimeout(() => {
      if (banner) banner.style.display = 'none';
    }, 4500);
  }

  function showCelebrationToast(msg) {
    if (!hudPreferences.showCelebrationToasts) return;
    let toast = document.getElementById('bloomshire-toast-banner');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'bloomshire-toast-banner';
      toast.className = 'bs-toast-banner';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('visible');
    setTimeout(() => {
      if (toast) toast.classList.remove('visible');
    }, 4500);
  }

  function toggleFloatingHudVisibility(forceShow) {
    if (!hudContainer) return;
    const currentlyHidden = hudContainer.style.display === 'none';
    const show = typeof forceShow === 'boolean' ? forceShow : currentlyHidden;
    hudContainer.style.display = show ? '' : 'none';
  }

  // Global Hotkey Listener
  window.addEventListener('keydown', (e) => {
    const target = e.target;
    const isTyping = target && (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable
    );

    if (e.key === 'F10' || (!isTyping && (e.key === '`' || e.key === '~' || e.code === 'Backquote'))) {
      e.preventDefault();
      e.stopPropagation();
      toggleFloatingHudVisibility(true);
      toggleHudExpansion();
    } else if (e.key === 'F9') {
      e.preventDefault();
      e.stopPropagation();
      toggleFloatingHudVisibility(true);
      openHudTab('both');
    } else if (e.key === 'Escape' && isToolDeckOpen) {
      e.preventDefault();
      toggleHudExpansion(false);
    }
  }, true);

  // MutationObserver for Human Verification
  const safetyObserver = new MutationObserver(() => {
    const checkCard = document.querySelector('.check-card, .emp-card.check-card, div[class*="check-card"]');
    if (checkCard && fishingActive) {
      fishingActive = false;
      fishingSafetyReason = 'HUMAN_CHECK';
      sendBridgeCommand('TOGGLE_ACTIVE', { value: false });
      updateHUDContent();
    }
  });
  safetyObserver.observe(document.documentElement, { childList: true, subtree: true });

})();
