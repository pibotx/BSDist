import {
  getCurrentWeatherStatus,
  getNextShower,
  getForecast,
  formatCountdown,
  formatLocalTime
} from '../lib/weather-core.js';
import { filterOrders } from '../lib/order-core.js';
import {
  normalizeLicenseKey,
  isValidKeyFormat,
  generateHwid,
  resolveFeatureGate,
  formatExpirationCountdown
} from '../lib/license-core.js';

let cachedShift = 0;
let userSettings = {
  notificationsEnabled: true,
  leadTimeMinutes: 5,
  overlayEnabled: true,
};

let licenseSession = null;
let deviceHwid = null;
let featureGate = resolveFeatureGate(null);

const DEFAULT_API_ENDPOINT = 'https://bloomshire-licensing.mlsmurfgaming04.workers.dev';
// Paste your 2nd Cloudflare Free Tier worker URL here once deployed (or store in chrome.storage.local.bs_backup_license_endpoint):
const DEFAULT_BACKUP_API_ENDPOINT = 'https://bloomshire-licensing-backup.mlsmurfgaming01.workers.dev';
let licenseApiEndpoint = DEFAULT_API_ENDPOINT;
let backupLicenseApiEndpoint = DEFAULT_BACKUP_API_ENDPOINT;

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

let fishingSettings = {
  autoCastEnabled: true,
  perfectReelEnabled: true,
  luckyFishSolver: true,
  minEnergyReserve: 10,
  stopOnLowDurability: true,
  syncFishingQuota: true
};

let fishingStats = {
  totalCasts: 0,
  successfulCatches: 0,
  doubleCatches: 0,
  energySpent: 0
};

let isFishingActive = false;

let locationState = {
  ready: false,
  mapId: '',
  mapName: 'Open Bloomshire tab',
  isHomeIsland: false,
  isBloomshire: false,
  homeMapId: 'home_island',
  bloomshireMapId: 'bloomshire',
  isSailing: false,
  sailingTarget: null
};

// Weather DOM Elements
const elGameTime = document.getElementById('game-time');
const elStatusBanner = document.getElementById('current-status-banner');
const elStatusDot = document.getElementById('status-dot');
const elStatusText = document.getElementById('status-text');
const elTimerLabel = document.getElementById('timer-label');
const elCountdownTimer = document.getElementById('countdown-timer');
const elEtaLabel = document.getElementById('eta-label');
const elValDuration = document.getElementById('val-duration');
const elValIntensity = document.getElementById('val-intensity');
const elValDay = document.getElementById('val-day');
const elForecastList = document.getElementById('forecast-list');

// Set Sail DOM Elements
const elSailLocation = document.getElementById('popup-sail-location');
const elBtnSailHome = document.getElementById('btn-popup-sail-home');
const elBtnSailBloomshire = document.getElementById('btn-popup-sail-bloomshire');

// Weather Settings Elements
const elCfgNotify = document.getElementById('cfg-notify-enable');
const elCfgLeadTime = document.getElementById('cfg-lead-time');
const elCfgOverlay = document.getElementById('cfg-overlay-enable');
const elCfgGodMode = document.getElementById('cfg-godmode');

// Fishing DOM Elements
const elFishingMaster = document.getElementById('cfg-fishing-master');
const elStatCatches = document.getElementById('stat-catches');
const elStatDoubles = document.getElementById('stat-doubles');
const elStatCasts = document.getElementById('stat-casts');
const elBtnResetStats = document.getElementById('btn-reset-stats');

const elCfgAutoCast = document.getElementById('cfg-autocast');
const elCfgPerfectReel = document.getElementById('cfg-perfectreel');
const elCfgLuckySolver = document.getElementById('cfg-luckysolver');
const elCfgMinEnergy = document.getElementById('cfg-min-energy');
const elValEnergyReserve = document.getElementById('val-energy-reserve');
const elCfgDurability = document.getElementById('cfg-durability-guard');
const elCfgSyncFishingQuota = document.getElementById('cfg-sync-fishing-quota');

// Daily Tasks DOM Elements
const elTaskReset = document.getElementById('popup-task-reset');
const elFpEarned = document.getElementById('popup-fp-earned');
const elFpFill = document.getElementById('popup-fp-fill');
const elBonusArea = document.getElementById('popup-bonus-area');
const elTaskList = document.getElementById('popup-task-list');

let dailyBoardState = null;

// General Store Orders DOM Elements & State
const elOrdersCount = document.getElementById('popup-orders-count');
const elOrdersRewards = document.getElementById('popup-orders-rewards');
const elOrdersLeaning = document.getElementById('popup-orders-leaning');
const elOrdersWood = document.getElementById('popup-orders-wood');
const elOrdersCapacity = document.getElementById('popup-orders-capacity');
const elOrdersEventBanner = document.getElementById('popup-orders-event-banner');
const elBtnDeliverAllOrders = document.getElementById('btn-popup-deliver-all-orders');
const elBtnRefreshGold = document.getElementById('btn-popup-refresh-gold');
const elBtnRefreshAvyn = document.getElementById('btn-popup-refresh-avyn');
const elOrdersList = document.getElementById('popup-orders-list');

let storeOrdersState = null;
let popupOrdersFilter = 'all';

// Licensing DOM Elements
const elLicenseCard = document.getElementById('popup-license-activation-card');
const elActivatedContent = document.getElementById('popup-activated-content');
const elLicenseSub = document.getElementById('popup-license-sub');
const elLicenseInput = document.getElementById('popup-license-key-input');
const elBtnActivateLicense = document.getElementById('btn-popup-activate-license');
const elLicenseError = document.getElementById('popup-license-error');
const elLicenseHwid = document.getElementById('popup-license-hwid');

// Settings License DOM Elements
const elLicenseBadge = document.getElementById('popup-license-status-badge');
const elLicensePlanName = document.getElementById('popup-license-plan-name');
const elLicenseRemaining = document.getElementById('popup-license-remaining');
const elLicenseHwidCode = document.getElementById('popup-license-hwid-code');
const elBtnDeactivateLicense = document.getElementById('btn-popup-deactivate-license');
const elEndpointInputCard = document.getElementById('popup-license-endpoint-input');
const elEndpointInputSettings = document.getElementById('popup-license-endpoint-settings');

function syncEndpointInputs(val) {
  if (elEndpointInputCard && elEndpointInputCard.value !== val) elEndpointInputCard.value = val;
  if (elEndpointInputSettings && elEndpointInputSettings.value !== val) elEndpointInputSettings.value = val;
}

function handleEndpointChange(newVal) {
  licenseApiEndpoint = sanitizeEndpoint(newVal);
  syncEndpointInputs(licenseApiEndpoint);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.set({ bs_license_endpoint: licenseApiEndpoint });
  }
}

function syncPopupLicenseUI() {
  const isUnlocked = featureGate?.isUnlocked === true;
  if (elLicenseCard) {
    elLicenseCard.style.display = isUnlocked ? 'none' : 'block';
  }
  if (elActivatedContent) {
    elActivatedContent.style.display = isUnlocked ? 'block' : 'none';
  }

  if (!isUnlocked) {
    if (elLicenseSub) {
      if (featureGate?.status === 'EXPIRED') {
        elLicenseSub.textContent = 'Your subscription pass has expired. Enter a new key to renew.';
      } else if (featureGate?.status === 'REVOKED') {
        elLicenseSub.textContent = 'This license key was revoked. Enter a valid key.';
      } else if (featureGate?.isClockTampered) {
        elLicenseSub.textContent = 'System clock tampering detected. Reset your clock to continue.';
      } else {
        elLicenseSub.textContent = 'Enter your license pass key to unlock companion features';
      }
    }
    if (elLicenseHwid) {
      const shortHwid = deviceHwid ? deviceHwid.slice(0, 8) + '...' : 'Unknown';
      elLicenseHwid.textContent = `Device: ${shortHwid}`;
    }
  } else {
    if (elLicenseBadge) {
      elLicenseBadge.textContent = featureGate.status;
      elLicenseBadge.className = `license-badge ${isUnlocked ? 'is-active' : (featureGate.status === 'EXPIRED' ? 'is-expired' : 'is-warning')}`;
    }
    if (elLicensePlanName) {
      const plan = (licenseSession?.plan || 'Standard').toUpperCase();
      elLicensePlanName.textContent = `${plan} PASS`;
    }
    if (elLicenseRemaining) {
      elLicenseRemaining.textContent = featureGate.countdownText;
      elLicenseRemaining.classList.toggle('is-warning', Boolean(featureGate.isExpiringSoon));
    }
    if (elLicenseHwidCode) {
      elLicenseHwidCode.textContent = deviceHwid ? deviceHwid.slice(0, 8) + '...' : 'Unknown';
    }
  }
}

async function activatePopupLicense() {
  if (!elLicenseInput) return;
  const rawKey = elLicenseInput.value;
  const normalized = normalizeLicenseKey(rawKey);

  const clearError = () => {
    if (elLicenseError) {
      elLicenseError.style.display = 'none';
      elLicenseError.textContent = '';
    }
  };
  const showError = (msg) => {
    if (elLicenseError) {
      elLicenseError.textContent = msg;
      elLicenseError.style.display = 'block';
    }
  };

  clearError();

  if (!isValidKeyFormat(normalized)) {
    showError('Invalid key format. Expected: BLM-XXXX-XXXX-XXXX');
    return;
  }

  if (elBtnActivateLicense) {
    elBtnActivateLicense.disabled = true;
    elBtnActivateLicense.textContent = 'Verifying...';
  }

  try {
    const { resp } = await fetchApiWithFailover('/api/license/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: normalized,
        hwid: deviceHwid
      })
    });

    const data = await resp.json().catch(() => ({}));

    if (!resp.ok || !data.success) {
      showError(data.error || 'Activation failed. Please check key or network.');
      return;
    }

    licenseSession = {
      licenseKey: data.licenseKey || normalized,
      plan: data.plan || 'standard',
      status: 'ACTIVE',
      activatedAt: data.activatedAt || Date.now(),
      expiresAt: data.expiresAt ?? null,
      lastServerTime: data.serverTime || Date.now(),
      signature: data.signature || null,
      hwid: deviceHwid
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ bs_license_session: licenseSession });
    }
    persistLicenseKeyBackup(licenseSession.licenseKey);

    featureGate = resolveFeatureGate(licenseSession);
    syncPopupLicenseUI();
    elLicenseInput.value = '';
  } catch (err) {
    console.error('Bloomshire License Activation Network Error:', err);
    showError(`Network error connecting to ${sanitizeEndpoint(licenseApiEndpoint)}`);
  } finally {
    if (elBtnActivateLicense) {
      elBtnActivateLicense.disabled = false;
      elBtnActivateLicense.textContent = 'Activate';
    }
  }
}

async function deactivatePopupLicense() {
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
  syncPopupLicenseUI();
}

function applyLocationStateToUI() {
  if (elSailLocation) {
    elSailLocation.textContent = locationState.ready
      ? locationState.mapName
      : 'Open Bloomshire tab';
  }

  const sailingHome = Boolean(locationState.isSailing && locationState.sailingTarget === 'home');
  const sailingTown = Boolean(locationState.isSailing && locationState.sailingTarget === 'bloomshire');

  if (elBtnSailHome) {
    if (!locationState.ready) {
      elBtnSailHome.disabled = true;
      elBtnSailHome.textContent = '🏝️ Sail to Home';
    } else if (sailingHome) {
      elBtnSailHome.disabled = true;
      elBtnSailHome.textContent = '🏝️ Sailing...';
    } else {
      elBtnSailHome.disabled = Boolean(locationState.isSailing);
      elBtnSailHome.textContent = '🏝️ Sail to Home';
    }
  }

  if (elBtnSailBloomshire) {
    if (!locationState.ready) {
      elBtnSailBloomshire.disabled = true;
      elBtnSailBloomshire.textContent = '⛵ Sail to Bloomshire';
    } else if (sailingTown) {
      elBtnSailBloomshire.disabled = true;
      elBtnSailBloomshire.textContent = '⛵ Sailing...';
    } else {
      elBtnSailBloomshire.disabled = Boolean(locationState.isSailing);
      elBtnSailBloomshire.textContent = '⛵ Sail to Bloomshire';
    }
  }
}

function sendSailCommand(destination) {
  if (!locationState.ready || locationState.isSailing) return;
  locationState.isSailing = true;
  locationState.sailingTarget = destination;
  applyLocationStateToUI();

  if (typeof chrome !== 'undefined' && chrome.tabs) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs?.[0]?.id) return;
      chrome.tabs.sendMessage(tabs[0].id, { type: 'SET_SAIL', destination }, () => {
        setTimeout(queryFishingTabState, 700);
        setTimeout(queryFishingTabState, 1600);
        setTimeout(queryFishingTabState, 2800);
      });
    });
  }
}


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
      syncPopupLicenseUI();
    } catch (_) {}
  });
}

function loadSettings() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get([
      'rainPredictorSettings',
      'serverShift',
      'fishingHelperSettings',
      'fishingSessionStats',
      'dailyBoardState',
      'godModeEnabled',
      'bs_license_session',
      'bs_device_hwid',
      'bs_license_endpoint',
      'bs_backup_license_endpoint'
    ], (res) => {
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
      } else {
        autoReactivateFromSync();
      }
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
      if (typeof chrome !== 'undefined' && chrome.storage?.local && res.bs_license_endpoint !== licenseApiEndpoint) {
        chrome.storage.local.set({ bs_license_endpoint: licenseApiEndpoint });
      }
      syncEndpointInputs(licenseApiEndpoint);
      featureGate = resolveFeatureGate(licenseSession);
      syncPopupLicenseUI();

      if (typeof res.godModeEnabled === 'boolean' && elCfgGodMode) {
        elCfgGodMode.checked = res.godModeEnabled;
      }
      if (res.rainPredictorSettings) {
        userSettings = { ...userSettings, ...res.rainPredictorSettings };
        applyWeatherSettingsToUI();
      }
      if (typeof res.serverShift === 'number') {
        cachedShift = res.serverShift;
      }
      if (res.fishingHelperSettings) {
        fishingSettings = { ...fishingSettings, ...res.fishingHelperSettings };
        applyFishingSettingsToUI();
      }
      if (res.fishingSessionStats) {
        fishingStats = { ...fishingStats, ...res.fishingSessionStats };
        applyFishingStatsToUI();
      }
      if (res.dailyBoardState) {
        dailyBoardState = res.dailyBoardState;
        renderDailyTasksUI();
      }
      updateWeatherUI();
      queryFishingTabState();
    });
  } else {
    updateWeatherUI();
  }
}

function queryFishingTabState() {
  if (typeof chrome === 'undefined' || !chrome.tabs) return;

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs?.[0]?.id) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_FISHING_STATE' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (typeof res.active === 'boolean') {
        isFishingActive = res.active;
        if (elFishingMaster) elFishingMaster.checked = isFishingActive;
      }
      if (res.stats) {
        fishingStats = { ...fishingStats, ...res.stats };
        applyFishingStatsToUI();
      }
    });

    // Query Daily Tasks from active Bloomshire tab
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_DAILY_TASKS' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (res.board) {
        dailyBoardState = res.board;
        renderDailyTasksUI();
      }
    });

    // Query General Store Orders from active Bloomshire tab
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_STORE_ORDERS' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (res.orders || res.summary) {
        storeOrdersState = res;
        renderStoreOrdersUI();
      }
    });

    // Query current map location for Set Sail buttons
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_LOCATION_STATE' }, (res) => {
      if (chrome.runtime.lastError || !res?.location) return;
      locationState = { ...locationState, ...res.location };
      applyLocationStateToUI();
    });
  });
}

function renderDailyTasksUI() {
  if (!dailyBoardState) return;

  if (elTaskReset) {
    elTaskReset.textContent = `⏳ ${dailyBoardState.resetCountdownFormatted}`;
  }
  if (elFpEarned) {
    elFpEarned.textContent = Number(dailyBoardState.totalFpEarned || 0).toLocaleString();
  }
  if (elFpFill) {
    const totalPossible = dailyBoardState.totalFpPossible || 8100;
    const pct = Math.min(100, Math.round(((dailyBoardState.totalFpEarned || 0) / totalPossible) * 100));
    elFpFill.style.width = `${pct}%`;
  }

  // Render bonus area
  if (elBonusArea) {
    if (dailyBoardState.bonusClaimable) {
      elBonusArea.innerHTML = `
        <div class='popup-bonus-card'>
          <div class='popup-bonus-title'>🎉 All 6 Tasks Done! Choose Bonus:</div>
          <div class='popup-bonus-actions'>
            <button class='btn-bonus-seeds' id='btn-popup-claim-seeds'>🎁 10 Premium Seeds</button>
            <button class='btn-bonus-gold' id='btn-popup-claim-gold'>💰 5,000 Gold</button>
          </div>
        </div>
      `;
      const btnSeeds = document.getElementById('btn-popup-claim-seeds');
      if (btnSeeds) btnSeeds.addEventListener('click', () => claimDailyBonusFromPopup('seeds'));
      const btnGold = document.getElementById('btn-popup-claim-gold');
      if (btnGold) btnGold.addEventListener('click', () => claimDailyBonusFromPopup('gold'));
    } else if (dailyBoardState.bonusClaimed) {
      elBonusArea.innerHTML = `
        <div class='popup-bonus-claimed'>
          ✅ Daily Bonus claimed for today
        </div>
      `;
    } else {
      elBonusArea.innerHTML = '';
    }
  }

  // Render task list
  if (elTaskList) {
    if (!Array.isArray(dailyBoardState.tasks) || dailyBoardState.tasks.length === 0) {
      elTaskList.innerHTML = '<div class="popup-task-empty">Open Bloomshire in a tab to load tasks</div>';
      return;
    }

    elTaskList.innerHTML = dailyBoardState.tasks.map((task) => {
      const starStr = '★'.repeat(task.stars) + '☆'.repeat(3 - task.stars);
      const percent = Math.round(task.progressRatio * 100);
      const doneClass = task.done ? 'is-done' : '';

      const toolBadge = task.toolNeeded ? (
        task.hasTool
          ? `<span class='popup-tag popup-tag-ready'>🟢 ${task.toolNeeded.replace('tool:', '')} ready</span>`
          : `<span class='popup-tag popup-tag-missing'>🔴 Missing ${task.toolNeeded.replace('tool:', '')}</span>`
      ) : '';

      const recipeBadge = task.recipeTip ? (
        `<span class='popup-tag popup-tag-cook'>🍳 ${task.recipeTip.recipeName} (${task.recipeTip.portionsPossible}x ready)</span>`
      ) : '';

      let actionBtnHtml = '';
      if (!task.done && task.actionPlan) {
        if (task.actionPlan.canExecute) {
          actionBtnHtml = `
            <div class='popup-task-action-row'>
              <button type='button' class='btn-popup-quick-action' data-action='${task.actionPlan.actionType}' data-task='${task.id}' data-portions='${task.actionPlan.portionsNeeded || 1}' data-recipe='${task.actionPlan.recipeName || 'Grilled Fish'}' data-count='${task.actionPlan.countNeeded || 1}'>
                ⚡ ${task.actionPlan.buttonLabel}
              </button>
            </div>
          `;
        } else if (task.actionPlan.disabledReason) {
          actionBtnHtml = `
            <div class='popup-task-action-row'>
              <button type='button' class='btn-popup-quick-action disabled' disabled title='${task.actionPlan.disabledReason}'>
                ${task.actionPlan.buttonLabel}
              </button>
            </div>
          `;
        }
      }

      return `
        <div class='popup-task-card ${doneClass}'>
          <div class='popup-task-top'>
            <span class='popup-task-stars'>${starStr} <span class='popup-task-fp'>+${task.fpReward} FP</span></span>
            <span class='popup-task-status'>${task.done ? '✔ DONE' : `${task.current}/${task.goal}`}</span>
          </div>
          <div class='popup-task-desc'>${task.text}</div>
          <div class='popup-task-bar-bg'>
            <div class='popup-task-bar-fill' style='width: ${percent}%;'></div>
          </div>
          <div class='popup-task-tags'>
            <span class='popup-tag popup-tag-zone'>📍 ${task.zoneHint}</span>
            ${toolBadge}
            ${recipeBadge}
          </div>
          ${actionBtnHtml}
        </div>
      `;
    }).join('');

    // Attach Quick-Action buttons in popup
    elTaskList.querySelectorAll('.btn-popup-quick-action:not(.disabled)').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        const taskId = btn.dataset.task;
        btn.disabled = true;
        btn.textContent = 'Executing...';
        chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
          if (!tabs?.[0]?.id) return;
          if (action === 'COOK') {
            const recipe = btn.dataset.recipe;
            const count = parseInt(btn.dataset.portions, 10) || 1;
            chrome.tabs.sendMessage(tabs[0].id, { type: 'EXECUTE_QUICK_COOK', recipe, count, taskId });
          } else if (action === 'ORDER') {
            const count = parseInt(btn.dataset.count, 10) || 1;
            chrome.tabs.sendMessage(tabs[0].id, { type: 'EXECUTE_QUICK_ORDER', count, taskId });
          }
        });
      });
    });
  }
}

function claimDailyBonusFromPopup(pick) {
  if (typeof chrome === 'undefined' || !chrome.tabs) return;

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs?.[0]?.id) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'CLAIM_DAILY_BONUS', pick }, () => {
      if (dailyBoardState) {
        dailyBoardState.bonusClaimed = true;
        dailyBoardState.bonusClaimable = false;
        renderDailyTasksUI();
      }
    });
  });
}

function renderStoreOrdersUI() {
  if (!storeOrdersState) return;

  const summary = storeOrdersState.summary;
  const readyCount = summary?.readyCount ?? 0;
  const totalOrders = summary?.totalOrders ?? 0;
  const claimableGold = summary?.claimableGold ?? 0;
  const claimableFp = summary?.claimableFp ?? 0;
  const claimableXp = summary?.claimableXp ?? claimableFp;

  if (elOrdersCount) {
    elOrdersCount.textContent = `${readyCount} of ${totalOrders} Ready`;
  }
  if (elOrdersRewards) {
    elOrdersRewards.innerHTML = `+${claimableFp} FP &bull; +${claimableXp} XP &bull; ${claimableGold.toLocaleString()} Gold`;
  }
  if (elOrdersLeaning) {
    const leaningIcon = summary?.dailyLeaningIcon || '🎯';
    const leaningLabel = summary?.dailyLeaningLabel || '--';
    elOrdersLeaning.textContent = `${leaningIcon} Leaning: ${leaningLabel}`;
  }
  if (elOrdersWood) {
    const woodDone = summary?.woodDeliveredToday ?? 0;
    const woodMax = summary?.woodMaxPerDay ?? 3;
    elOrdersWood.textContent = `🪓 Wood: ${woodDone}/${woodMax}`;
  }
  if (elOrdersCapacity) {
    const cap = summary?.boardCapacity ?? 6;
    const doneToday = summary?.totalCompletedToday ?? 0;
    elOrdersCapacity.textContent = `📋 Slots: ${cap} (${doneToday} done)`;
  }
  if (elOrdersEventBanner) {
    if (summary?.isOrderDay) {
      elOrdersEventBanner.style.display = 'block';
      elOrdersEventBanner.textContent = '✨ Weekly Order Day (Saturday UTC) — 2x Skill XP Active!';
    } else {
      elOrdersEventBanner.style.display = 'none';
    }
  }
  if (elBtnDeliverAllOrders) {
    elBtnDeliverAllOrders.disabled = readyCount === 0;
    elBtnDeliverAllOrders.textContent = readyCount > 0
      ? `🚀 Fulfill All Ready Orders (${readyCount})`
      : '🚀 Fulfill All Ready Orders';
  }

  const refreshesRemaining = summary?.refreshesRemaining ?? 0;
  const refreshMax = summary?.refreshMaxPerDay ?? 2;
  const nextGoldCost = summary?.nextRefreshGoldCost;
  const nextAvynCost = summary?.nextRefreshAvynCost;

  if (elBtnRefreshGold) {
    if (refreshesRemaining > 0 && nextGoldCost !== null && nextGoldCost !== undefined) {
      elBtnRefreshGold.disabled = summary?.canRefreshGold === false;
      elBtnRefreshGold.textContent = `🔄 Refresh (${nextGoldCost.toLocaleString()}g · ${refreshesRemaining}/${refreshMax})`;
      elBtnRefreshGold.title = summary?.canRefreshGold === false
        ? `Insufficient Gold (requires ${nextGoldCost.toLocaleString()}g)`
        : `Reroll undelivered orders for ${nextGoldCost.toLocaleString()} Gold`;
    } else {
      elBtnRefreshGold.disabled = true;
      elBtnRefreshGold.textContent = '🔄 Max Refreshes (0/2)';
      elBtnRefreshGold.title = 'Daily board refresh limit reached';
    }
  }

  if (elBtnRefreshAvyn) {
    if (refreshesRemaining > 0 && nextAvynCost !== null && nextAvynCost !== undefined) {
      elBtnRefreshAvyn.disabled = summary?.canRefreshAvyn === false;
      elBtnRefreshAvyn.textContent = `💎 Refresh (${nextAvynCost} $AVYN · ${refreshesRemaining}/${refreshMax})`;
      elBtnRefreshAvyn.title = summary?.canRefreshAvyn === false
        ? `Insufficient $AVYN (requires ${nextAvynCost} $AVYN)`
        : `Reroll undelivered orders for ${nextAvynCost} $AVYN`;
    } else {
      elBtnRefreshAvyn.disabled = true;
      elBtnRefreshAvyn.textContent = '💎 Max Refreshes (0/2)';
      elBtnRefreshAvyn.title = 'Daily board refresh limit reached';
    }
  }

  if (elOrdersList) {
    const rawOrders = storeOrdersState.orders || [];
    const orders = filterOrders(rawOrders, popupOrdersFilter);

    if (rawOrders.length === 0) {
      elOrdersList.innerHTML = '<div class="popup-order-empty">No active General Store orders found.</div>';
      return;
    }

    if (orders.length === 0) {
      elOrdersList.innerHTML = `<div class="popup-order-empty">No orders matching "${popupOrdersFilter}".</div>`;
      return;
    }

    elOrdersList.innerHTML = orders.map((order) => {
      const isDone = order.isDone;
      const isReady = order.isReady;
      const percent = Math.min(100, Math.max(0, Math.round(((order.carriedCount || 0) / (order.countRequired || 1)) * 100)));
      const statusText = isDone ? '✔ DONE' : (isReady ? '🟢 READY' : `${order.carriedCount}/${order.countRequired}`);

      const source = order.sourceInfo || {};
      const rainTag = source.rainAffinity ? '<span class="order-tag rain">🌧️ Rain Boost</span>' : '';
      const leaningTag = order.isLeaningSkill ? '<span class="order-tag leaning">🎯 Leaning</span>' : '';
      const favourTag = order.favourConflict ? `<span class="order-tag favour" title="Odette's daily errand needs +${order.favourExtraNeeded}">💌 Errand Reserve (+${order.favourExtraNeeded})</span>` : '';
      const xpStr = order.rewardXp ? `+${order.rewardXp} XP${order.isDoubleXp ? ' (2x)' : ''}` : '';

      let deliverBtnHtml = '';
      if (!isDone) {
        if (isReady) {
          deliverBtnHtml = `
            <button type="button" class="btn-deliver-single popup-btn-deliver-order" data-order-id="${order.id}" data-npc="${order.npc || 'odette'}">
              ⚡ Deliver
            </button>
          `;
        } else {
          deliverBtnHtml = `
            <button type="button" class="btn-deliver-single disabled" disabled>
              Missing (${Math.max(0, order.countRequired - order.allocatedCount)})
            </button>
          `;
        }
      }

      return `
        <div class="popup-task-card popup-order-card ${isDone ? 'is-done' : ''} ${isReady ? 'is-ready' : ''}">
          <div class="popup-task-top popup-order-card-top">
            <span class="popup-task-stars popup-order-rewards">
              <span class="popup-task-fp reward-fp">+${order.rewardFp} FP</span>
              ${xpStr ? `<span class="reward-xp">${xpStr}</span>` : ''}
              <span class="popup-order-gold reward-gold">+${order.rewardGold}g</span>
            </span>
            <span class="popup-task-status ${isDone ? 'status-done' : (isReady ? 'status-ready' : '')}">${statusText}</span>
          </div>

          <div class="popup-task-desc popup-order-name">
            <b>${order.itemName}</b> <span class="popup-order-count">x${order.countRequired}</span>
          </div>

          <div class="popup-task-bar-bg">
            <div class="popup-task-bar-fill ${isReady ? 'is-ready' : ''}" style="width: ${percent}%;"></div>
          </div>

          <div class="popup-task-tags popup-order-sourcing">
            <span class="popup-tag popup-tag-zone order-tag location">📍 ${source.location || 'Bloomshire'}</span>
            <span class="popup-tag popup-tag-tool order-tag category">${order.skillIcon || '🌾'} ${source.category || 'GENERAL'}</span>
            ${leaningTag}
            ${favourTag}
            ${rainTag}
            ${source.detail ? `<span class="popup-tag popup-tag-tip popup-order-hint">${source.detail}</span>` : ''}
          </div>

          ${deliverBtnHtml ? `<div class="popup-order-actions">${deliverBtnHtml}</div>` : ''}
        </div>
      `;
    }).join('');

    // Attach deliver single click listeners
    elOrdersList.querySelectorAll('.popup-btn-deliver-order').forEach((btn) => {
      btn.addEventListener('click', () => {
        const orderId = btn.dataset.orderId;
        const npc = btn.dataset.npc || 'odette';
        if (!orderId) return;
        btn.disabled = true;
        btn.textContent = '⏳ Delivering...';
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (!tabs?.[0]?.id) return;
          chrome.tabs.sendMessage(tabs[0].id, { type: 'DELIVER_STORE_ORDER', orderId, npc }, () => {
            setTimeout(queryFishingTabState, 350);
          });
        });
      });
    });
  }
}

function sendRefreshOrdersCommand(currency) {
  if (typeof chrome === 'undefined' || !chrome.tabs) return;
  if (elBtnRefreshGold) elBtnRefreshGold.disabled = true;
  if (elBtnRefreshAvyn) elBtnRefreshAvyn.disabled = true;

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs?.[0]?.id) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'REFRESH_ORDERS_BOARD', currency }, () => {
      setTimeout(queryFishingTabState, 400);
    });
  });
}

function saveWeatherSettings() {
  if (!elCfgNotify) return;
  userSettings.notificationsEnabled = elCfgNotify.checked;
  userSettings.leadTimeMinutes = parseInt(elCfgLeadTime.value, 10);
  userSettings.overlayEnabled = elCfgOverlay.checked;

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.set({ rainPredictorSettings: userSettings });
    chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: userSettings
    }).catch(() => {});
  }
}

function saveFishingSettings() {
  fishingSettings.autoCastEnabled = elCfgAutoCast.checked;
  fishingSettings.perfectReelEnabled = elCfgPerfectReel.checked;
  fishingSettings.luckyFishSolver = elCfgLuckySolver.checked;
  fishingSettings.minEnergyReserve = parseInt(elCfgMinEnergy.value, 10);
  fishingSettings.stopOnLowDurability = elCfgDurability.checked;
  fishingSettings.syncFishingQuota = elCfgSyncFishingQuota ? elCfgSyncFishingQuota.checked : true;

  if (elValEnergyReserve) {
    elValEnergyReserve.textContent = `${fishingSettings.minEnergyReserve} Energy`;
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.set({ fishingHelperSettings: fishingSettings });
    // Notify content script
    chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs?.[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: 'UPDATE_FISHING_SETTINGS',
          settings: fishingSettings
        }).catch(() => {});
      }
    });
  }
}

function applyWeatherSettingsToUI() {
  if (elCfgNotify) elCfgNotify.checked = userSettings.notificationsEnabled;
  if (elCfgLeadTime) elCfgLeadTime.value = String(userSettings.leadTimeMinutes);
  if (elCfgOverlay) elCfgOverlay.checked = userSettings.overlayEnabled;
}

function applyFishingSettingsToUI() {
  if (elCfgAutoCast) elCfgAutoCast.checked = fishingSettings.autoCastEnabled;
  if (elCfgPerfectReel) elCfgPerfectReel.checked = fishingSettings.perfectReelEnabled;
  if (elCfgLuckySolver) elCfgLuckySolver.checked = fishingSettings.luckyFishSolver;
  if (elCfgMinEnergy) elCfgMinEnergy.value = String(fishingSettings.minEnergyReserve);
  if (elValEnergyReserve) elValEnergyReserve.textContent = `${fishingSettings.minEnergyReserve} Energy`;
  if (elCfgDurability) elCfgDurability.checked = fishingSettings.stopOnLowDurability;
  if (elCfgSyncFishingQuota) elCfgSyncFishingQuota.checked = fishingSettings.syncFishingQuota !== false;
}

function applyFishingStatsToUI() {
  if (elStatCatches) elStatCatches.textContent = String(fishingStats.successfulCatches || 0);
  if (elStatDoubles) elStatDoubles.textContent = String(fishingStats.doubleCatches || 0);
  if (elStatCasts) elStatCasts.textContent = String(fishingStats.totalCasts || 0);
}

// Update live weather dashboard
function updateWeatherUI() {
  const now = Date.now();
  const status = getCurrentWeatherStatus(now, cachedShift);

  if (elGameTime) {
    elGameTime.textContent = `Day ${status.day}, ${status.clock}`;
  }

  if (status.isRaining) {
    if (elStatusDot) elStatusDot.className = 'status-dot raining';
    if (elStatusText) elStatusText.textContent = `Currently Raining (${status.intensityLabel})`;
    if (elTimerLabel) elTimerLabel.textContent = 'Current Rain Ends in';
    if (elCountdownTimer) elCountdownTimer.textContent = formatCountdown(status.timeUntilEndMs);
    if (elEtaLabel) elEtaLabel.textContent = `Ends at ${formatLocalTime(status.nextShower.endTimeMs)}`;
  } else {
    if (elStatusDot) elStatusDot.className = 'status-dot';
    if (elStatusText) elStatusText.textContent = 'Clear Skies';
    if (elTimerLabel) elTimerLabel.textContent = 'Next Rain Starts in';
    if (elCountdownTimer) elCountdownTimer.textContent = formatCountdown(status.timeUntilStartMs);
    if (elEtaLabel) elEtaLabel.textContent = `Expected at ${formatLocalTime(status.nextShower.startTimeMs)}`;
  }

  if (elValDuration) elValDuration.textContent = `${status.nextShower.durationHoursText}h`;
  if (elValIntensity) elValIntensity.textContent = status.nextShower.intensityLabel;
  if (elValDay) elValDay.textContent = `Day ${status.nextShower.day}`;

  renderForecast(now);
}

function renderForecast(now) {
  if (!elForecastList) return;
  const forecast = getForecast(5, now, cachedShift);
  elForecastList.innerHTML = '';

  forecast.forEach((item) => {
    const row = document.createElement('div');
    row.className = `forecast-item ${item.isToday ? 'is-today' : ''}`;

    let weatherBadge = '<span class="badge badge-dry">Dry</span>';
    let subText = 'No showers scheduled';

    if (item.isRainy && item.shower) {
      const badgeCls = item.shower.isHeavy ? 'badge-heavy' : 'badge-rain';
      weatherBadge = `<span class='badge ${badgeCls}'>${item.shower.intensityLabel}</span>`;
      subText = `${item.shower.startRealTime} - ${item.shower.endRealTime} (${item.shower.durationHours}h game)`;
    }

    const dayName = item.isToday ? `Today (Day ${item.day})` : `Day ${item.day}`;

    row.innerHTML = `
      <div class='forecast-day-meta'>
        <span class='forecast-day-name'>${dayName}</span>
        <span class='forecast-weather-desc'>${subText}</span>
      </div>
      <div>${weatherBadge}</div>
    `;

    elForecastList.appendChild(row);
  });
}

export function refreshBothTab() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || !tabs[0] || !tabs[0].id) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_DAILY_TASKS' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (res.board) {
        dailyBoardState = res.board;
        renderDailyTasksUI();
      }
    });
    chrome.tabs.sendMessage(tabs[0].id, { type: 'GET_STORE_ORDERS' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (res.orders || res.summary) {
        storeOrdersState = res;
        renderStoreOrdersUI();
      }
    });
  });
}

// Tab Switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));

    btn.classList.add('active');
    const tabId = btn.dataset.tab;
    const content = document.getElementById(`tab-${tabId}`);
    if (content) content.classList.add('active');
    if (tabId === 'both' || tabId === 'orders' || tabId === 'tasks') {
      refreshBothTab();
      queryFishingTabState();
    }
  });
});



[elCfgAutoCast, elCfgPerfectReel, elCfgLuckySolver, elCfgDurability, elCfgSyncFishingQuota].forEach((elem) => {
  if (elem) elem.addEventListener('change', saveFishingSettings);
});

if (elCfgMinEnergy) {
  elCfgMinEnergy.addEventListener('input', () => {
    if (elValEnergyReserve) {
      elValEnergyReserve.textContent = `${elCfgMinEnergy.value} Energy`;
    }
  });
  elCfgMinEnergy.addEventListener('change', saveFishingSettings);
}

// Orders Event Listeners
if (elBtnDeliverAllOrders) {
  elBtnDeliverAllOrders.addEventListener('click', () => {
    elBtnDeliverAllOrders.disabled = true;
    elBtnDeliverAllOrders.textContent = '⏳ Delivering all...';
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs?.[0]?.id) return;
      chrome.tabs.sendMessage(tabs[0].id, { type: 'DELIVER_ALL_READY_ORDERS' }, () => {
        setTimeout(queryFishingTabState, 500);
      });
    });
  });
}

if (elBtnRefreshGold) {
  elBtnRefreshGold.addEventListener('click', () => sendRefreshOrdersCommand('gold'));
}

if (elBtnRefreshAvyn) {
  elBtnRefreshAvyn.addEventListener('click', () => sendRefreshOrdersCommand('avyn'));
}

document.querySelectorAll('.order-filter-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.order-filter-chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    popupOrdersFilter = chip.dataset.filter || 'all';
    renderStoreOrdersUI();
  });
});

if (elBtnActivateLicense && elLicenseInput) {
  elBtnActivateLicense.addEventListener('click', () => {
    activatePopupLicense();
  });
  elLicenseInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      activatePopupLicense();
    }
  });
  elLicenseInput.addEventListener('input', () => {
    const norm = normalizeLicenseKey(elLicenseInput.value);
    if (norm !== elLicenseInput.value && norm.length <= 19) {
      elLicenseInput.value = norm;
    }
  });
}

if (elBtnDeactivateLicense) {
  elBtnDeactivateLicense.addEventListener('click', () => {
    deactivatePopupLicense();
  });
}

if (elEndpointInputCard) {
  elEndpointInputCard.value = licenseApiEndpoint;
  elEndpointInputCard.addEventListener('change', () => handleEndpointChange(elEndpointInputCard.value));
}
if (elEndpointInputSettings) {
  elEndpointInputSettings.value = licenseApiEndpoint;
  elEndpointInputSettings.addEventListener('change', () => handleEndpointChange(elEndpointInputSettings.value));
}

// Storage change listener for reactive licensing synchronization
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      if (changes.bs_license_session) {
        licenseSession = changes.bs_license_session.newValue || null;
        featureGate = resolveFeatureGate(licenseSession);
        syncPopupLicenseUI();
      }
      if (changes.bs_license_endpoint) {
        licenseApiEndpoint = sanitizeEndpoint(changes.bs_license_endpoint.newValue);
        syncEndpointInputs(licenseApiEndpoint);
      }
    }
  });
}

// Live Runtime Message Listener for background and content broadcasts
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.type === 'STORE_ORDERS_BROADCAST' || msg.type === 'STORE_ORDERS_UPDATED') {
    if (msg.state) {
      storeOrdersState = msg.state;
      renderStoreOrdersUI();
    } else if (msg.orders || msg.summary) {
      storeOrdersState = { orders: msg.orders || [], summary: msg.summary || null };
      renderStoreOrdersUI();
    }
  } else if (msg.type === 'DAILY_TASKS_BROADCAST' || msg.type === 'DAILY_TASKS_UPDATED') {
    if (msg.board) {
      dailyBoardState = msg.board;
      renderDailyTasksUI();
    }
  } else if (msg.type === 'ORDER_DELIVERY_RESULT' || msg.type === 'BATCH_ORDER_DELIVERY_RESULT' || msg.type === 'ORDERS_REFRESH_RESULT') {
    refreshBothTab();
    setTimeout(queryFishingTabState, 300);
  }
});

// Initialization
applyLocationStateToUI();
loadSettings();
setInterval(updateWeatherUI, 1000);
setInterval(queryFishingTabState, 2000);