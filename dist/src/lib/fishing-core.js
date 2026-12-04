/**
 * fishing-core.js -- Deterministic Fishing Physics, PD Controller & Safety Engine
 * 
 * Implements 100% mathematical parity with Bloomshire's angling mechanics (game/angling.js)
 * and provides a closed-loop PD controller for the Lucky Fish minigame to guarantee
 * >= 85% time in the green zone (2x fish yield), randomized humanized delays,
 * and safety floor evaluation.
 */

export const LUCKY_CONSTANTS = {
  hz: 30,
  ready: 1.2,
  seconds: 7.0,
  readySteps: Math.round(1.2 * 30), // 36
  totalSteps: Math.round((1.2 + 7.0) * 30), // 246
  zone: [0, 0.177, 0.215, 0.25, 0.29],
  charm: [0, 0.185, 0.223, 0.258, 0.298],
  rise: 1.6,
  fall: 1.4,
  drag: 1.5,
  top: 0.9,
  drift: { speed: [0.1, 0.26], turn: [0.5, 1.2] },
  perfect: 0.85,
  good: 0.55,
  minReelDurationMs: 500,
  keysMost: 320
};

export const DEFAULT_FISHING_SETTINGS = {
  autoCastEnabled: true,
  perfectReelEnabled: true,
  luckyFishSolver: true,
  minEnergyReserve: 10,
  stopOnLowDurability: true,
  interCastDelayMinMs: 1500,
  interCastDelayMaxMs: 2800
};

/**
 * Standard needle game band configuration by rod tier (1: Iron, 2: Bronze/Copper, 3: Gold, 4: Amethyst)
 */
export const NEEDLE_BANDS = [0, 0.18, 0.22, 0.26, 0.30];
export const NEEDLE_SLACK = 0.02;

/**
 * Checks if the needle position is inside the green target zone for plain fishing.
 * 
 * @param {number} needlePos Position 0.0 to 1.0 (needle oscillation)
 * @param {number} zoneAt Zone top/center start position (0.0 to 1.0)
 * @param {number} rodTier Tool tier (1 to 4)
 * @param {boolean} [charm=false] Whether Seahorse charm is equipped
 * @returns {boolean} True if needle is within the sweet spot
 */
export function isNeedleInZone(needlePos, zoneAt = 0.4, rodTier = 1, charm = false) {
  const tier = Math.max(1, Math.min(4, Math.floor(+rodTier || 1)));
  let band = NEEDLE_BANDS[tier] ?? 0.18;
  if (charm) {
    band = Math.min(0.35, band * 1.3);
  }
  const minPos = Math.max(0, zoneAt - NEEDLE_SLACK);
  const maxPos = Math.min(1, zoneAt + band + NEEDLE_SLACK);
  return needlePos >= minPos && needlePos <= maxPos;
}

/**
 * Mulberry32 seeded PRNG matching Bloomshire's angling.js
 */
export function seeded(seed) {
  let a = (seed >>> 0);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Computes Lucky Fish cast seed matching game/angling.js
 */
export function luckySeed(playerId, n) {
  let h = 2166136261;
  for (const c of `${playerId}|${n}|lucky`) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Solves a single tick of the Lucky Fish minigame using a predictive PD controller.
 * 
 * @param {Object} state Simulation state: { y, v, c, band }
 * @param {Object} [options]
 * @param {number} [options.dt=1/30] Time delta in seconds
 * @returns {{ hold: boolean, inZone: boolean, error: number, predictedY: number }}
 */
export function solveLuckyStep(state, options = {}) {
  const dt = options.dt ?? (1 / LUCKY_CONSTANTS.hz);
  const y = state.y;
  const v = state.v ?? 0;
  const c = state.c;
  const band = state.band ?? LUCKY_CONSTANTS.zone[1];
  const halfBand = band / 2;

  // Proportional error: difference between target fish center and marker
  const error = c - y;

  // Predictive look-ahead position taking current velocity and drag into account
  // Marker momentum continues for several ticks before reversing
  const dampingFactor = 0.18;
  const predictedY = y + v * dampingFactor;

  // Safe inner target window inside the green band to avoid touching edges
  const margin = Math.min(0.03, halfBand * 0.25);
  const targetLower = c - halfBand + margin;
  const targetUpper = c + halfBand - margin;

  let hold = false;
  if (predictedY < c - margin * 0.5) {
    // Below fish: hold Space to rise
    hold = true;
  } else if (predictedY > c + margin * 0.5) {
    // Above fish: release Space to fall
    hold = false;
  } else {
    // Near center: maintain counter-gravity balance
    // Rise acceleration is 1.6, fall is 1.4. Slightly bias hold to counter falling if moving down.
    hold = v < 0;
  }

  const inZone = y >= (c - halfBand) && y <= (c + halfBand);

  return {
    hold,
    inZone,
    error,
    predictedY
  };
}

/**
 * Simulates a full 8.2-second Lucky Fish minigame from a seed and evaluates the controller.
 * 
 * @param {number} seed Cast seed
 * @param {number} [rodTier=1] Rod tier (1: Iron, 2: Bronze, 3: Gold, 4: Amethyst)
 * @param {boolean} [charm=false] Whether Seahorse charm is equipped
 * @returns {{ share: number, grade: 'perfect'|'good'|'miss', keys: number[], ticks: number, inZoneTicks: number }}
 */
export function simulateLuckyGame(seed, rodTier = 1, charm = false) {
  const tier = Math.max(1, Math.min(4, Math.floor(+rodTier || 1)));
  const band = (charm ? LUCKY_CONSTANTS.charm : LUCKY_CONSTANTS.zone)[tier];
  const rand = seeded(seed);
  const dt = 1 / LUCKY_CONSTANTS.hz;
  const half = band / 2;
  const N = LUCKY_CONSTANTS.totalSteps;
  const readySteps = LUCKY_CONSTANTS.readySteps;

  const s = {
    k: 0,
    y: 0.5,
    v: 0,
    c: 0.5,
    band,
    to: 0.5,
    speed: 0,
    turnAt: readySteps,
    inZone: 0,
    counted: 0
  };

  const keys = [];
  let lastHold = false;

  for (let k = 0; k < N; k++) {
    s.k = k;
    let hold = false;

    if (k >= readySteps) {
      // Fish drift update (exact match to angling.js)
      if (k >= s.turnAt) {
        const D = LUCKY_CONSTANTS.drift;
        s.to = half + rand() * (1 - band);
        s.speed = D.speed[0] + rand() * (D.speed[1] - D.speed[0]);
        s.turnAt = k + Math.max(1, Math.round((D.turn[0] + rand() * (D.turn[1] - D.turn[0])) * LUCKY_CONSTANTS.hz));
      }
      const d = s.to - s.c;
      const m = s.speed * dt;
      s.c += d > m ? m : d < -m ? -m : d;

      // Controller decision
      const decision = solveLuckyStep(s, { dt });
      hold = decision.hold;

      // Physics integration
      s.v += ((hold ? LUCKY_CONSTANTS.rise : -LUCKY_CONSTANTS.fall) - LUCKY_CONSTANTS.drag * s.v) * dt;
      if (s.v > LUCKY_CONSTANTS.top) s.v = LUCKY_CONSTANTS.top;
      else if (s.v < -LUCKY_CONSTANTS.top) s.v = -LUCKY_CONSTANTS.top;

      s.y += s.v * dt;
      if (s.y <= 0) { s.y = 0; if (s.v < 0) s.v = 0; }
      else if (s.y >= 1) { s.y = 1; if (s.v > 0) s.v = 0; }

      s.counted++;
      if (s.y >= s.c - half && s.y <= s.c + half) {
        s.inZone++;
      }
    }

    if (hold !== lastHold) {
      keys.push(k);
      lastHold = hold;
    }
  }

  const share = s.counted ? s.inZone / s.counted : 0;
  const grade = share >= LUCKY_CONSTANTS.perfect ? 'perfect' : share >= LUCKY_CONSTANTS.good ? 'good' : 'miss';

  return {
    share,
    grade,
    keys,
    ticks: s.counted,
    inZoneTicks: s.inZone
  };
}

/**
 * Returns a randomized human-like delay between casts in milliseconds.
 * 
 * @param {number} [minMs=1500] Minimum delay
 * @param {number} [maxMs=2800] Maximum delay
 * @returns {number} Milliseconds to pause
 */
export function getRandomInterCastDelay(minMs = 1500, maxMs = 2800) {
  // Box-Muller approximate Gaussian center to avoid mechanical uniformity
  const u1 = Math.random() || 0.001;
  const u2 = Math.random() || 0.001;
  const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  const mean = (minMs + maxMs) / 2;
  const stdDev = (maxMs - minMs) / 6;
  const sample = Math.round(mean + z0 * stdDev);
  return Math.max(minMs, Math.min(maxMs, sample));
}

/**
 * Pure evaluator for safety thresholds.
 * 
 * @param {number} energy Current player energy
 * @param {number} durability Current rod durability uses remaining
 * @param {boolean} isBagFull Whether hotbar and backpack have 0 free slots
 * @param {boolean} hasHumanCheck Whether the CAPTCHA window is visible
 * @param {Object} [settings=DEFAULT_FISHING_SETTINGS] User settings
 * @returns {{ safe: boolean, reason: null | 'LOW_ENERGY' | 'TOOL_DURABILITY' | 'BAG_FULL' | 'HUMAN_CHECK' }}
 */
export function evaluateSafetyFloor(energy, durability, isBagFull, hasHumanCheck, settings = DEFAULT_FISHING_SETTINGS) {
  if (hasHumanCheck) {
    return { safe: false, reason: 'HUMAN_CHECK' };
  }
  const minEnergy = settings?.minEnergyReserve ?? DEFAULT_FISHING_SETTINGS.minEnergyReserve;
  if (typeof energy === 'number' && energy <= minEnergy) {
    return { safe: false, reason: 'LOW_ENERGY' };
  }
  const stopOnLowDurability = settings?.stopOnLowDurability ?? DEFAULT_FISHING_SETTINGS.stopOnLowDurability;
  if (stopOnLowDurability && typeof durability === 'number' && durability <= 1) {
    return { safe: false, reason: 'TOOL_DURABILITY' };
  }
  if (isBagFull) {
    return { safe: false, reason: 'BAG_FULL' };
  }
  return { safe: true, reason: null };
}

/**
 * Validates whether a proposed reel event satisfies the server timing invariant.
 * 
 * @param {number} castTimestampMs When the cast command was sent
 * @param {number} reelTimestampMs When the reel action is triggered
 * @returns {boolean} True if elapsed duration >= 500ms
 */
export function validateReelTiming(castTimestampMs, reelTimestampMs) {
  return (reelTimestampMs - castTimestampMs) >= LUCKY_CONSTANTS.minReelDurationMs;
}

/**
 * Evaluates instantaneous needle dynamics and server invariants to decide whether to trigger
 * a precision strike within the safe inner core of the green target band.
 * 
 * @param {{ phase?: number, speed?: number, t?: number, pos?: number, velocity?: number }} needleDynamics
 * @param {{ at: number, band: number, slack?: number }} zone
 * @param {{ elapsedCastMs: number, minServerDurationMs?: number }} timing
 * @param {{ coreRatio?: number, dt?: number }} [options]
 * @returns {{
 *   readyToStrike: boolean,
 *   needlePos: number,
 *   predictedNextPos: number,
 *   zoneCenter: number,
 *   distanceFromCenter: number,
 *   inInnerCore: boolean,
 *   elapsedCastMs: number,
 *   serverSafe: boolean,
 *   suppressReason?: 'TOO_EARLY_PASS' | 'OUTSIDE_CORE' | 'HEADED_AWAY'
 * }}
 */
export function evaluatePrecisionStrike(needleDynamics, zone, timing, options = {}) {
  const speed = needleDynamics?.speed ?? 1;
  const dt = options.dt ?? (1 / 60);

  let needlePos;
  let predictedNextPos;

  // When live game needle position (hero.needle()) is provided, use it directly
  // and compute next frame prediction using instantaneous phase without double-advancing with t.
  if (typeof needleDynamics?.pos === 'number') {
    needlePos = needleDynamics.pos;
    if (typeof needleDynamics?.phase === 'number') {
      const nextPhase = needleDynamics.phase + speed * dt;
      predictedNextPos = 0.5 - 0.5 * Math.cos(nextPhase * Math.PI * 2);
    } else if (typeof needleDynamics?.velocity === 'number') {
      predictedNextPos = needlePos + needleDynamics.velocity * dt;
    } else {
      predictedNextPos = needlePos;
    }
  } else {
    // Simulation / synthetic model: calculate phase from phase0 + t * speed
    let totalPhase = needleDynamics?.phase ?? 0;
    if (typeof needleDynamics?.t === 'number' && needleDynamics.t > 0) {
      totalPhase += needleDynamics.t * speed;
    }
    needlePos = 0.5 - 0.5 * Math.cos(totalPhase * Math.PI * 2);
    const nextPhase = totalPhase + speed * dt;
    predictedNextPos = 0.5 - 0.5 * Math.cos(nextPhase * Math.PI * 2);
  }

  const at = zone?.at ?? 0.4;
  const band = zone?.band ?? 0.18;
  const slack = zone?.slack ?? NEEDLE_SLACK;
  const zoneCenter = at + (band / 2);
  const distanceFromCenter = Math.abs(needlePos - zoneCenter);

  // Core ratio defines the inner safe window (default 0.70 of the band)
  const coreRatio = options.coreRatio ?? 0.70;
  const maxDistanceAllowed = (band * coreRatio) / 2;
  const inInnerCore = distanceFromCenter <= maxDistanceAllowed;

  const elapsedCastMs = timing?.elapsedCastMs ?? 0;
  const minServerDurationMs = timing?.minServerDurationMs ?? LUCKY_CONSTANTS.minReelDurationMs;
  const serverSafe = elapsedCastMs >= minServerDurationMs;

  const validNextBand = predictedNextPos >= (at - slack) && predictedNextPos <= (at + band + slack);

  let readyToStrike = false;
  let suppressReason;

  if (!serverSafe) {
    suppressReason = 'TOO_EARLY_PASS';
  } else if (!inInnerCore) {
    suppressReason = 'OUTSIDE_CORE';
  } else if (!validNextBand) {
    suppressReason = 'HEADED_AWAY';
  } else {
    readyToStrike = true;
  }

  return {
    readyToStrike,
    needlePos,
    predictedNextPos,
    zoneCenter,
    distanceFromCenter,
    inInnerCore,
    elapsedCastMs,
    serverSafe,
    ...(suppressReason ? { suppressReason } : {})
  };
}

