/**
 * farm-core.js
 * Pure data structures, calculations, and stage progression math for Bloomshire farming:
 * crop growth countdowns, 2nd watering requirement evaluation, and 5-hour wither deadlines.
 */

export const WATERING_CONFIG = {
  secondWateringOverMinutes: 60,
  defaultStages: 4
};

export const WITHER_CONFIG = {
  afterRipeHours: 5,
  witherDurationMs: 5 * 3600 * 1000
};

export const CROP_TIMES = {
  Carrot: { grow: 2 },
  Parsnip: { grow: 5 },
  'Spring Onion': { grow: 6 },
  Potato: { grow: 8 },
  Onion: { grow: 12 },
  Wheat: { grow: 15 },
  Marigold: { grow: 20 },
  Cabbage: { grow: 20 },
  Rice: { grow: 30 },
  Broccoli: { grow: 30 },
  Sunflower: { grow: 35 },
  Corn: { grow: 40, regrow: 30 },
  Cucumber: { grow: 40, regrow: 30 },
  Tomato: { grow: 45, regrow: 35 },
  'Adzuki Bean': { grow: 45, regrow: 35 },
  'Green Beans': { grow: 50, regrow: 40 },
  Blackberry: { grow: 50, regrow: 40 },
  Eggplant: { grow: 60, regrow: 45 },
  'Hot Pepper': { grow: 60, regrow: 45 },
  'Green Bell Pepper': { grow: 60, regrow: 45 },
  'Red Bell Pepper': { grow: 60, regrow: 45 },
  'Yellow Bell Pepper': { grow: 60, regrow: 45 },
  'Sweet Potato': { grow: 70 },
  Strawberry: { grow: 80, regrow: 60 },
  Blueberry: { grow: 90, regrow: 60 },
  Cauliflower: { grow: 90 },
  Cantaloupe: { grow: 100 },
  Watermelon: { grow: 110 },
  Beetroot: { grow: 120 },
  Asparagus: { grow: 120 },
  Aloe: { grow: 150 },
  Grapes: { grow: 150, regrow: 90 },
  Pumpkin: { grow: 180 },
  Saffron: { grow: 240 },
  Pineapple: { grow: 240 },
  'Star Fruit': { grow: 300 },
  // Premium VIP Crops (Grow in 15 min, never require watering)
  'Premium Seed': { grow: 15, premium: true },
  'Sunfire Pepper': { grow: 15, premium: true },
  'Diamond Strawberry': { grow: 15, premium: true },
  'Sapphire Blueberry': { grow: 15, premium: true },
  'Golden Pumpkin': { grow: 15, premium: true },
  'Crystal Grapes': { grow: 15, premium: true },
  Starbloom: { grow: 15, premium: true },
  'Celestial Pineapple': { grow: 15, premium: true }
};

export function formatTimeRemaining(ms) {
  if (ms <= 0) return '0s';
  const totalSec = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${sec}s`;
  }
  return `${sec}s`;
}

/**
 * Calculates current crop growth stage, percentage, watering status, and wither deadlines.
 */
export function calculateCropGrowth(crop = {}, now = Date.now(), options = {}) {
  const cropName = crop.cropName || crop.name || 'Carrot';
  const meta = CROP_TIMES[cropName] || { grow: 10 };
  const isPremium = Boolean(meta.premium || crop.isPremium);
  const keepsRipe = Boolean(options.keepsRipe);

  const growMinutes = (crop.regrowing ? (meta.regrow || meta.grow) : meta.grow) * (crop.k || 1);
  const totalDurationMs = Math.max(60_000, growMinutes * 60_000);
  const requiresSecondWatering = !isPremium && growMinutes > WATERING_CONFIG.secondWateringOverMinutes;

  const plantedAt = Number(crop.plantedAt || crop.t) || now;
  const w1 = isPremium ? plantedAt : (crop.w1 ? Number(crop.w1) : null);
  const w2 = isPremium ? plantedAt : (crop.w2 ? Number(crop.w2) : null);

  // If never watered (and not premium), it is in 'first' watering stage
  if (!w1) {
    return {
      cropName,
      isPremium,
      progressPercent: 0,
      isRipe: false,
      isWithered: false,
      needsWater: true,
      waterStage: 'first',
      requiresSecondWatering,
      readyAt: null,
      witherAt: null,
      witherCountdownFormatted: null,
      isWitherImmune: keepsRipe,
      statusText: 'Needs Water (Planting)'
    };
  }

  // Pre-ripe pause point for long crops needing 2nd watering (at ~75% or last stage before ripe)
  const waitDurationMs = requiresSecondWatering ? Math.round(totalDurationMs * 0.75) : totalDurationMs;
  const firstPhaseElapsed = Math.max(0, now - w1);

  if (requiresSecondWatering && !w2) {
    if (firstPhaseElapsed >= waitDurationMs) {
      // Paused waiting for second watering!
      return {
        cropName,
        isPremium,
        progressPercent: 75,
        isRipe: false,
        isWithered: false,
        needsWater: true,
        waterStage: 'second',
        requiresSecondWatering: true,
        readyAt: null,
        witherAt: null,
        witherCountdownFormatted: null,
        isWitherImmune: keepsRipe,
        statusText: 'Needs 2nd Watering (Stalled)'
      };
    }
    // Growing in first phase
    const progressPercent = Math.min(74, Math.round((firstPhaseElapsed / totalDurationMs) * 100));
    const waitAt = w1 + waitDurationMs;
    return {
      cropName,
      isPremium,
      progressPercent,
      isRipe: false,
      isWithered: false,
      needsWater: false,
      waterStage: null,
      requiresSecondWatering: true,
      readyAt: null,
      waitAt,
      timeUntilSecondWaterFormatted: formatTimeRemaining(Math.max(0, waitAt - now)),
      witherAt: null,
      witherCountdownFormatted: null,
      isWitherImmune: keepsRipe,
      statusText: `Growing (${progressPercent}%)`
    };
  }

  // Final phase or single watering crops
  const effectiveStart = requiresSecondWatering && w2 ? w2 : w1;
  const effectiveDuration = requiresSecondWatering && w2 ? Math.round(totalDurationMs * 0.25) : totalDurationMs;
  const elapsed = Math.max(0, now - effectiveStart);
  const isRipe = elapsed >= effectiveDuration;

  const basePercent = requiresSecondWatering && w2 ? 75 : 0;
  const maxSub = requiresSecondWatering ? 25 : 100;
  const subPercent = Math.min(maxSub, Math.round((elapsed / effectiveDuration) * maxSub));
  const progressPercent = isRipe ? 100 : (basePercent + subPercent);

  const readyAt = effectiveStart + effectiveDuration;
  const witherAt = readyAt + WITHER_CONFIG.witherDurationMs;
  const isWithered = !isPremium && !keepsRipe && isRipe && now >= witherAt;

  let witherCountdownFormatted = null;
  if (isRipe && !isPremium && !keepsRipe) {
    const witherLeftMs = Math.max(0, witherAt - now);
    witherCountdownFormatted = formatTimeRemaining(witherLeftMs);
  }

  return {
    cropName,
    isPremium,
    progressPercent,
    isRipe,
    isWithered,
    needsWater: false,
    waterStage: null,
    requiresSecondWatering,
    readyAt,
    timeUntilRipeFormatted: isRipe ? 'READY' : formatTimeRemaining(Math.max(0, readyAt - now)),
    witherAt: (isPremium || keepsRipe) ? null : witherAt,
    witherCountdownFormatted,
    isWitherImmune: isPremium || keepsRipe,
    statusText: isWithered
      ? 'Withered (Clear with Sickle)'
      : isRipe
        ? (keepsRipe || isPremium ? 'RIPE (Protected)' : `RIPE (Withers in ${witherCountdownFormatted})`)
        : `Growing (${progressPercent}%)`
  };
}

/**
 * Summarizes the current farm plot cells into an aggregated telemetry report.
 */
export function summarizeFarmPlot(cells = [], now = Date.now(), options = {}) {
  const cellList = Array.isArray(cells) ? cells : Object.values(cells || {});
  let plantedCropsCount = 0;
  let ripeCount = 0;
  let needsWaterCount = 0;
  let needsSecondWaterCount = 0;
  let urgentWitherCount = 0;
  const cropSummaries = [];

  for (const c of cellList) {
    if (!c || !c.crop) continue;
    plantedCropsCount++;
    const growth = calculateCropGrowth(c.crop, now, options);
    cropSummaries.push({
      cellIndex: c.cellIndex ?? c.i ?? null,
      ...growth
    });

    if (growth.isWithered) continue;
    if (growth.isRipe) {
      ripeCount++;
      if (!growth.isWitherImmune && growth.witherAt && (growth.witherAt - now <= 3600_000)) {
        urgentWitherCount++;
      }
    } else if (growth.needsWater) {
      needsWaterCount++;
      if (growth.waterStage === 'second') {
        needsSecondWaterCount++;
      }
    }
  }

  return {
    plantedCropsCount,
    ripeCount,
    needsWaterCount,
    needsSecondWaterCount,
    urgentWitherCount,
    crops: cropSummaries
  };
}

/* ======================= AUTOFARM (Environment tab) ======================= */
/* Drives the game's own farm commands (play.act -> commands.js hoe/sow/water/
 * harvest) cell by cell; nothing is faked. A cell snapshot is:
 *   { i, farmable, tilled, premium, crop: null | { name, ripe, needs, withered } }
 * needs: null | 'first' | 'second' (farm.js growth().needs). */

export const AUTOFARM_VERBS = ['harvest', 'water', 'sow', 'hoe'];

/** Hotbar index of the first item whose id matches, or -1. */
export function findSlot(items, match) {
  if (!Array.isArray(items)) return -1;
  const test = typeof match === 'string' ? (id) => id === match : match;
  for (let i = 0; i < items.length; i++) {
    const id = items[i]?.id;
    if (typeof id === 'string' && test(id, i)) return i;
  }
  return -1;
}

export const findToolSlot = (items, tool) => findSlot(items, (id) => id === `tool:${tool}`);
/** First hotbar slot holding sowable seeds ('seed:<index>'), or -1. */
export const findSeedSlot = (items) => findSlot(items, (id) => /^seed:\d+$/.test(id));

/** How many of the item in a slot (default 1; the bag counts stacks in `n`). */
export function slotCount(items, slot) {
  const it = Array.isArray(items) ? items[slot] : null;
  return it ? Math.max(1, Math.floor(it.n ?? 1)) : 0;
}

/**
 * One pass over the field, in the order the loop should fire the commands:
 * harvest frees soil, watering keeps growth moving, sowing fills tilled soil,
 * hoeing turns fresh soil for the next sowing. Withered crops are skipped (the
 * sickle clears them, but that is a decision, not an automat's).
 */
export function planPass(cells, { seeds = 0 } = {}) {
  const list = Array.isArray(cells) ? cells : [];
  const plan = [];
  let seedLeft = Math.max(0, Math.floor(seeds));
  for (const c of list) {
    if (!c || !Number.isInteger(c.i)) continue;
    if (c.crop?.ripe && !c.crop?.withered) plan.push({ cell: c.i, verb: 'harvest' });
  }
  for (const c of list) {
    if (!c || !Number.isInteger(c.i)) continue;
    if (c.crop?.needs && !c.crop?.withered && !c.crop?.ripe) plan.push({ cell: c.i, verb: 'water' });
  }
  for (const c of list) {
    if (!c || !Number.isInteger(c.i)) continue;
    if ((c.premium || c.tilled) && !c.crop && seedLeft > 0) {
      plan.push({ cell: c.i, verb: 'sow' });
      seedLeft--;
    }
  }
  for (const c of list) {
    if (!c || !Number.isInteger(c.i)) continue;
    // a cell that held a crop at snapshot time is already tilled soil: hoeing it
    // would undo the bed. Only truly unturned squares get the hoe.
    if (c.farmable && !c.premium && !c.tilled && !c.crop) plan.push({ cell: c.i, verb: 'hoe' });
  }
  return plan;
}

/** What the next pass will find, for the tab's status line. */
export function passSummary(cells) {
  const list = Array.isArray(cells) ? cells : [];
  return {
    ripe: list.filter((c) => c?.crop?.ripe && !c.crop?.withered).length,
    thirsty: list.filter((c) => c?.crop?.needs && !c.crop?.withered && !c.crop?.ripe).length,
    empty: list.filter((c) => (c?.premium || c?.tilled) && !c?.crop).length,
    unTilled: list.filter((c) => c?.farmable && !c?.premium && !c?.tilled && !c?.crop).length,
    withered: list.filter((c) => c?.crop?.withered).length
  };
}
