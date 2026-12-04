/**
 * hud-core.js -- Pure Floating HUD Domain Logic & Telemetry Math
 * 
 * Provides pure viewport clamping, stamina restoration estimators,
 * Farming Point bracket calculators, and default preferences.
 * Fully decoupled from browser DOM/extension APIs for 100% testability.
 */

/**
 * Clamps coordinates so floating HUD remains strictly within visible screen boundaries.
 * 
 * @param {{x: number, y: number}} pos Desired coordinates
 * @param {{width: number, height: number}} hudDim Current HUD dimensions
 * @param {{innerWidth: number, innerHeight: number}} windowDim Current viewport dimensions
 * @param {number} [margin=10] Minimum pixel padding from viewport edges
 * @returns {{x: number, y: number}} Viewport-safe coordinates
 */
export function clampViewportPosition(pos, hudDim, windowDim, margin = 10) {
  const pX = pos?.x ?? 0;
  const pY = pos?.y ?? 0;
  const wWidth = Math.max(100, windowDim?.innerWidth ?? 1920);
  const wHeight = Math.max(100, windowDim?.innerHeight ?? 1080);
  const hWidth = Math.max(50, hudDim?.width ?? 320);
  const hHeight = Math.max(20, hudDim?.height ?? 100);

  const maxX = Math.max(margin, wWidth - hWidth - margin);
  const maxY = Math.max(margin, wHeight - hHeight - margin);

  return {
    x: Math.round(Math.max(margin, Math.min(maxX, pX))),
    y: Math.round(Math.max(margin, Math.min(maxY, pY)))
  };
}

/**
 * Computes player stamina restoration trajectory and countdown.
 * Standard Bloomshire natural regen is 0.1 energy / second (6 energy / minute).
 * Inside hot spring / resting, regen is 0.3 energy / second (18 energy / minute).
 * 
 * @param {number} currentEnergy Current stamina
 * @param {number} [maxEnergy=100] Maximum stamina pool
 * @param {number} [regenRatePerSecond=0.1] Energy recovered per second
 * @returns {object} Energy restoration status and formatted countdown
 */
export function calculateEnergyRestoration(currentEnergy, maxEnergy = 100, regenRatePerSecond = 0.1) {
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

/**
 * Calculates raw labor Farming Point brackets and remaining threshold.
 * In Bloomshire:
 * - Tier 1: 0 - 5,000 FP earned today (100% full rate, multiplier 1.0x)
 * - Tier 2: 5,001 - 10,000 FP (50% half rate, multiplier 0.5x)
 * - Tier 3: > 10,000 FP (25% diminishing rate, multiplier 0.25x)
 * 
 * @param {number} fpEarnedToday Cumulative raw labor FP recorded in save.fpDay.n
 * @returns {object} Tier, multiplier, and remaining capacity
 */
export function calculateRawLaborBracket(fpEarnedToday = 0) {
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

/**
 * Returns default user preferences for the unified floating HUD.
 */
export function getDefaultHudPreferences() {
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

/**
 * Resolves current game map location details, identifying home island, town, interiors, and clean display names.
 *
 * @param {string} rawId Map ID (doc.id or save.where)
 * @param {string} [rawName=''] Document display name
 * @param {string} [region=''] Document region tag
 * @param {boolean} [isSailing=false] Whether player is actively transitioning via boat
 * @param {string|null} [sailingTarget=null] Active destination label or id
 * @returns {object} Normalized location state
 */
export function resolveLocationState(rawId, rawName = '', region = '', isSailing = false, sailingTarget = null) {
  const cleanId = String(rawId || '').trim();
  const lowerId = cleanId.toLowerCase();
  const cleanRegion = String(region || '').trim().toLowerCase();

  if (!cleanId) {
    return {
      ready: false,
      mapId: '',
      mapName: 'Unknown',
      isHomeIsland: false,
      isBloomshire: false,
      isInterior: false,
      homeMapId: 'home_island',
      bloomshireMapId: 'bloomshire',
      isSailing: Boolean(isSailing),
      sailingTarget: sailingTarget || null
    };
  }

  const isHomeIsland = lowerId === 'home_island';
  const isBloomshire = lowerId === 'bloomshire' || (cleanRegion === 'town' && lowerId !== 'whisperwood' && lowerId !== 'stonepeak' && cleanRegion !== 'interiors' && !lowerId.startsWith('interior_'));
  const isInterior = cleanRegion === 'interiors' || lowerId.startsWith('interior_') || lowerId.startsWith('cave_');

  let mapName = String(rawName || '').replace(/\s*\(inside\)\s*$/i, '').trim() || cleanId;
  if (isHomeIsland) {
    mapName = 'Home Island';
  } else if (lowerId === 'interior_home') {
    mapName = 'Home Cottage';
  } else if (isBloomshire) {
    mapName = 'Bloomshire';
  } else if (lowerId.startsWith('interior_')) {
    const clean = lowerId.replace(/^interior_/, '').replace(/_/g, ' ');
    mapName = clean.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }

  return {
    ready: true,
    mapId: cleanId,
    mapName,
    isHomeIsland,
    isBloomshire,
    isInterior,
    homeMapId: 'home_island',
    bloomshireMapId: 'bloomshire',
    isSailing: Boolean(isSailing),
    sailingTarget: sailingTarget || null
  };
}

/**
 * Plans the sailing transition route between current location and destination.
 * Resolves intermediate interior exit steps, boat tags, and destination validation.
 *
 * @param {string} currentMapId Current player map id
 * @param {string} [currentRegion=''] Current player region
 * @param {string} [destination='home'] Destination identifier ('home', 'bloomshire', etc.)
 * @returns {object} Plan detailing target map, exit requirements, boat tags, and current standing
 */
export function planSailingRoute(currentMapId, currentRegion = '', destination = 'home') {
  const currentId = String(currentMapId || '').trim().toLowerCase();
  const cleanRegion = String(currentRegion || '').trim().toLowerCase();

  const wantHome = destination === 'home' || destination === 'home_island' || String(destination).toLowerCase().includes('home');
  const targetMapId = wantHome ? 'home_island' : 'bloomshire';
  const targetLabel = wantHome ? 'Home Island' : 'Bloomshire';

  const isHomeIsland = currentId === 'home_island';
  const isBloomshire = currentId === 'bloomshire' || (cleanRegion === 'town' && currentId !== 'whisperwood' && currentId !== 'stonepeak' && cleanRegion !== 'interiors' && !currentId.startsWith('interior_'));
  const isInterior = cleanRegion === 'interiors' || currentId.startsWith('interior_') || currentId.startsWith('cave_');

  const alreadyAtDestination = (wantHome && isHomeIsland) || (!wantHome && isBloomshire);

  let needsInteriorExit = false;
  let intermediateExitTarget = null;
  if (isInterior) {
    needsInteriorExit = true;
    intermediateExitTarget = (currentId === 'interior_home') ? 'home_island' : 'bloomshire';
  }

  const expectedBoatTag = wantHome ? 'to:home_island' : 'to:bloomshire';

  return {
    wantHome,
    targetMapId,
    targetLabel,
    isHomeIsland,
    isBloomshire,
    isInterior,
    alreadyAtDestination,
    needsInteriorExit,
    intermediateExitTarget,
    expectedBoatTag
  };
}

/**
 * Normalizes tab names, mapping legacy 'tasks' and 'orders' tabs to the consolidated 'both' tab.
 *
 * @param {string} tabName Raw or legacy tab name
 * @returns {string} Normalized tab name
 */
export function normalizeTabName(tabName) {
  const clean = String(tabName || '').trim().toLowerCase();
  if (clean === 'both' || clean === 'tasks' || clean === 'orders' || clean === 'tasks-orders' || clean === 'tasks&orders' || clean === 'tasks_orders') {
    return 'both';
  }
  if (clean === 'angling' || clean === 'fishing') {
    return 'angling';
  }
  if (clean === 'weather' || clean === 'forecast') {
    return 'weather';
  }
  if (clean === 'energy') {
    return 'energy';
  }
  if (clean === 'settings' || clean === 'config') {
    return 'settings';
  }
  if (clean === 'bosses' || clean === 'boss') {
    return 'bosses';
  }
  return clean || 'both';
}
