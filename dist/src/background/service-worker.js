
// Runtime self-integrity verification
async function verifyExtensionIntegrity() {
  try {
    const integrityRes = await fetch(chrome.runtime.getURL('src/integrity.json')).catch(() => null);
    if (!integrityRes || !integrityRes.ok) return true; // dev mode
    const expected = await integrityRes.json().catch(() => null);
    if (!expected || !expected.bridgeSha256) return true;

    const bridgeRes = await fetch(chrome.runtime.getURL('src/content/injected-bridge.js'));
    const bridgeText = await bridgeRes.text();
    const digestBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bridgeText));
    const actualHex = Array.from(new Uint8Array(digestBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

    if (actualHex !== expected.bridgeSha256) {
      console.warn('🚨 Extension Integrity Violation: Modified files detected on disk!');
      chrome.storage.local.remove('bs_license_session');
      broadcastLicenseLockout('TAMPERED');
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

import {
  getNextShower,
  getCurrentWeatherStatus,
  formatLocalTime
} from '../lib/weather-core.js';

const CHECK_ALARM_NAME = 'check-upcoming-weather';
const RAIN_ALERT_ALARM_NAME = 'rain-incoming-alert';
const LICENSE_CHECK_ALARM_NAME = 'check-license-status';

let cachedShift = 0;
let userSettings = {
  notificationsEnabled: true,
  leadTimeMinutes: 5,
  overlayEnabled: true,
};

// Initialize settings and alarms on installation or startup
chrome.runtime.onInstalled.addListener(() => {
  verifyExtensionIntegrity();
  initializeSettings();
});

chrome.runtime.onStartup.addListener(() => {
  verifyExtensionIntegrity();
  initializeSettings();
});

function initializeSettings() {
  chrome.storage.local.get(['rainPredictorSettings', 'serverShift'], (res) => {
    if (res.rainPredictorSettings) {
      userSettings = { ...userSettings, ...res.rainPredictorSettings };
    }
    if (typeof res.serverShift === 'number') {
      cachedShift = res.serverShift;
    }

    // Schedule regular 5-minute background check alarm
    chrome.alarms.create(CHECK_ALARM_NAME, {
      periodInMinutes: 5,
    });

    // Schedule regular 20-minute license check alarm
    chrome.alarms.create(LICENSE_CHECK_ALARM_NAME, {
      periodInMinutes: 20,
    });

    scheduleNextRainAlert();
  });
}

// Evaluate upcoming rain and schedule precise notification alarm
function scheduleNextRainAlert() {
  if (!userSettings.notificationsEnabled) {
    chrome.alarms.clear(RAIN_ALERT_ALARM_NAME);
    return;
  }

  const now = Date.now();
  const shower = getNextShower(now, cachedShift);

  if (!shower || shower.isCurrentlyRaining) {
    // If currently raining, next alert is for the one after
    return;
  }

  const leadMs = userSettings.leadTimeMinutes * 60 * 1000;
  const alertTimeMs = shower.startTimeMs - leadMs;

  if (alertTimeMs > now) {
    chrome.alarms.create(RAIN_ALERT_ALARM_NAME, {
      when: alertTimeMs,
    });
  }
}

// Alarm listener
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CHECK_ALARM_NAME) {
    scheduleNextRainAlert();
  } else if (alarm.name === RAIN_ALERT_ALARM_NAME) {
    dispatchRainNotification();
    // Schedule for the subsequent shower
    setTimeout(scheduleNextRainAlert, 5000);
  } else if (alarm.name === LICENSE_CHECK_ALARM_NAME) {
    checkLicenseExpiration();
  }
});

const DEFAULT_API_ENDPOINT = 'https://bloomshire-licensing.mlsmurfgaming04.workers.dev';
// Paste your 2nd Cloudflare Free Tier worker URL here once deployed (or store in chrome.storage.local.bs_backup_license_endpoint):
const DEFAULT_BACKUP_API_ENDPOINT = 'https://bloomshire-licensing-backup.mlsmurfgaming01.workers.dev';

function buildEndpointCandidates(primary, backup) {
  const list = [];
  for (const raw of [primary, DEFAULT_API_ENDPOINT, backup, DEFAULT_BACKUP_API_ENDPOINT]) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().replace(/\/+$/, '');
    if (clean && !list.includes(clean)) list.push(clean);
  }
  return list;
}

async function fetchWithFailover(path, init, primary, backup) {
  const candidates = buildEndpointCandidates(primary, backup);
  let lastResp = null;
  let lastErr = null;
  for (const base of candidates) {
    try {
      const resp = await fetch(`${base}${path}`, init);
      lastResp = resp;
      if (resp.status !== 429 && resp.status < 500) {
        return resp;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastResp) return lastResp;
  throw lastErr || new Error('All license endpoints failed');
}

async function checkLicenseExpiration() {
  chrome.storage.local.get(['bs_license_session', 'bs_license_endpoint', 'bs_backup_license_endpoint'], async (res) => {
    const session = res.bs_license_session;
    if (!session || !session.licenseKey) return;

    const endpoint = (res.bs_license_endpoint && typeof res.bs_license_endpoint === 'string')
      ? res.bs_license_endpoint.replace(/\/+$/, '')
      : DEFAULT_API_ENDPOINT;
    const backupEndpoint = (res.bs_backup_license_endpoint && typeof res.bs_backup_license_endpoint === 'string')
      ? res.bs_backup_license_endpoint.replace(/\/+$/, '')
      : DEFAULT_BACKUP_API_ENDPOINT;

    const now = Date.now();

    // 1. Local expiration fast path
    if (session.status === 'ACTIVE' && session.expiresAt && now >= session.expiresAt) {
      session.status = 'EXPIRED';
      chrome.storage.local.set({ bs_license_session: session });
      broadcastLicenseLockout('EXPIRED');
      return;
    }

    // 2. Active edge server heartbeat (with automatic backup worker failover)
    try {
      const resp = await fetchWithFailover('/api/license/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: session.licenseKey,
          hwid: session.hwid
        })
      }, endpoint, backupEndpoint);

      // Do not lock out paying users if both servers are temporarily rate-limited (429/5xx)
      if (resp.status === 429 || resp.status >= 500) {
        return;
      }

      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || data.status === 'REVOKED' || data.status === 'HWID_MISMATCH' || data.status === 'UNLICENSED') {
        session.status = data.status || 'REVOKED';
        session.lastVerifiedAt = now;
        chrome.storage.local.set({ bs_license_session: session });
        broadcastLicenseLockout(session.status);
        return;
      }

      if (data.status === 'EXPIRED') {
        session.status = 'EXPIRED';
        session.expiresAt = data.expiresAt || session.expiresAt;
        session.lastVerifiedAt = now;
        chrome.storage.local.set({ bs_license_session: session });
        broadcastLicenseLockout('EXPIRED');
        return;
      }

      if (data.status === 'ACTIVE' && data.ok) {
        session.status = 'ACTIVE';
        session.expiresAt = data.expiresAt;
        if (data.signature) session.signature = data.signature;
        session.lastServerTime = data.serverTime || now;
        session.lastVerifiedAt = now;
        chrome.storage.local.set({ bs_license_session: session });
      }
    } catch (err) {
      // Offline fallback: check local expiration
      if (session.status === 'ACTIVE' && session.expiresAt && now >= session.expiresAt) {
        session.status = 'EXPIRED';
        chrome.storage.local.set({ bs_license_session: session });
        broadcastLicenseLockout('EXPIRED');
      }
    }
  });
}

function broadcastLicenseLockout(reason) {
  chrome.tabs.query({ url: 'https://bloomshire.xyz/play/*' }, (tabs) => {
    for (const t of tabs || []) {
      chrome.tabs.sendMessage(t.id, { type: 'LICENSE_LOCKOUT', reason }).catch(() => {});
      chrome.tabs.sendMessage(t.id, { type: 'LICENSE_EXPIRED' }).catch(() => {});
    }
  });
}

// Create and show desktop notification
function dispatchRainNotification() {
  if (!userSettings.notificationsEnabled) return;

  const now = Date.now();
  const shower = getNextShower(now, cachedShift);

  if (!shower) return;

  const lead = userSettings.leadTimeMinutes;
  const startTimeStr = formatLocalTime(shower.startTimeMs);

  chrome.notifications.create(`bloomshire-rain-${shower.day}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('assets/icons/icon-128.png'),
    title: '🌧️ Bloomshire: Rain Approaching!',
    message: `Rain begins in ~${lead} minutes (at ${startTimeStr}) for ${shower.durationHoursText} game hours (${shower.intensityLabel}). Ready your fields!`,
    priority: 2,
    requireInteraction: false,
  });
}

// Message handler for Popup and Content Script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'GET_WEATHER_STATE') {
    const status = getCurrentWeatherStatus(Date.now(), cachedShift);
    sendResponse({ ok: true, status });
    return true;
  }

  if (msg.type === 'UPDATE_SETTINGS') {
    if (msg.settings) {
      userSettings = { ...userSettings, ...msg.settings };
      scheduleNextRainAlert();
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'SYNC_SERVER_SHIFT') {
    if (typeof msg.shiftMs === 'number') {
      cachedShift = msg.shiftMs;
      chrome.storage.local.set({ serverShift: cachedShift });
      scheduleNextRainAlert();
    }
    sendResponse({ ok: true, cachedShift });
    return true;
  }

  return false;
});
