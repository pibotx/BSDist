/**
 * injected-bridge.js -- In-Game Execution Context Engine (world: MAIN)
 * 
 * Runs directly inside the Bloomshire web application context.
 * Hooks game state (hero, angling minigames, inventory, energy, location, chest),
 * runs the predictive PD controller at 30Hz for Lucky Fish (2x catch),
 * sweet-spot strike for plain needle fishing, coordinates the auto-cast loop,
 * and provides Set Sail navigation + Open Home Chest action.
 */

(function () {
  'use strict';

  // Spoof localhost check in gamemain.js (line ~392) so window.bloomshire handle is exposed
  const origRegExpTest = RegExp.prototype.test;
  RegExp.prototype.test = function (str) {
    if (this.source && this.source.includes('localhost') && typeof str === 'string' && str.includes('bloomshire')) {
      return true;
    }
    return origRegExpTest.call(this, str);
  };

  const CONSTANTS = {
    hz: 30,
    rise: 1.6,
    fall: 1.4,
    drag: 1.5,
    top: 0.9,
    minReelDurationMs: 500
  };

  let helperActive = false;
  let fishingEnergyAtStart = null;
  let settings = {
    autoCastEnabled: true,
    perfectReelEnabled: true,
    luckyFishSolver: true,
    energyBudget: 20,
    stopOnLowDurability: true,
    syncFishingQuota: true,
    interCastDelayMinMs: 1500,
    interCastDelayMaxMs: 2800
  };

  let sessionStats = {
    totalCasts: 0,
    successfulCatches: 0,
    doubleCatches: 0,
    energySpent: 0,
    lastCastMs: 0
  };

  let isCasting = false;
  let recastTimer = null;
  let safetyPausedReason = null;
  let activeCastStartMs = 0;
  let strikeTriggered = false;
  let isSailing = false;
  let sailingTarget = null;
  // Shared in-flight mutex for every multi-step navigation (Sail / Recall / Boss):
  // double-clicks or overlapping navigations fight over the hero position and the
  // game's transition flags, which is what made the game stop responding.
  let navigationOwner = null;
  let customBossPositions = {};
  let userCheckpoint = null;
  let isGodModeEnabled = false;
  // --- Ephemeral Nonce Bridge Security & Stealth Engine ---
  let bridgeSessionNonce = null;
  let bridgeSessionActive = false;
  let isHurtHookInstalled = false;
  let isActHookInstalled = false;
  let origHurtHeroFn = null;
  let origActFn = null;
  let isFreezeBossEnabled = false;
  let isFreezeSummonsEnabled = false;
  let isFreezeAllEnabled = false;
  let isAutoAttackBossEnabled = false;
  let autoAttackBossTimer = null;
  let autoAtkLastPos = null;
  let autoAtkLastMovedAt = 0;
  let isAutoSkipDialogsEnabled = false;
  let autoSkipDialogsTimer = null;
  let isVacuumFallenStarsEnabled = false;
  let vacuumFallenStarsTimer = null;
  const vacuumStarAttempted = new Map();
  let capturedSkyCall = null;

  (function installSkyCallSocketListener() {
    try {
      const OrigWS = window.WebSocket;
      if (typeof OrigWS !== 'function' || OrigWS.__bsSkyWrapped) return;
      const WrappedWS = function (...args) {
        const ws = new OrigWS(...args);
        try {
          ws.addEventListener('message', (ev) => {
            if (typeof ev?.data !== 'string' || ev.data[0] !== '{') return;
            if (!ev.data.includes('"sky"')) return;
            try {
              const msg = JSON.parse(ev.data);
              if (msg && msg.sky && typeof msg.sky === 'object' && 'call' in msg.sky) {
                capturedSkyCall = msg.sky.call || null;
              }
            } catch (_) {}
          });
        } catch (_) {}
        return ws;
      };
      WrappedWS.prototype = OrigWS.prototype;
      Object.setPrototypeOf(WrappedWS, OrigWS);
      WrappedWS.__bsSkyWrapped = true;
      window.WebSocket = WrappedWS;
    } catch (_) {}
  })();
  let isCombatFreezeInstalled = false;
  let origCombatUpdateFn = null;
  let hookedCombatObj = null;

  function silentAlert(message) {
    if (typeof notifyState === 'function') {
      notifyState('HUD_ALERT', { message });
    }
  }

  function isAuthorizedCommand(data) {
    if (!bridgeSessionActive || !bridgeSessionNonce) return false;
    if (data.nonce !== bridgeSessionNonce) return false;

    // Dual lease internal expiration check
    if (bridgeLeaseExpiresAt !== null && Date.now() >= bridgeLeaseExpiresAt) {
      bridgeSessionActive = false;
      bridgeSessionNonce = null;
      helperActive = false;
      isGodModeEnabled = false;
      if (recastTimer) {
        clearTimeout(recastTimer);
        recastTimer = null;
      }
      return false;
    }

    return true;
  }

  // --- Fortress Private Carrier Observer & Dual Validation Engine ---
  let bridgeLeaseExpiresAt = null;

  async function verifyBridgeLease(lease) {
    if (!lease || typeof lease !== 'object') return false;
    if (!lease.nonce || !lease.signature || !lease.licenseKey) return false;

    // 1. Expiration check
    const now = Date.now();
    if (lease.expiresAt !== null && lease.expiresAt !== undefined && lease.expiresAt !== Infinity) {
      const exp = Number(lease.expiresAt);
      if (Number.isFinite(exp) && now >= exp) return false;
      bridgeLeaseExpiresAt = exp;
    } else {
      bridgeLeaseExpiresAt = null; // Lifetime
    }

    // 2. Cryptographic signature verification (Dual ECDSA P-256 and HMAC-SHA256 support)
    try {
      const normKey = String(lease.licenseKey).trim().toUpperCase();
      const hwid = lease.hwid || '';
      const plan = lease.plan || 'standard';
      const expStr = (lease.expiresAt === null || lease.expiresAt === undefined) ? 'lifetime' : String(lease.expiresAt);
      const data = new TextEncoder().encode(`${normKey}:${hwid}:${plan}:${expStr}`);

      if (typeof lease.signature === 'string' && lease.signature.length === 128) {
        // Modern ECDSA P-256 Asymmetric Verification
        const pubJwk = {
          key_ops: ['verify'],
          ext: true,
          kty: 'EC',
          x: 'OvzIl-zjZ-2FTA_WBEAh0fC0QnNSmiAECZ_IwCTZxjQ',
          y: 'oDFgvlVZ6YQQLVtAbp8Pef3g0TbdNVFxS4PxXybAj28',
          crv: 'P-256'
        };
        const verifyKey = await crypto.subtle.importKey(
          'jwk',
          pubJwk,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        const sigBytes = new Uint8Array(lease.signature.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
        return await crypto.subtle.verify(
          { name: 'ECDSA', hash: { name: 'SHA-256' } },
          verifyKey,
          sigBytes,
          data
        );
      } else if (typeof lease.signature === 'string' && lease.signature.length === 64) {
        // Legacy HMAC-SHA256 Client Salt Verification. The salt is a credential: it is
        // injected at build time from the BLM_LEGACY_SIGN_SECRET environment variable
        // (scripts/build-prod.cjs replaces the placeholder) and is never committed.
        const secret = "";
        if (!secret) return false;
        const hmacKey = await crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(secret),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign']
        );
        const expectedBuf = await crypto.subtle.sign('HMAC', hmacKey, data);
        const expectedHex = Array.from(new Uint8Array(expectedBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
        return expectedHex.toLowerCase() === lease.signature.toLowerCase();
      }
      return false;
    } catch {
      return false;
    }
  }

  async function handleBridgeHandshake(lease) {
    if (!lease || !lease.nonce || typeof lease.nonce !== 'string') return;
    // 1. Arm nonce and session immediately so synchronous commands in the same execution tick are not dropped
    bridgeSessionNonce = lease.nonce;
    bridgeSessionActive = true;

    if (lease.expiresAt !== null && lease.expiresAt !== undefined && lease.expiresAt !== Infinity) {
      const exp = Number(lease.expiresAt);
      if (Number.isFinite(exp)) {
        if (Date.now() >= exp) {
          bridgeSessionNonce = null;
          bridgeSessionActive = false;
          return;
        }
        bridgeLeaseExpiresAt = exp;
      }
    } else {
      bridgeLeaseExpiresAt = null;
    }

    // 2. Validate cryptographic lease signature asynchronously
    if (lease.signature) {
      try {
        await verifyBridgeLease(lease);
      } catch {}
    }
  }

  // Intercept ephemeral self-destructing carrier node (< 1ms lifetime)
  const handshakeObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1 && node.id === '__bs_fortress_carrier') {
          try {
            const raw = node.getAttribute('data-lease');
            if (raw) {
              const lease = JSON.parse(raw);
              handleBridgeHandshake(lease);
            }
          } catch {}
          node.remove(); // Self-destruct immediately
          return;
        }
      }
    }
  });

  if (document.documentElement) {
    handshakeObserver.observe(document.documentElement, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      handshakeObserver.observe(document.documentElement, { childList: true, subtree: true });
    }, { once: true });
  }

  // Nonce Handshake Listener (Fallback for test harness and direct dispatch)
  window.addEventListener('bloomshire:auth_handshake', (e) => {
    const detail = e.detail;
    if (!detail) return;
    handleBridgeHandshake(detail);
  });


  const DIAGNOSTIC_BUFFER_SIZE = 10;
  const diagnosticBuffer = [];

  function addDiagnostic(entry) {
    if (diagnosticBuffer.length >= DIAGNOSTIC_BUFFER_SIZE) {
      diagnosticBuffer.shift();
    }
    diagnosticBuffer.push({
      id: Math.random().toString(36).slice(2, 9),
      timestampMs: Date.now(),
      ...entry
    });
  }

  // Evaluates needle dynamics and server timing invariant for precision striking
  function evaluatePrecisionStrike(needleDynamics, zone, timing, options = {}) {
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
    const slack = zone?.slack ?? 0.02;
    const zoneCenter = at + (band / 2);
    const distanceFromCenter = Math.abs(needlePos - zoneCenter);

    const coreRatio = options.coreRatio ?? 0.70;
    const maxDistanceAllowed = (band * coreRatio) / 2;
    const inInnerCore = distanceFromCenter <= maxDistanceAllowed;

    const elapsedCastMs = timing?.elapsedCastMs ?? 0;
    const minServerDurationMs = timing?.minServerDurationMs ?? CONSTANTS.minReelDurationMs;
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

  // Closed-loop predictive PD controller for Lucky Fish
  function solveLuckyStep(s) {
    const y = s.y;
    const v = s.v ?? 0;
    const c = s.c;
    const band = s.band ?? 0.177;
    const halfBand = band / 2;

    const dampingFactor = 0.18;
    const predictedY = y + v * dampingFactor;
    const margin = Math.min(0.03, halfBand * 0.25);

    let hold = false;
    if (predictedY < c - margin * 0.5) {
      hold = true;
    } else if (predictedY > c + margin * 0.5) {
      hold = false;
    } else {
      hold = v < 0;
    }

    return hold;
  }

  function getRandomDelay(min, max) {
    const u1 = Math.random() || 0.001;
    const u2 = Math.random() || 0.001;
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    const mean = (min + max) / 2;
    const stdDev = (max - min) / 6;
    return Math.max(min, Math.min(max, Math.round(mean + z0 * stdDev)));
  }

  function extractNumeric(val, fallback) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (val && typeof val === 'object') {
      for (const key of ['val', 'current', 'n', 'amount']) {
        if (typeof val[key] === 'number' && Number.isFinite(val[key])) return val[key];
      }
    }
    return fallback;
  }

  function getPlay() {
    return window.bloomshire?.play ?? null;
  }

  // --- Game readiness gate ---
  // The bridge loads at document_start, long before the game engine boots.
  // Hooks and listeners must be installed immediately, but the CPU work (30Hz
  // loop, 1s sync sweeps, 500ms banner poll) only starts once the game is fully
  // loaded: a play handle exists AND a save/doc is resolved.
  let gameReadyFired = false;

  function isGameFullyLoaded() {
    const play = getPlay();
    if (!play) return false;
    if (play.app?.doc || play.session?.save) return true;
    try {
      return Boolean(resolveGameSave(play));
    } catch (_) {
      return false;
    }
  }

  // Universal FP drop tracking: every FP drop in Bloomshire (labor, orders, quests,
  // daily tasks, premium crops, boss chests, arena, dungeon, events, bounties, gifts)
  // adds to save.fp. Wrapping session.act attributes each save.fp delta to its exact
  // command, and polling save.fp catches any passive or server-pushed FP award.
  let chestFpTotal = 0;
  let chestFpLastGain = 0;
  let sessionPrizeFp = 0;

  const FP_PAY_CMDS = new Set(['chest.open', 'arena.prize', 'dungeon.prize', 'event.claim', 'bounty.give', 'boss.prize']);
  const FP_TRACKER_STORAGE_KEY = 'bs_fp_tracker_v1';
  const FP_ACTION_LABELS = {
    'harvest': 'Farming',
    'chop': 'Woodcutting',
    'mine': 'Mining',
    'forage': 'Foraging',
    'net': 'Bug Catching',
    'reel': 'Fishing',
    'kill': 'Combat',
    'order.fill': 'Orders',
    'orders.fill': 'Orders',
    'orders.deliver': 'Orders',
    'quest.turnIn': 'Quests',
    'quest.claim': 'Quests',
    'daily.claim': 'Daily Task',
    'daily.bonus': 'Daily Bonus',
    'chest.open': 'Boss Chest',
    'boss.prize': 'Boss Prize',
    'arena.prize': 'Colosseum',
    'dungeon.prize': 'Dungeon',
    'event.claim': 'Event',
    'bounty.give': 'Bounty',
    'town.give': 'Town Project',
    'project.give': 'Town Project',
    'voyage.claim': 'Voyage',
    'ship.claim': 'Voyage',
    'pirates.claim': 'Pirates',
    'isle.claim': 'Island',
    'gift.claim': 'Inbox Gift',
    'passive': 'Other / Server'
  };

  function labelForFpAction(cmd) {
    if (!cmd) return 'Other / Server';
    if (FP_ACTION_LABELS[cmd]) return FP_ACTION_LABELS[cmd];
    const clean = String(cmd).replace(/[._-]+/g, ' ').trim();
    return clean ? clean.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Other / Server';
  }

  function roundFp(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function readSaveFpBalance(play) {
    const p = play || getPlay();
    const saveDoc = p?.localSave?.() ?? p?.session?.save ?? null;
    const raw = saveDoc?.fp ?? p?.ctx?.save?.fp;
    if (raw === null || raw === undefined) return null;
    const num = Number(raw);
    return Number.isFinite(num) ? roundFp(num) : null;
  }

  function pickNewestDayStamp(dayStamp, boardDay) {
    const hasDay = dayStamp !== null && dayStamp !== undefined && dayStamp !== '';
    const hasBoard = boardDay !== null && boardDay !== undefined && boardDay !== '';
    if (hasDay && hasBoard) {
      if (typeof dayStamp === 'number' && typeof boardDay === 'number') {
        return Math.max(dayStamp, boardDay);
      }
      const sDay = String(dayStamp);
      const sBoard = String(boardDay);
      if (typeof dayStamp === typeof boardDay) {
        return sDay >= sBoard ? dayStamp : boardDay;
      }
      return dayStamp;
    }
    return hasDay ? dayStamp : (hasBoard ? boardDay : null);
  }

  function readActiveFpDay(play) {
    const p = play || getPlay();
    const saveDoc = p?.localSave?.() ?? p?.session?.save ?? null;
    const dayStamp = saveDoc?.fpDay?.day ?? p?.ctx?.save?.fpDay?.day ?? null;
    const boardDay = cachedDailyBoard?.day ?? saveDoc?.daily?.day ?? p?.app?.session?.save?.daily?.day ?? null;
    return pickNewestDayStamp(dayStamp, boardDay) ?? Math.floor(Date.now() / 86400000);
  }

  function loadFpTrackerState() {
    const empty = { day: null, total: 0, lastSeenBalance: null, lastGain: 0, lastAction: null, lastLabel: null, lastAt: 0, seq: 0, byAction: {}, recent: [] };
    try {
      const raw = localStorage.getItem(FP_TRACKER_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return empty;
      return {
        day: parsed.day ?? null,
        total: Math.max(0, roundFp(parsed.total)),
        lastSeenBalance: typeof parsed.lastSeenBalance === 'number' && Number.isFinite(parsed.lastSeenBalance) ? roundFp(parsed.lastSeenBalance) : null,
        lastGain: Math.max(0, roundFp(parsed.lastGain)),
        lastAction: typeof parsed.lastAction === 'string' ? parsed.lastAction : null,
        lastLabel: typeof parsed.lastLabel === 'string' ? parsed.lastLabel : null,
        lastAt: Number(parsed.lastAt) || 0,
        seq: Math.max(0, Math.floor(Number(parsed.seq) || 0)),
        byAction: parsed.byAction && typeof parsed.byAction === 'object' ? parsed.byAction : {},
        recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, 15) : []
      };
    } catch (_) {
      return empty;
    }
  }

  function saveFpTrackerState(st) {
    try {
      localStorage.setItem(FP_TRACKER_STORAGE_KEY, JSON.stringify(st));
    } catch (_) {}
  }

  let fpTracker = loadFpTrackerState();
  let sessionRealFpTotal = 0;
  let pendingAttributedFp = 0;

  function ensureFpTrackerDay(day, currentBalance) {
    if (day === null || day === undefined) return;
    if (fpTracker.day !== day) {
      fpTracker.day = day;
      fpTracker.total = 0;
      fpTracker.lastGain = 0;
      fpTracker.lastAction = null;
      fpTracker.lastLabel = null;
      fpTracker.lastAt = 0;
      fpTracker.byAction = {};
      fpTracker.recent = [];
      chestFpTotal = 0;
      chestFpLastGain = 0;
      if (typeof currentBalance === 'number') fpTracker.lastSeenBalance = currentBalance;
      saveFpTrackerState(fpTracker);
    }
  }

  function recordFpDrop(amount, cmd, newBalance = null, day = null) {
    const gain = roundFp(amount);
    if (!(gain > 0)) return false;
    const activeDay = day ?? readActiveFpDay();
    if (activeDay !== null && activeDay !== undefined) {
      ensureFpTrackerDay(activeDay, newBalance);
    }
    const actionKey = cmd || 'passive';
    const label = labelForFpAction(actionKey);
    const now = Date.now();
    fpTracker.total = roundFp(fpTracker.total + gain);
    fpTracker.lastGain = gain;
    fpTracker.lastAction = actionKey;
    fpTracker.lastLabel = label;
    fpTracker.lastAt = now;
    fpTracker.seq = (fpTracker.seq || 0) + 1;
    if (typeof newBalance === 'number') fpTracker.lastSeenBalance = newBalance;

    const bucket = fpTracker.byAction[label] || { total: 0, count: 0, lastAmount: 0, lastAt: 0 };
    bucket.total = roundFp(bucket.total + gain);
    bucket.count = (bucket.count || 0) + 1;
    bucket.lastAmount = gain;
    bucket.lastAt = now;
    fpTracker.byAction[label] = bucket;

    fpTracker.recent = [{ cmd: actionKey, label, amount: gain, at: now }, ...(fpTracker.recent || [])].slice(0, 15);
    sessionRealFpTotal = roundFp(sessionRealFpTotal + gain);
    saveFpTrackerState(fpTracker);
    return true;
  }

  function syncSaveFpPoll(currentBalance, activeDay) {
    if (typeof currentBalance !== 'number' || !Number.isFinite(currentBalance)) return;
    ensureFpTrackerDay(activeDay, currentBalance);
    if (fpTracker.lastSeenBalance === null) {
      fpTracker.lastSeenBalance = currentBalance;
      saveFpTrackerState(fpTracker);
      return;
    }
    if (currentBalance > fpTracker.lastSeenBalance) {
      let delta = roundFp(currentBalance - fpTracker.lastSeenBalance);
      fpTracker.lastSeenBalance = currentBalance;
      if (pendingAttributedFp > 0) {
        const covered = Math.min(delta, pendingAttributedFp);
        delta = roundFp(delta - covered);
        pendingAttributedFp = roundFp(pendingAttributedFp - covered);
      }
      if (delta > 0) {
        recordFpDrop(delta, 'passive', currentBalance, activeDay);
      } else {
        saveFpTrackerState(fpTracker);
      }
    } else if (currentBalance < fpTracker.lastSeenBalance) {
      fpTracker.lastSeenBalance = currentBalance;
      saveFpTrackerState(fpTracker);
    }
  }

  let fpPollFollowupTimer = null;
  function scheduleFpPollFollowup(play) {
    if (fpPollFollowupTimer) clearTimeout(fpPollFollowupTimer);
    fpPollFollowupTimer = setTimeout(() => {
      fpPollFollowupTimer = null;
      const prevSeq = fpTracker.seq || 0;
      const bal = readSaveFpBalance(play);
      if (typeof bal === 'number') syncSaveFpPoll(bal, readActiveFpDay(play));
      if ((fpTracker.seq || 0) !== prevSeq) notifyState('ENERGY_UPDATED');
    }, 500);
  }

  function recordChestFp(result, cmd, beforeFp, play) {
    const afterFp = readSaveFpBalance(play);
    const saveDelta = (typeof beforeFp === 'number' && typeof afterFp === 'number' && afterFp > beforeFp)
      ? roundFp(afterFp - beforeFp)
      : 0;
    const resFp = Math.max(0, roundFp(result?.fp));
    let recorded = false;

    if (saveDelta > 0) {
      const effective = pendingAttributedFp > 0 ? Math.max(0, roundFp(saveDelta - Math.min(saveDelta, pendingAttributedFp))) : saveDelta;
      if (pendingAttributedFp > 0) {
        pendingAttributedFp = roundFp(pendingAttributedFp - Math.min(saveDelta, pendingAttributedFp));
      }
      if (effective > 0) {
        recorded = recordFpDrop(effective, cmd, afterFp);
      } else {
        fpTracker.lastSeenBalance = afterFp;
        saveFpTrackerState(fpTracker);
      }
    } else if (resFp > 0) {
      pendingAttributedFp = roundFp(pendingAttributedFp + resFp);
      recorded = recordFpDrop(resFp, cmd, null);
    } else {
      scheduleFpPollFollowup(play);
    }

    const prizeFp = saveDelta > 0 ? saveDelta : resFp;
    if (prizeFp > 0 && FP_PAY_CMDS.has(cmd)) {
      sessionPrizeFp = roundFp(sessionPrizeFp + prizeFp);
      chestFpTotal = roundFp(chestFpTotal + prizeFp);
      chestFpLastGain = prizeFp;
    }
    if (recorded || (prizeFp > 0 && FP_PAY_CMDS.has(cmd))) {
      notifyState('ENERGY_UPDATED');
    }
  }

  function installChestFpHook() {
    const play = getPlay();
    const session = play?.session;
    if (!session) return;
    const wrapMethod = (methodName, flagName) => {
      if (typeof session[methodName] !== 'function' || session[flagName]) return;
      session[flagName] = true;
      const orig = session[methodName].bind(session);
      session[methodName] = function (cmd, args, ...rest) {
        const beforeFp = readSaveFpBalance(play);
        const r = orig(cmd, args, ...rest);
        try {
          if (r && typeof r.then === 'function') {
            r.then((res) => recordChestFp(res, cmd, beforeFp, play)).catch(() => {});
          } else {
            recordChestFp(r, cmd, beforeFp, play);
          }
        } catch (_) {}
        return r;
      };
    };
    wrapMethod('act', '__bsChestFpHooked');
    wrapMethod('ask', '__bsAskFpHooked');
  }

  function onGameFullyLoaded() {
    if (gameReadyFired) return;
    gameReadyFired = true;
    try {
      installChestFpHook();
    } catch (_) {}
    startBridgeLoops();
    try {
      notifyState('GAME_READY');
    } catch (_) {}
  }

  function startWhenGameFullyLoaded() {
    if (gameReadyFired) return;
    if (isGameFullyLoaded()) {
      onGameFullyLoaded();
      return;
    }
    const poll = setInterval(() => {
      if (isGameFullyLoaded()) {
        clearInterval(poll);
        onGameFullyLoaded();
      }
    }, 300);
    // Fallback: if the handle never appears (game failed / blocked), start after
    // 30s anyway so the HUD can surface its "handle not exposed" state.
    setTimeout(() => {
      clearInterval(poll);
      onGameFullyLoaded();
    }, 30000);
  }

  function getHero() {
    return getPlay()?.hero ?? null;
  }

  function getLocationState() {
    const play = getPlay();
    const doc = play?.app?.doc ?? null;
    const rawId = String(doc?.id || play?.localSave?.()?.where || '').trim();
    const rawName = String(doc?.name || '').trim();
    const region = String(doc?.region || '').trim().toLowerCase();
    const lowerId = rawId.toLowerCase();

    if (!rawId) {
      return {
        ready: false,
        mapId: '',
        mapName: 'Unknown',
        isHomeIsland: false,
        isBloomshire: false,
        isInterior: false,
        homeMapId: 'home_island',
        bloomshireMapId: 'bloomshire',
        isSailing,
        sailingTarget
      };
    }

    const isHomeIsland = lowerId === 'home_island';
    const isBloomshire = lowerId === 'bloomshire' || (region === 'town' && lowerId !== 'whisperwood' && lowerId !== 'stonepeak' && region !== 'interiors' && !lowerId.startsWith('interior_'));
    const isInterior = region === 'interiors' || lowerId.startsWith('interior_') || lowerId.startsWith('cave_');

    let mapName = rawName ? rawName.replace(/\s*\(inside\)\s*$/i, '').trim() : rawId;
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
      mapId: rawId,
      mapName,
      isHomeIsland,
      isBloomshire,
      isInterior,
      homeMapId: 'home_island',
      bloomshireMapId: 'bloomshire',
      isSailing,
      sailingTarget
    };
  }

  const navSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const navWaitFor = async (cond, timeout, step = 100) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (cond()) return true;
      await navSleep(step);
    }
    return cond();
  };
  // The game gates all input while crossing || travelling: wait out any in-flight
  // transition instead of fighting it (racing it freezes input).
  async function waitForTransitionFree(play, timeout = 4000) {
    return navWaitFor(() => Boolean(play && !play.crossing && !play.travelling), timeout);
  }
  // Safety net: never leave the game's transition flags stuck or the veil down,
  // or the game stops responding to all input (it gates input on crossing || travelling)
  function clearTransitionFlags(p) {
    try {
      if (!p) return;
      p.crossing = false;
      p.travelling = false;
      (p.veil || document.querySelector('#playOverlay .play-veil, .play-veil'))?.classList.remove('on');
    } catch (_) {
      // never let cleanup throw
    }
  }
  function tryBeginNavigation(token) {
    if (navigationOwner) return false;
    navigationOwner = token;
    return true;
  }
  function endNavigation(token) {
    if (navigationOwner === token) navigationOwner = null;
  }

  async function executeSetSail(destination, options = {}) {
    const play = getPlay();
    if (!play) {
      notifyState('SAIL_RESULT', { success: false, message: 'Game client not ready yet' });
      return;
    }
    if (isSailing) {
      if (!options.nested) notifyState('SAIL_RESULT', { success: false, message: 'Already setting sail — try again in a moment' });
      return;
    }
    // Nested calls (Recall / Boss navigation) already hold the shared navigation lock
    if (!options.nested && !tryBeginNavigation('sail')) {
      notifyState('SAIL_RESULT', { success: false, message: 'Another navigation is in progress — try again in a moment' });
      return;
    }

    const wantHome = destination === 'home' || destination === 'home_island' || String(destination).toLowerCase().includes('home');
    const targetId = wantHome ? 'home_island' : 'bloomshire';
    const targetLabel = wantHome ? 'Home Island' : 'Bloomshire';

    isSailing = true;
    sailingTarget = wantHome ? 'home' : 'bloomshire';
    notifyState('SAIL_STARTED', { targetMapId: targetId, targetLabel, sailingTarget });

    const isOnTarget = () => {
      const id = String(play.app?.doc?.id || '').toLowerCase();
      // Bloomshire only: in a home-based world the spawn map is the player's own
      // island, and matching it reported "already at Bloomshire" from there.
      return (wantHome && id === 'home_island') || (!wantHome && id === 'bloomshire');
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const waitFor = async (cond, timeout, step = 100) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (cond()) return true;
        await sleep(step);
      }
      return cond();
    };

    try {
      // Already on the requested map? Do nothing -- without this, the zone search below
      // falls back to the only boat on the map (which leads to the OTHER island) and
      // "Sail to Bloomshire" while in Bloomshire would sail you Home.
      // (Must stay inside try: an early return before the finally left isSailing true
      // and the navigation lock held forever, wedging every later navigation.)
      if (isOnTarget()) {
        notifyState('SAIL_RESULT', {
          success: true,
          targetMapId: targetId,
          targetLabel,
          message: `You're already at ${targetLabel}`
        });
        return;
      }

      // If the game is mid-transition of its own, let it finish rather than fighting it
      // (the game gates all input while crossing || travelling, so racing it freezes input)
      if (play.crossing || play.travelling) {
        const free = await waitFor(() => !play.crossing && !play.travelling, 4000);
        if (!free) {
          notifyState('SAIL_RESULT', { success: false, message: 'Game is busy — try again in a moment' });
          return;
        }
      }

      // Step 1: If currently inside an interior (cottage, general store, bakery, etc.), step outside first
      const currentDoc = play.app?.doc;
      const currentMapId = String(currentDoc?.id || '').toLowerCase();
      const isInterior = (currentDoc?.region === 'interiors') || currentMapId.startsWith('interior_') || currentMapId.startsWith('cave_');

      if (isInterior && Array.isArray(currentDoc?.zones)) {
        const exitDoor = currentDoc.zones.find((z) => (z?.tags ?? []).includes('exit') && (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')))
          || currentDoc.zones.find((z) => (z?.tags ?? []).includes('exit'))
          || currentDoc.zones.find((z) => (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')));

        if (exitDoor && typeof play.travel === 'function') {
          silentAlert('Stepping outside...');
          await play.travel(exitDoor);
          // Wait until the map actually changed (not a fixed delay) before looking for the boat
          await waitFor(() => String(play.app?.doc?.id || '').toLowerCase() !== currentMapId, 2000);
        }
      }

      // Stepping out can already be the whole journey (sailing home from the cottage),
      // and a boat cannot be boarded from indoors: stop cleanly instead of fabricating
      // a boat zone and crossing from inside a building.
      if (isOnTarget()) {
        if (typeof play.clampCam === 'function') play.clampCam();
        notifyState('SAIL_RESULT', {
          success: true,
          targetMapId: targetId,
          targetLabel,
          message: `Arrived at ${targetLabel}!`
        });
        return;
      }
      {
        const stillDoc = play.app?.doc;
        const stillId = String(stillDoc?.id || '').toLowerCase();
        const stillInside = (stillDoc?.region === 'interiors') || stillId.startsWith('interior_') || stillId.startsWith('cave_');
        if (stillInside) {
          notifyState('SAIL_RESULT', { success: false, message: 'Step outside first — a boat cannot be boarded from indoors' });
          return;
        }
      }

      // Going home: reach the Bloomshire dock first and row from there, the game's own
      // route, instead of launching a boat from whatever inland map we stand on.
      if (wantHome) {
        const hereId = String(play.app?.doc?.id || '').toLowerCase();
        if (hereId !== 'bloomshire') {
          silentAlert('Heading for the Bloomshire dock...');
          const door = findDoorLeadingTo(play.app?.doc?.zones, 'bloomshire');
          let onBloomshire = false;
          if (door && typeof play.travel === 'function') {
            await play.travel(door);
            onBloomshire = await waitFor(() => String(play.app?.doc?.id || '').toLowerCase() === 'bloomshire', 2500);
          }
          if (!onBloomshire) {
            onBloomshire = await syncOpenMapWithServer(play, 'bloomshire');
          }
          await waitForTransitionFree(play);
          if (!onBloomshire) {
            notifyState('SAIL_RESULT', { success: false, message: 'Could not reach the Bloomshire dock — try again in a moment' });
            return;
          }
          // Stand at the dock itself rather than the map's spawn point
          const dockZones = Array.isArray(play.app?.doc?.zones) ? play.app.doc.zones : [];
          const dock = dockZones.find((z) => (z?.tags ?? []).includes('boat') && (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:home')))
            || dockZones.find((z) => (z?.tags ?? []).includes('boat'));
          if (dock) {
            if (!Number.isFinite(dock.w)) dock.w = dock.width ?? 32;
            if (!Number.isFinite(dock.h)) dock.h = dock.height ?? 32;
            landHeroAt(play, dock.x + dock.w / 2, dock.y + dock.h - 6);
          }
        }
      }

      // Step 2: Locate or synthesize target boat zone on current outdoor map
      const outdoorDoc = play.app?.doc;
      const zones = Array.isArray(outdoorDoc?.zones) ? outdoorDoc.zones : [];

      let targetZone = null;
      if (wantHome) {
        // Heading home: find boat zone leading to home_island (exclude golden boat and ship)
        targetZone = zones.find((z) => {
          const tags = z?.tags ?? [];
          const toTag = tags.find((t) => typeof t === 'string' && t.startsWith('to:'));
          const to = toTag ? toTag.slice(3) : null;
          return tags.includes('boat') && (to === 'home_island' || /^home_/.test(to || ''));
        }) || zones.find((z) => {
          const tags = z?.tags ?? [];
          return tags.includes('boat') && !tags.includes('golden') && !tags.includes('ship');
        }) || zones.find((z) => {
          const tags = z?.tags ?? [];
          return tags.includes('to:home_island');
        });
      } else {
        // Heading to Bloomshire town: find boat zone leading to bloomshire
        targetZone = zones.find((z) => {
          const tags = z?.tags ?? [];
          const toTag = tags.find((t) => typeof t === 'string' && t.startsWith('to:'));
          const to = toTag ? toTag.slice(3) : null;
          return tags.includes('boat') && (to === 'bloomshire' || /^bloomshire/.test(to || ''));
        }) || zones.find((z) => {
          const tags = z?.tags ?? [];
          return tags.includes('boat') && !tags.includes('golden') && !tags.includes('ship');
        }) || zones.find((z) => {
          const tags = z?.tags ?? [];
          return tags.includes('to:bloomshire');
        });
      }

      // Fallback synthetic zone if no zone object exists
      if (!targetZone) {
        const hero = getHero();
        targetZone = {
          id: `ext_sail_${targetId}`,
          tags: ['boat', `to:${targetId}`],
          x: hero?.x ?? 0,
          y: hero?.y ?? 0,
          w: 32,
          h: 32
        };
      }

      // Ensure targetZone has required tags for doorTarget() resolution
      if (!Array.isArray(targetZone.tags)) {
        targetZone.tags = ['boat', `to:${targetId}`];
      } else {
        if (!targetZone.tags.includes('boat')) targetZone.tags.push('boat');
        if (!targetZone.tags.some((t) => typeof t === 'string' && t.startsWith('to:'))) {
          targetZone.tags.push(`to:${targetId}`);
        }
      }

      // Position hero cleanly onto the boat deck so the game sees them at the pier
      const tzRect = zoneRect(targetZone);
      const zx = tzRect.x + tzRect.w / 2;
      const zy = tzRect.y + tzRect.h / 2;
      if (play.hero) {
        play.hero.x = zx;
        play.hero.y = zy;
      }
      if (typeof play.x === 'number') {
        play.x = zx;
        play.y = zy;
      }
      try { play.liveAgain?.(); } catch {}

      // Make sure the game's own crossing can run (play.cross refuses while these are set)
      play.crossing = false;
      play.travelling = false;

      // Step 3: play.cross(targetZone) is the game's authentic rowing crossing -- it fades the veil,
      // plays the rowing audio, sends act('travel'), opens the map and always clears its own flags.
      // Never set play.crossing by hand: the game's cross() early-returns while it is set, leaving
      // the flags stuck and the game deaf to input.
      let crossed = false;
      if (typeof play.cross === 'function') {
        try {
          await play.cross(targetZone);
          crossed = true;
        } catch (crossErr) {
          // Fall through to the fallbacks below
        }
      }

      // Give the game's own crossing a moment to land (it sleeps ~1.25s internally before openMap)
      if (!(crossed && (await waitFor(isOnTarget, 2500)))) {
        try {
          if (typeof play.travel === 'function') {
            await play.travel(targetZone);
          }
        } catch (travelErr) {
          // Fall through to manual openMap fallback
        }
        if (!(await waitFor(isOnTarget, 2500))) {
          let travelOk = true;
          if (typeof play.act === 'function') {
            const r = play.act('travel', { to: targetId });
            if (r && r.ok === false) travelOk = false;
          } else if (typeof play.session?.act === 'function') {
            const r = play.session.act('travel', { to: targetId });
            if (r && r.ok === false) travelOk = false;
          }
          if (travelOk && typeof play.app?.openMap === 'function') {
            await play.app.openMap(targetId);
          }
          if (typeof play.build === 'function') {
            play.build();
          }
          if (typeof play.arriveByBoat === 'function') {
            play.arriveByBoat();
          }
          await waitFor(isOnTarget, 2000);
        }
      }

      if (typeof play.clampCam === 'function') {
        play.clampCam();
      }

      const arrived = isOnTarget();

      notifyState('SAIL_RESULT', {
        success: arrived,
        targetMapId: targetId,
        targetLabel,
        message: arrived ? `Arrived at ${targetLabel}!` : `Sailed to ${targetLabel}`
      });
    } catch (err) {
      notifyState('SAIL_RESULT', {
        success: false,
        message: err?.message || 'Set Sail failed'
      });
    } finally {
      // Safety net: never leave the game's transition flags stuck or the veil down,
      // or the game stops responding to all input (it gates input on crossing || travelling)
      clearTransitionFlags(getPlay());
      if (!options.nested) endNavigation('sail');
      isSailing = false;
      sailingTarget = null;
      notifyState('LOCATION_UPDATED');
    }
  }

  async function executeRecall() {
    const play = getPlay();
    if (!play) {
      notifyState('RECALL_RESULT', { success: false, message: 'Game client not ready yet' });
      return;
    }
    if (!tryBeginNavigation('recall')) {
      notifyState('RECALL_RESULT', { success: false, message: 'Another navigation is in progress — try again in a moment' });
      return;
    }

    try {
      notifyState('RECALL_STARTED', { message: 'Recalling to the Seed Shop in Bloomshire...' });
      silentAlert('Recalling to the Seed Shop...');

      // Let any in-game transition finish before acting: play.travel refuses while
      // crossing || travelling are set, and a mid-flight teleport strands the hero
      if (!(await waitForTransitionFree(play))) {
        notifyState('RECALL_RESULT', { success: false, message: 'Game is busy — try again in a moment' });
        return;
      }

      // Recall lands in front of the Seed Shop (3193, 2159; legacy Bank spot 3498, 2420)
      const nav = await navigateToTarget(play, {
        map: 'bloomshire',
        x: 3193,
        y: 2159
      });
      if (!nav.ok) {
        notifyState('RECALL_RESULT', {
          success: false,
          message: nav.reason || 'Could not reach Bloomshire — try again in a moment'
        });
        return;
      }

      notifyState('RECALL_RESULT', {
        success: true,
        message: 'Arrived at the Seed Shop in Bloomshire!'
      });
      silentAlert('Back at the Seed Shop!');
    } catch (err) {
      notifyState('RECALL_RESULT', {
        success: false,
        message: err?.message || 'Recall failed'
      });
    } finally {
      clearTransitionFlags(getPlay());
      endNavigation('recall');
      notifyState('LOCATION_UPDATED');
    }
  }

  // Town teleporter: reach a town's map (sailing / exiting interiors as needed)
  // and drop the hero at its arrival coords. Same navigation pipeline as Recall.
  // Coords are the centre of each region's box on the joined Bloomshire map
  // (game adventure text), except Bloomshire Town which drops at the Seed Shop.
  const TOWN_TELEPORTS = [
    { id: 'home', name: 'Home Island', map: 'home_island', x: null, y: null },
    { id: 'bloomshire', name: 'Bloomshire Dock', map: 'bloomshire', x: 2720, y: 2796 },
    { id: 'seed_shop', name: 'Seed Shop', map: 'bloomshire', x: 3193, y: 2159 },
    { id: 'general_store', name: 'General Store', map: 'bloomshire', x: 2745, y: 2120 },
    { id: 'bakery', name: 'Bakery', map: 'interior_bakery', viaMap: 'bloomshire', x: null, y: null },
    { id: 'carpenter', name: 'Carpenter', map: 'interior_carpenter', viaMap: 'bloomshire', doorAliases: ['interior_carpenter', 'carpenter', 'interior_workshop', 'workshop', 'pell'], x: null, y: null },
    { id: 'gloom', name: 'The Gloom Cave', map: 'stonepeak', x: 1257, y: 904 },
    { id: 'vault', name: 'The Sunken Vault Entrance', map: 'stonepeak', x: null, y: null, besideDoorTag: 'to:cave_vault' },
    { id: 'southvale', name: 'The Southvale', map: 'bloomshire', x: 3072, y: 4544 },
    { id: 'bay', name: 'Bloomshire Bay', map: 'bloomshire', x: 3463, y: 6776 }
  ];

  function zoneRect(z) {
    return {
      x: Number.isFinite(z?.x) ? z.x : 0,
      y: Number.isFinite(z?.y) ? z.y : 0,
      w: Number.isFinite(z?.w) ? z.w : (Number.isFinite(z?.width) ? z.width : 32),
      h: Number.isFinite(z?.h) ? z.h : (Number.isFinite(z?.height) ? z.height : 32)
    };
  }

  async function syncOpenMapWithServer(play, targetMap) {
    if (!play || !targetMap || typeof play.app?.openMap !== 'function') return false;
    const want = String(targetMap).toLowerCase();
    let travelOk = true;
    try {
      if (typeof play.act === 'function') {
        const r = play.act('travel', { to: targetMap });
        if (r && r.ok === false) travelOk = false;
      } else if (typeof play.session?.act === 'function') {
        const r = play.session.act('travel', { to: targetMap });
        if (r && r.ok === false) travelOk = false;
      }
    } catch (_) {}
    if (!travelOk) return false;
    try {
      await play.app.openMap(targetMap);
      if (typeof play.artIn === 'function' && play.app?.doc) {
        await play.artIn(play.app.doc);
      }
      if (typeof play.build === 'function') play.build();
      try {
        const save = play.localSave?.();
        if (save && String(play.app?.doc?.id || '').toLowerCase() === want) save.where = play.app.doc.id;
      } catch (_) {}
      return await navWaitFor(() => String(play.app?.doc?.id || '').toLowerCase() === want, 3000);
    } catch (_) {
      return false;
    }
  }

  // Land the hero at (x, y) safely: coords that sit inside a door zone are
  // re-triggered by the game's checkDoor() on the next walk step -- you enter a
  // building and are bounced straight out (the "rubberband"). Land on clear ground
  // beside the door instead, and stamp arrivedAt so the game's own door check does
  // not fire until you step off and back. Used by town TP, checkpoint and custom TP.
  function landHeroAt(play, x, y) {
    const doc = play?.app?.doc;
    let lx = x, ly = y;

    // Stay inside the map: past its edge every step is blocked, so the hero would
    // land somewhere the controls can never walk it back from.
    if (Number.isFinite(play.mapW) && Number.isFinite(play.mapH)) {
      lx = Math.min(Math.max(lx, 8), Math.max(8, play.mapW - 8));
      ly = Math.min(Math.max(ly, 8), Math.max(8, play.mapH - 8));
    }
    // On solid ground with all four sides blocked (inside a wall or a cliff): the
    // game's own freeNear() finds the nearest clear spot instead of a stranded hero.
    if (typeof play.blocked === 'function' && typeof play.freeNear === 'function'
        && play.blocked(lx, ly) && play.blocked(lx + 24, ly) && play.blocked(lx - 24, ly)
        && play.blocked(lx, ly + 24) && play.blocked(lx, ly - 24)) {
      const free = play.freeNear(lx, ly);
      if (Array.isArray(free) && Number.isFinite(free[0]) && Number.isFinite(free[1])) { lx = free[0]; ly = free[1]; }
    }

    const doorZone = (doc?.zones ?? []).find((z) => {
      const tags = z?.tags ?? [];
      if (!tags.some((t) => typeof t === 'string' && t.startsWith('to:')) || tags.includes('boat')) return false;
      const zw = z.w ?? z.width ?? 32;
      const zh = z.h ?? z.height ?? 32;
      return lx >= z.x && lx < z.x + zw && ly >= z.y && ly < z.y + zh;
    });
    if (doorZone) {
      const zw = doorZone.w ?? doorZone.width ?? 32;
      const zh = doorZone.h ?? doorZone.height ?? 32;
      const cy = doorZone.y + zh / 2;
      const spots = [
        [doorZone.x + zw / 2, doorZone.y + zh + 10, 'down'],
        [doorZone.x + zw / 2, doorZone.y - 6, 'up'],
        [doorZone.x - 10, cy, 'left'],
        [doorZone.x + zw + 10, cy, 'right']
      ];
      for (const [sx, sy] of spots) {
        if (typeof play.blocked === 'function' && play.blocked(sx, sy)) continue;
        if (typeof play.doorAt === 'function' && play.doorAt(sx, sy)) continue;
        lx = sx; ly = sy; break;
      }
    }
    if (play.hero) {
      try { play.hero.endPose?.(); } catch {}
      play.hero.x = lx;
      play.hero.y = ly;
      play.hero.facing = 'down';
      // The ground under the hero changed: foot/swim follows it, as the game's own
      // landed() does -- otherwise a jump onto water leaves the hero in foot mode
      // (and a jump out of it leaves it swimming on dry land).
      try {
        if (typeof play.heroEnv === 'function') play.hero.env = play.heroEnv();
        if (typeof play.isWater === 'function' && play.hero.mode === 'swim' && !play.isWater(lx, ly)) play.hero.mode = 'foot';
        else if (play.hero.mode && play.hero.mode !== 'foot' && play.hero.mode !== 'swim') play.hero.mode = 'foot';
      } catch {}
    }
    if (typeof play.x === 'number') {
      play.x = lx;
      play.y = ly;
      play.facing = 'down';
    }
    // stamp the door we landed beside so checkDoor() does not walk us back through it
    try { play.arrivedAt = doorZone ?? play.arrivedAt; } catch {}
    try {
      const save = play.localSave?.();
      if (save && doc?.id) save.where = doc.id;
    } catch {}
    try { play.liveAgain?.(); } catch {}
    try {
      if (doc?.id && typeof play.live?.update === 'function') {
        play.live.update(0, {
          map: doc.id,
          x: lx,
          y: ly,
          facing: play.hero?.facing || 'down',
          action: 'idle',
          mode: play.hero?.mode || 'foot'
        });
      }
    } catch {}
    if (typeof play.clampCam === 'function') {
      play.clampCam();
    }
  }

  // --- Unified Zero-Desync Teleport Engine ---
  // Uses the game's world door graph (play.app.world.index + doc.zones) to compute the
  // shortest legal door chain, executes server-legal `travel` acts per hop without intermediate
  // fade sleeps, renders only the final destination map once, and lands the hero cleanly.
  function collectDoorTargetsForMap(indexObj, currentDoc, mapId) {
    const idLower = String(mapId || '').toLowerCase();
    const targets = [];
    const seen = new Set();
    const pushTarget = (raw) => {
      if (!raw || typeof raw !== 'string') return;
      const t = raw.trim().toLowerCase();
      if (!t || t === idLower || t === 'landfall' || t === 'ship' || t.startsWith('dungeon_')) return;
      if (!seen.has(t)) {
        seen.add(t);
        targets.push(t);
      }
    };

    if (currentDoc && String(currentDoc.id || '').toLowerCase() === idLower && Array.isArray(currentDoc.zones)) {
      for (const z of currentDoc.zones) {
        for (const tag of (z?.tags ?? [])) {
          if (typeof tag === 'string' && tag.startsWith('to:')) pushTarget(tag.slice(3));
        }
      }
    }

    const rawIndex = indexObj?.maps && typeof indexObj.maps === 'object' ? indexObj.maps : indexObj;
    const entry = rawIndex && typeof rawIndex === 'object' ? (rawIndex[mapId] || rawIndex[idLower]) : null;
    if (entry && typeof entry === 'object') {
      const lists = [entry.doors, entry.exits, entry.links, entry.zones];
      for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const d of list) {
          if (typeof d === 'string') { pushTarget(d); continue; }
          if (d?.to) pushTarget(d.to);
          if (d?.map) pushTarget(d.map);
          for (const tag of (d?.tags ?? [])) {
            if (typeof tag === 'string' && tag.startsWith('to:')) pushTarget(tag.slice(3));
          }
        }
      }
    }
    return targets;
  }

  function resolveAliasTargetFromIndex(play, targetMap, doorAliases, viaMap = 'bloomshire') {
    if (!Array.isArray(doorAliases) || !doorAliases.length) return String(targetMap || '').toLowerCase();
    const indexObj = play?.app?.world?.index;
    const viaTargets = collectDoorTargetsForMap(indexObj, play?.app?.doc, viaMap);
    for (const alias of doorAliases) {
      const a = String(alias || '').toLowerCase();
      if (!a) continue;
      const exact = viaTargets.find((t) => t === a);
      if (exact) return exact;
    }
    for (const alias of doorAliases) {
      const a = String(alias || '').toLowerCase();
      if (!a) continue;
      const partial = viaTargets.find((t) => t.includes(a) || a.includes(t));
      if (partial) return partial;
    }
    return String(targetMap || '').toLowerCase();
  }

  function findLegalDoorPath(play, fromMap, toMap) {
    const start = String(fromMap || '').toLowerCase();
    const goal = String(toMap || '').toLowerCase();
    if (!start || !goal) return null;
    if (start === goal) return [];

    const indexObj = play?.app?.world?.index;
    const currentDoc = play?.app?.doc;
    const queue = [[start, []]];
    const visited = new Set([start]);

    while (queue.length > 0) {
      const [cur, path] = queue.shift();
      if (path.length >= 10) continue;
      const neighbors = collectDoorTargetsForMap(indexObj, currentDoc, cur);
      for (const nxt of neighbors) {
        if (visited.has(nxt)) continue;
        const nextPath = [...path, nxt];
        if (nxt === goal) return nextPath;
        visited.add(nxt);
        queue.push([nxt, nextPath]);
      }
    }
    return null;
  }

  function sendTravelAct(play, toMap) {
    try {
      if (typeof play.act === 'function') {
        return play.act('travel', { to: toMap });
      }
      if (typeof play.session?.act === 'function') {
        const ctx = typeof play.rulesCtx === 'function' ? play.rulesCtx() : undefined;
        return play.session.act('travel', { to: toMap }, ctx);
      }
    } catch (err) {
      return { ok: false, reason: err?.message || 'Travel failed' };
    }
    return { ok: true };
  }

  async function renderDestinationMapOnce(play, finalMap, prevMap = null, options = {}) {
    const want = String(finalMap || '').toLowerCase();
    if (!play?.app || typeof play.app.openMap !== 'function') return false;
    try {
      await play.app.openMap(finalMap);
      if (String(play.app.doc?.id || '').toLowerCase() !== want) return false;
      if (typeof play.artIn === 'function' && play.app.doc) {
        await play.artIn(play.app.doc);
      }
      if (typeof play.build === 'function') play.build();
      try {
        const save = play.localSave?.();
        if (save && play.app.doc?.id) save.where = play.app.doc.id;
      } catch {}
      const loaded = await navWaitFor(() => String(play.app?.doc?.id || '').toLowerCase() === want, 3000);
      if (!loaded) return false;

      // Mirror play.travel()'s landing sequence so hero coords, camera, env, and input state
      // are always initialized inside the new map (especially interiors with x: null, y: null).
      const zones = Array.isArray(play.app.doc?.zones) ? play.app.doc.zones : [];
      const prev = prevMap ? String(prevMap).toLowerCase() : null;
      const back = (prev && zones.find((z) => (z?.tags ?? []).includes('door') && (z?.tags ?? []).some((t) => typeof t === 'string' && t.toLowerCase() === `to:${prev}`)))
        || zones.find((z) => (z?.tags ?? []).includes('exit'))
        || zones.find((z) => (z?.tags ?? []).includes('door'))
        || null;
      const spot = back && typeof play.arrival === 'function' ? play.arrival(back) : null;
      if (spot && Number.isFinite(spot[0]) && Number.isFinite(spot[1])) {
        play.x = spot[0];
        play.y = spot[1];
        if (spot[2]) play.facing = spot[2];
      } else if (typeof play.freeNear === 'function' && Number.isFinite(play.mapW) && Number.isFinite(play.mapH)) {
        const [fx, fy] = play.freeNear(play.mapW / 2, play.mapH / 2);
        if (Number.isFinite(fx) && Number.isFinite(fy)) {
          play.x = fx;
          play.y = fy;
          play.facing = 'down';
        }
      }
      if (typeof play.landed === 'function') {
        play.landed(back, null);
      } else if (play.hero) {
        play.hero.x = play.x;
        play.hero.y = play.y;
        if (typeof play.fit === 'function') play.fit();
        if (typeof play.clampCam === 'function') play.clampCam();
      }
      if (!options.skipLiveSync) {
        try {
          play.liveAgain?.();
          play.live?.update?.(0, {
            map: play.app.doc?.id || finalMap,
            x: play.x,
            y: play.y,
            facing: play.facing,
            mode: play.hero?.mode || 'foot',
            moving: false
          });
        } catch {}
      }
      if (play.on) {
        try {
          play.update?.(0);
          play.draw?.();
        } catch {}
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function travelMapChain(play, targetMap, options = {}) {
    let currentMap = String(play?.app?.doc?.id || '').toLowerCase();
    const desired = resolveAliasTargetFromIndex(play, targetMap, options.doorAliases, options.viaMap || 'bloomshire');
    if (!desired) return { ok: false, reason: 'Invalid destination map' };
    if (currentMap === desired) return { ok: true, mapId: currentMap };

    // 1. Try shortest legal door path from world index + current doc
    let hops = findLegalDoorPath(play, currentMap, desired);

    // 2. If world index lacked edges for an interior with doorAliases, hop to viaMap first and inspect its live zones
    if (!hops && Array.isArray(options.doorAliases) && options.viaMap && currentMap !== String(options.viaMap).toLowerCase()) {
      const via = String(options.viaMap).toLowerCase();
      const viaHops = findLegalDoorPath(play, currentMap, via);
      if (viaHops && viaHops.length) {
        let prevVia = currentMap;
        for (const h of viaHops) {
          const r = await sendTravelAct(play, h);
          if (r && r.ok === false) return { ok: false, reason: r.reason || `Cannot travel to ${h}` };
          if (h !== via) prevVia = h;
        }
        await renderDestinationMapOnce(play, via, prevVia);
        await waitForTransitionFree(play);
        currentMap = String(play.app?.doc?.id || '').toLowerCase();
      }
    }

    let finalTarget = desired;
    if (!hops && Array.isArray(options.doorAliases) && Array.isArray(play.app?.doc?.zones)) {
      let door = findDoorLeadingTo(play.app.doc.zones, desired);
      if (!door) {
        for (const alias of options.doorAliases) {
          door = findDoorLeadingTo(play.app.doc.zones, alias);
          if (door) break;
        }
      }
      const toTag = (door?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3);
      if (toTag) {
        finalTarget = toTag.toLowerCase();
        hops = [finalTarget];
      }
    }

    if (currentMap === finalTarget) return { ok: true, mapId: currentMap };

    if (Array.isArray(hops) && hops.length > 0) {
      let prevHop = currentMap;
      for (let i = 0; i < hops.length; i++) {
        const hop = hops[i];
        const r = await sendTravelAct(play, hop);
        if (r && r.ok === false) {
          return { ok: false, reason: r.reason || `Cannot enter ${hop}`, locked: Boolean(r.locked) };
        }
        if (i < hops.length - 1) prevHop = hop;
      }
      const rendered = await renderDestinationMapOnce(play, finalTarget, prevHop, options);
      if (!rendered) return { ok: false, reason: `Could not open ${finalTarget}` };
      return { ok: true, mapId: String(play.app?.doc?.id || finalTarget).toLowerCase() };
    }

    // 3. Fallback when no door path was indexed: server-synced travel if adjacent, else optional client map open
    const prevBeforeFallback = currentMap;
    const synced = await syncOpenMapWithServer(play, finalTarget);
    if (synced) {
      await renderDestinationMapOnce(play, finalTarget, prevBeforeFallback, options);
      return { ok: true, mapId: String(play.app?.doc?.id || finalTarget).toLowerCase() };
    }

    if (options.allowClientFallback) {
      const opened = await renderDestinationMapOnce(play, finalTarget, prevBeforeFallback, options);
      if (opened) return { ok: true, mapId: String(play.app?.doc?.id || finalTarget).toLowerCase() };
    }
    return { ok: false, reason: `Could not reach ${finalTarget}` };
  }

  async function navigateToTarget(play, spec) {
    if (!play) return { ok: false, reason: 'Game client not ready' };
    clearTransitionFlags(play);
    try { play.keys?.clear?.(); } catch {}
    if (!(await waitForTransitionFree(play))) {
      return { ok: false, reason: 'Game is busy — try again in a moment' };
    }

    const rawTarget = String(spec?.map || '').toLowerCase();
    if (!rawTarget) return { ok: false, reason: 'Missing destination map' };

    let currentMap = String(play.app?.doc?.id || '').toLowerCase();
    const loc = getLocationState();
    const goalIsHome = rawTarget === 'home_island' || rawTarget.startsWith('interior_home');
    const hereIsHome = loc.isHomeIsland || currentMap === 'home_island' || currentMap.startsWith('interior_home');

    if (goalIsHome !== hereIsHome) {
      await executeSetSail(goalIsHome ? 'home' : 'bloomshire', { nested: true });
      await waitForTransitionFree(play);
      currentMap = String(play.app?.doc?.id || '').toLowerCase();
    }

    const hasExplicitSpot = Boolean(spec?.besideDoorTag) || (Number.isFinite(spec?.x) && Number.isFinite(spec?.y));
    const travelRes = await travelMapChain(play, rawTarget, { ...spec, skipLiveSync: hasExplicitSpot });
    if (!travelRes.ok) return travelRes;

    await waitForTransitionFree(play);

    let landX = spec.x;
    let landY = spec.y;
    if (spec.besideDoorTag) {
      const doorZone = (play.app?.doc?.zones ?? []).find((z) => (z.tags ?? []).includes(spec.besideDoorTag));
      if (doorZone) {
        const dr = zoneRect(doorZone);
        landX = dr.x + dr.w / 2;
        landY = dr.y + dr.h / 2;
      }
    }
    if (Number.isFinite(landX) && Number.isFinite(landY)) {
      landHeroAt(play, landX, landY);
    } else {
      try { play.liveAgain?.(); } catch {}
      if (typeof play.clampCam === 'function') play.clampCam();
    }

    return { ok: true, mapId: travelRes.mapId };
  }

  async function executeTownTeleport(townId) {
    const town = TOWN_TELEPORTS.find((t) => t.id === townId);
    if (!town) {
      notifyState('TOWN_TP_RESULT', { success: false, message: `Unknown town: ${townId}` });
      return;
    }
    const play = getPlay();
    if (!play) {
      notifyState('TOWN_TP_RESULT', { success: false, message: 'Game client not ready yet' });
      return;
    }
    if (!tryBeginNavigation('town-tp')) {
      notifyState('TOWN_TP_RESULT', { success: false, message: 'Another navigation is in progress — try again in a moment' });
      return;
    }

    try {
      notifyState('TOWN_TP_STARTED', { message: `Traveling to ${town.name}...` });
      silentAlert(`Traveling to ${town.name}...`);

      if (!(await waitForTransitionFree(play))) {
        notifyState('TOWN_TP_RESULT', { success: false, message: 'Game is busy — try again in a moment' });
        return;
      }

      const nav = await navigateToTarget(play, town);
      if (!nav.ok) {
        notifyState('TOWN_TP_RESULT', {
          success: false,
          message: nav.reason || `Could not reach ${town.name} — try again in a moment`
        });
        return;
      }

      notifyState('TOWN_TP_RESULT', {
        success: true,
        message: `Arrived in ${town.name}!`
      });
      silentAlert(`Arrived in ${town.name}!`);
    } catch (err) {
      notifyState('TOWN_TP_RESULT', {
        success: false,
        message: err?.message || 'Town teleport failed'
      });
    } finally {
      clearTransitionFlags(getPlay());
      endNavigation('town-tp');
      notifyState('LOCATION_UPDATED');
    }
  }

  // ==========================================
  // SHROOMIES — Mushroom radius pickup
  // Mirrors the game's own rules (rules.js WILD / wildOf) and its own pick
  // command (commands.js forage) — no distance check exists server-side, so a
  // sweep picks only what stands near the hero, one spot at a time.
  // ==========================================
  const SHROOMIES_WILD = [
    { kind: 'silvercap', asset: 'Objects/Tree/Deep Forest/Fantasy Mushroom.png', x: 8, y: 128 },
    { kind: 'glowcap', asset: 'Objects/Tree/Deep Forest/Fantasy Mushroom.png', x: 8, y: 224 },
    { kind: 'glowcap', asset: 'region/Objects/Barrow Toadstools A.png', x: 0, y: 0 },
    { kind: 'glowcap', asset: 'region/Objects/Barrow Toadstools B.png', x: 0, y: 0 }
  ];
  const SHROOMIES_TILE_PX = 32;
  // (rules.js FORAGE: the two mushrooms that grow wild, by the item they give)
  const SHROOMIES_MUSHROOM_LABELS = { silvercap: 'Silvercap Mushroom', glowcap: 'Glowcap Mushroom' };

  function shroomiesWildKindOf(o) {
    return SHROOMIES_WILD.find((w) => o?.asset === w.asset && (o.sx ?? o.source?.x) === w.x && (o.sy ?? o.source?.y) === w.y)?.kind ?? null;
  }

  // (commands.js butterflyOf: a butterfly object drawn as its kind IS that kind)
  function shroomiesBugSpecies(asset) {
    const file = /Bugs\/Butterfly\/([^/]+)\.png$/i.exec(String(asset ?? ''))?.[1];
    if (!file) return null;
    return file === 'Common Butterfly' ? 'Butterfly' : file;
  }

  const shroomiesLocalCooldowns = new Map();

  function isShroomieOnCooldown(play, mapId, id, kind) {
    const now = typeof play?.now === 'function' ? play.now() : Date.now();
    const key = `${mapId}/${id}`;
    const localUntil = shroomiesLocalCooldowns.get(key) || 0;
    if (localUntil > now) return true;
    const save = play?.localSave?.() ?? play?.session?.save ?? play?.ctx?.save ?? null;
    if (!save) return false;
    if (kind === 'bug') {
      const bugs = save.bugs;
      if (!bugs) return false;
      return (Number(bugs[key]) || Number(bugs[String(id)]) || 0) > now;
    }
    const picked = save.forage;
    if (!picked) return false;
    return (Number(picked[key]) || 0) > now;
  }

  function collectButterflySpots(play) {
    const doc = play?.app?.doc;
    if (!doc) return [];
    const mapId = String(doc.id || '');
    const spots = [];
    for (const layer of doc.layers ?? []) {
      if (layer.type !== 'objects' || !layer.visible) continue;
      for (const o of layer.objects ?? []) {
        const species = shroomiesBugSpecies(o?.asset);
        if (!species) continue;
        if (isShroomieOnCooldown(play, mapId, o.id, 'bug')) continue;
        spots.push({ id: o.id, type: 'bug', species, x: o.x ?? 0, y: o.y ?? 0 });
      }
    }
    return spots;
  }

  /** What may be farmed right now: the wild mushrooms, and every butterfly drawn on this map. */
  function shroomiesTargetList(play) {
    const out = [], seen = new Set();
    const add = (id, label, group) => { if (seen.has(id)) return; seen.add(id); out.push({ id, label, group }); };
    for (const kind of [...new Set(SHROOMIES_WILD.map((w) => w.kind))]) add(`mush:${kind}`, SHROOMIES_MUSHROOM_LABELS[kind] ?? kind, 'Mushroom');
    const bugs = [...new Set(collectButterflySpots(play).map((s) => s.species))].sort((a, b) => a.localeCompare(b));
    for (const species of bugs) add(`bug:${species}`, species, 'Butterfly');
    add('bag:others', 'Player Bags', 'Player Bag');
    return out;
  }

  /** The HUD's chosen targets: `['mush:silvercap', 'bug:Cabbage White', 'bag:others']`; none given means everything. */
  function shroomiesWantedOf(targets) {
    if (!Array.isArray(targets) || !targets.length) return null;
    const mush = new Set(), bug = new Set(), bag = new Set();
    for (const t of targets) {
      const id = String(t);
      if (id.startsWith('mush:')) mush.add(id.slice(5));
      else if (id.startsWith('bug:')) bug.add(id.slice(4));
      else if (id.startsWith('bag:')) bag.add(id.slice(4));
    }
    return mush.size || bug.size || bag.size ? { mush, bug, bag } : null;
  }

  function collectBagSpots(play) {
    const bags = Array.isArray(play?.bags) ? play.bags : [];
    const out = [];
    for (let i = 0; i < bags.length; i++) {
      const b = bags[i];
      if (!b || b.mine) continue;
      const x = Number(b.x);
      const y = Number(b.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      out.push({
        id: b.id != null ? String(b.id) : `bag-${i}`,
        type: 'bag',
        kind: 'others',
        label: 'Player Bag',
        x,
        y
      });
    }
    return out;
  }

  function findBugnetSlot(play) {
    const hotbar = play?.inv?.hotbar ?? [];
    if (!Array.isArray(hotbar)) return null;
    const idx = hotbar.findIndex((s) => s?.id === 'tool:bugnet');
    return idx >= 0 ? idx : null;
  }

  function collectForageSpots(play) {
    const doc = play?.app?.doc;
    if (!doc) return [];
    const mapId = String(doc.id || '');
    const spots = [];
    for (const z of doc.zones ?? []) {
      const tag = (z.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('forage:'));
      if (!tag) continue;
      if (isShroomieOnCooldown(play, mapId, z.id, 'forage')) continue;
      spots.push({ id: z.id, type: 'zone', kind: tag.slice(7), x: (z.x ?? 0) + ((z.w ?? SHROOMIES_TILE_PX) / 2), y: (z.y ?? 0) + ((z.h ?? SHROOMIES_TILE_PX) / 2) });
    }
    for (const layer of doc.layers ?? []) {
      if (layer.type !== 'objects' || !layer.visible) continue;
      for (const o of layer.objects ?? []) {
        const kind = shroomiesWildKindOf(o);
        if (!kind) continue;
        if (isShroomieOnCooldown(play, mapId, o.id, 'forage')) continue;
        spots.push({ id: o.id, type: 'object', kind, x: o.x ?? 0, y: o.y ?? 0 });
      }
    }
    return spots;
  }

  let shroomiesSweeping = false;
  let shroomiesAuto = false;
  let shroomiesAutoTimer = null;
  let shroomiesAutoRadius = 6;
  let shroomiesAutoEnergyBudget = 20;
  let shroomiesPickedTotal = 0;
  let shroomiesCaughtTotal = 0;

  function shroomiesHeroPos(play) {
    return { x: play?.hero?.x ?? (typeof play?.x === 'number' ? play.x : 0), y: play?.hero?.y ?? (typeof play?.y === 'number' ? play.y : 0) };
  }

  function stopShroomiesAuto(reason) {
    shroomiesAuto = false;
    if (shroomiesAutoTimer) {
      clearInterval(shroomiesAutoTimer);
      shroomiesAutoTimer = null;
    }
    if (reason) notifyState('SHROOMIES_UPDATED', { auto: false, message: reason });
  }

  const SHROOMIES_SERVER_REACH_PX = 44;

  function shroomiesDirection(dx, dy) {
    if (Math.hypot(dx, dy) < 8) return 'HERE';
    const angle = Math.atan2(dy, dx) * (180 / Math.PI);
    const dirs = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
    return dirs[Math.round(((angle + 360) % 360) / 45) % 8];
  }

  function getShroomiesRadar(play, targets = []) {
    try {
      const hero = shroomiesHeroPos(play);
      const want = shroomiesWantedOf(targets);
      let forages = [];
      let bugs = [];
      let bags = [];
      try { forages = collectForageSpots(play) || []; } catch (_) {}
      try { bugs = collectButterflySpots(play) || []; } catch (_) {}
      try { bags = collectBagSpots(play) || []; } catch (_) {}
      const all = [
        ...forages.filter((s) => !want || want.mush.has(s.kind)),
        ...bugs.filter((s) => !want || want.bug.has(s.species)),
        ...bags.filter((s) => !want || want.bag.has(s.kind))
      ].map((s) => {
        const dx = (Number(s.x) || 0) - hero.x;
        const dy = (Number(s.y) || 0) - hero.y;
        const distPx = Math.hypot(dx, dy);
        return {
          id: s.id,
          type: s.type,
          label: s.label || s.species || s.kind || 'Target',
          x: Math.round(Number(s.x) || 0),
          y: Math.round(Number(s.y) || 0),
          dx: Math.round(dx),
          dy: Math.round(dy),
          distPx: Math.round(distPx),
          distTiles: Math.round((distPx / SHROOMIES_TILE_PX) * 10) / 10,
          inRange: distPx <= SHROOMIES_SERVER_REACH_PX,
          dir: shroomiesDirection(dx, dy)
        };
      }).sort((a, b) => a.distPx - b.distPx);
      return {
        total: all.length,
        inRangeCount: all.filter((s) => s.inRange).length,
        nearest: all.slice(0, 24)
      };
    } catch (_) {
      return { total: 0, inRangeCount: 0, nearest: [] };
    }
  }

  async function sweepShroomies({ radiusTiles, energyBudget, globalClaim, mode = 'shrooms', targets = [] }) {
    const play = getPlay();
    if (!play?.session?.act) {
      notifyState('SHROOMIES_RESULT', { success: false, message: 'Game client is not ready' });
      return;
    }
    if (shroomiesSweeping || navigationOwner) {
      notifyState('SHROOMIES_RESULT', { success: false, message: 'Another action is in progress — try again in a moment' });
      return;
    }
    shroomiesSweeping = true;
    let sweepPicked = 0;
    let sweepCaught = 0;
    let stopReason = null;
    let budgetHit = false;
    const energyAtStart = getEnergy();
    const want = shroomiesWantedOf(targets);
    const wantShrooms = want ? want.mush.size > 0 : (mode === 'shrooms' || mode === 'both');
    const wantBugs = want ? want.bug.size > 0 : (mode === 'bugs' || mode === 'both');
    const noun = wantBugs && !wantShrooms ? 'butterfl' : 'mushroom';
    try {
      const mapId = String(play?.app?.doc?.id || '');
      const hero = shroomiesHeroPos(play);
      const byDist = (s) => {
        const distPx = Math.hypot(s.x - hero.x, s.y - hero.y);
        return { ...s, distPx, dist: distPx / SHROOMIES_TILE_PX };
      };
      const allMatching = [
        ...(wantShrooms ? collectForageSpots(play).filter((s) => !want || want.mush.has(s.kind)).map(byDist) : []),
        ...(wantBugs ? collectButterflySpots(play).filter((s) => !want || want.bug.has(s.species)).map(byDist) : [])
      ].sort((a, b) => a.distPx - b.distPx);
      const maxReachPx = Math.min(SHROOMIES_SERVER_REACH_PX, (Number(radiusTiles) > 0 ? Number(radiusTiles) * SHROOMIES_TILE_PX : SHROOMIES_SERVER_REACH_PX));
      const spots = allMatching.filter((s) => s.distPx <= (globalClaim === true ? SHROOMIES_SERVER_REACH_PX : maxReachPx));
      const radar = getShroomiesRadar(play, targets);
      if (!spots.length) {
        const none = wantShrooms && wantBugs ? 'targets' : (wantBugs ? 'butterflies' : 'mushrooms');
        notifyState('SHROOMIES_RESULT', {
          success: true,
          picked: 0,
          targets: shroomiesTargetList(play),
          radar,
          message: allMatching.length ? `Radar: ${allMatching.length} ${none} on map (walk within 3.5 tiles to auto-pick)` : `No ${none} found on this map`
        });
        return;
      }
      notifyState('SHROOMIES_UPDATED', { targets: shroomiesTargetList(play), radar, message: `Picking ${spots.length} in-range target${spots.length === 1 ? '' : 's'}...` });
      for (const spot of spots) {
        const now = getPlay();
        if (!now || String(now?.app?.doc?.id || '') !== mapId) { stopReason = 'Map changed — sweep stopped'; break; }
        const energy = getEnergy();
        if (typeof energy === 'number' && typeof energyAtStart === 'number' && energyBudget > 0 && energyAtStart - energy >= energyBudget) { stopReason = `Energy budget used (${energyBudget}) — sweep stopped`; budgetHit = true; break; }
        let r;
        if (spot.type === 'bug') {
          const slot = findBugnetSlot(now);
          if (slot === null) { stopReason = 'No bug net in hand — sweep stopped'; r = null; }
          else r = now.session.act('net', { slot, caught: true, bug: spot.id, here: { x: hero.x, y: hero.y } }, now.rulesCtx());
        } else {
          const args = spot.type === 'object' ? { object: spot.id } : { zone: spot.id };
          r = now.session.act('forage', args, now.rulesCtx());
        }
        if (r?.ok) {
          shroomiesLocalCooldowns.set(`${mapId}/${spot.id}`, Date.now() + 60000);
          if (spot.type === 'bug') { if (r.got) { sweepCaught++; shroomiesCaughtTotal++; } else if (r.full) { stopReason = 'Inventory full — sweep stopped'; } }
          else { sweepPicked++; shroomiesPickedTotal++; }
        } else if (spot.type === 'bug') {
          const reason = String(r?.reason || '');
          if (r?.fail === 'tired' || /energy|tired/i.test(reason)) { stopReason = 'Out of energy — sweep stopped'; }
          else if (/look at|safe ground/i.test(reason)) { stopReason = 'Butterflies here are only to look at — sweep stopped'; }
          else if (/full/i.test(reason)) { stopReason = 'Inventory full — sweep stopped'; }
          else if (/flew off/i.test(reason)) { shroomiesLocalCooldowns.set(`${mapId}/${spot.id}`, Date.now() + 30000); }
          // a too-quick butterfly keeps flying: skip it and carry on with the rest
        } else {
          const reason = String(r?.reason || '');
          if (reason.includes('full')) { stopReason = 'Inventory full — sweep stopped'; }
          else if (/energy|tired/i.test(reason)) { stopReason = 'Out of energy — sweep stopped'; }
          else if (/nothing ripe/i.test(reason)) { shroomiesLocalCooldowns.set(`${mapId}/${spot.id}`, Date.now() + 60000); }
        }
        notifyState('SHROOMIES_UPDATED', {
          pickedTotal: shroomiesPickedTotal,
          caughtTotal: shroomiesCaughtTotal,
          lastGot: r?.ok ? (r.got ?? null) : null,
          lastReason: r?.ok ? null : r?.reason,
          remaining: spots.length - spots.indexOf(spot) - 1
        });
        if (stopReason) break;
        // Humanized cadence: one spot at a time, never a same-tick burst
        await new Promise((res) => setTimeout(res, 450 + Math.floor(Math.random() * 500)));
      }
      const gotSummary = [
        sweepPicked ? `${sweepPicked} mushroom${sweepPicked === 1 ? '' : 's'}` : '',
        sweepCaught ? `${sweepCaught} butterfl${sweepCaught === 1 ? 'y' : 'ies'}` : ''
      ].filter(Boolean).join(', ');
      notifyState('SHROOMIES_RESULT', { success: true, picked: sweepPicked, caught: sweepCaught, targets: shroomiesTargetList(getPlay()), message: stopReason || (gotSummary ? `Got ${gotSummary}` : `Nothing ${noun === 'butterfl' ? 'netted' : 'picked'}`), energyStop: budgetHit });
    } finally {
      shroomiesSweeping = false;
    }
  }

  let shroomiesAutoGlobal = false;
  let shroomiesAutoMode = 'shrooms';
  let shroomiesAutoTargets = [];

  function startShroomiesAuto(radiusTiles, energyBudget, globalClaim, mode, targets = []) {
    shroomiesAutoRadius = radiusTiles;
    shroomiesAutoEnergyBudget = energyBudget;
    shroomiesAutoGlobal = globalClaim === true;
    shroomiesAutoMode = ['shrooms', 'bugs', 'both'].includes(mode) ? mode : 'shrooms';
    shroomiesAutoTargets = Array.isArray(targets) ? [...targets] : [];
    if (shroomiesAutoTimer) clearInterval(shroomiesAutoTimer);
    shroomiesAuto = true;
    shroomiesAutoTimer = setInterval(() => {
      if (!shroomiesAuto) return;
      sweepShroomies({ radiusTiles: shroomiesAutoRadius, energyBudget: shroomiesAutoEnergyBudget, globalClaim: shroomiesAutoGlobal, mode: shroomiesAutoMode, targets: shroomiesAutoTargets });
    }, 100);
    // the switch must do something at once: one sweep now, the timer keeps it going
    setTimeout(() => {
      if (shroomiesAuto) sweepShroomies({ radiusTiles: shroomiesAutoRadius, energyBudget: shroomiesAutoEnergyBudget, globalClaim: shroomiesAutoGlobal, mode: shroomiesAutoMode, targets: shroomiesAutoTargets });
    }, 300);
    notifyState('SHROOMIES_UPDATED', { auto: true, targets: shroomiesTargetList(getPlay()), message: 'Auto-pick on — rescans every minute' });
  }

  // AUTO-MOVE: walk onto the nearest selected forage, pick it, then the next one.
  // One target per tick: a move tick lands the hero, the next tick sees it in range and sweeps it.
  let shroomiesAutoMove = false;
  let shroomiesAutoMoveTimer = null;
  let shroomiesAutoMoveTargets = [];
  let shroomiesAutoMoveRadius = 3.5;
  let shroomiesAutoMoveEnergy = 20;
  let shroomiesAutoMoveKey = '';
  let shroomiesAutoMoveTotal = -1;
  let shroomiesAutoMoveStuck = 0;
  let shroomiesLastLandAt = 0;

  function stopShroomiesAutoMove(reason) {
    shroomiesAutoMove = false;
    if (shroomiesAutoMoveTimer) {
      clearInterval(shroomiesAutoMoveTimer);
      shroomiesAutoMoveTimer = null;
    }
    shroomiesAutoMoveKey = '';
    shroomiesAutoMoveTotal = -1;
    shroomiesAutoMoveStuck = 0;
    if (reason) notifyState('SHROOMIES_UPDATED', { autoMove: false, message: reason });
  }

  const SHROOMIES_PLAYER_AVOID_TILES = 14;
  const SHROOMIES_PLAYER_AVOID_PX = SHROOMIES_PLAYER_AVOID_TILES * SHROOMIES_TILE_PX;

  function findNearbyRemotePlayer(play, targetX, targetY, radiusPx = SHROOMIES_PLAYER_AVOID_PX) {
    const remotes = play?.live?.remotes;
    if (!remotes || typeof remotes.values !== 'function') return null;
    const myLid = play?.live?.me?.lid ?? null;
    const hero = shroomiesHeroPos(play);
    let closest = null;
    let closestDist = Infinity;
    for (const r of remotes.values()) {
      if (!r || (myLid !== null && r.lid === myLid)) continue;
      if (!Number.isFinite(r.x) || !Number.isFinite(r.y)) continue;
      const dHero = Math.hypot(r.x - hero.x, r.y - hero.y);
      const dTarget = Number.isFinite(targetX) && Number.isFinite(targetY)
        ? Math.hypot(r.x - targetX, r.y - targetY)
        : Infinity;
      const dMin = Math.min(dHero, dTarget);
      if (dMin <= radiusPx && dMin < closestDist) {
        closestDist = dMin;
        closest = {
          name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Player',
          distTiles: Math.max(0, Math.round(dMin / SHROOMIES_TILE_PX))
        };
      }
    }
    return closest;
  }

  async function shroomiesAutoMoveStep() {
    if (!shroomiesAutoMove) return;
    if (shroomiesSweeping || navigationOwner) return;
    const play = getPlay();
    if (!play?.session?.act) { stopShroomiesAutoMove('Auto-move: game client is not ready'); return; }
    const mapId = String(play?.app?.doc?.id || '');
    const radar = getShroomiesRadar(play, shroomiesAutoMoveTargets);
    const nearest = Array.isArray(radar.nearest) ? radar.nearest : [];
    if (!nearest.length) { stopShroomiesAutoMove('Auto-move: no selected forage left on this map'); return; }
    const next = nearest[0];
    const key = `${next.x}:${next.y}`;
    const total = Number(radar.total) || nearest.length;
    if (key === shroomiesAutoMoveKey && total === shroomiesAutoMoveTotal) {
      shroomiesAutoMoveStuck++;
      if (shroomiesAutoMoveStuck >= 5) { stopShroomiesAutoMove(`Auto-move stopped — could not pick ${next.label}`); return; }
    } else {
      shroomiesAutoMoveKey = key;
      shroomiesAutoMoveTotal = total;
      shroomiesAutoMoveStuck = 0;
    }
    if (!next.inRange) {
      const nearbyPlayer = findNearbyRemotePlayer(play, Number(next.x), Number(next.y));
      if (nearbyPlayer) {
        shroomiesAutoMoveStuck = 0;
        notifyState('SHROOMIES_UPDATED', {
          radar: getShroomiesRadar(play, shroomiesAutoMoveTargets),
          message: `Auto-move paused — ${nearbyPlayer.name} nearby (${nearbyPlayer.distTiles}t)`
        });
        return;
      }
    }
    if (!next.inRange) {
      landHeroAt(play, Number(next.x) || 0, Number(next.y) || 0);
      shroomiesLastLandAt = Date.now();
      notifyState('SHROOMIES_UPDATED', {
        radar: getShroomiesRadar(play, shroomiesAutoMoveTargets),
        message: `Auto-move → ${next.label} (${next.distTiles} tiles)`
      });
      return;
    }
    if (Date.now() - shroomiesLastLandAt < 900) return;
    await sweepShroomies({ radiusTiles: shroomiesAutoMoveRadius, energyBudget: shroomiesAutoMoveEnergy, globalClaim: false, targets: shroomiesAutoMoveTargets });
    if (!shroomiesAutoMove) return;
    const now = getPlay();
    if (!now || String(now?.app?.doc?.id || '') !== mapId) stopShroomiesAutoMove('Auto-move stopped — map changed');
  }

  function startShroomiesAutoMove() {
    shroomiesAutoMove = true;
    shroomiesAutoMoveKey = '';
    shroomiesAutoMoveTotal = -1;
    shroomiesAutoMoveStuck = 0;
    if (shroomiesAutoMoveTimer) clearInterval(shroomiesAutoMoveTimer);
    shroomiesAutoMoveTimer = setInterval(() => { shroomiesAutoMoveStep(); }, 1200);
    setTimeout(() => { if (shroomiesAutoMove) shroomiesAutoMoveStep(); }, 300);
    notifyState('SHROOMIES_UPDATED', { autoMove: true, message: 'Auto-move on — walking to the nearest selected forage' });
  }

  // ==========================================
  // MINING — break the rocks on this map (stone, and the caves' seams)
  // ==========================================
  // (commands.js mine -> work: the map, the node's own id and the pickaxe's slot. The server checks that you are on
  //  the map and that the rock stands -- it never checks how far you stand from it, as with forage above.)
  const MINE_TILE_PX = 32;
  const MINE_PICKAXE_ID = 'tool:pickaxe';
  // (rules.js TOOL_TIERS, in their order: a pickaxe slot's tier is the tool's)
  const MINE_PICK_NAMES = [null, 'Iron', 'Bronze', 'Gold', 'Amethyst'];
  let minePassRunning = false;
  let mineAuto = false;
  let mineAutoTimer = null;
  let mineAutoOpts = null;
  let mineRocksBroken = 0;
  let mineStoneTotal = 0;

  function mineMapId(play) {
    return play?.app?.doc?.id ?? play?.save?.where ?? null;
  }

  function mineTierOf(tier) {
    const n = Math.floor(Number(tier) || 1);
    return Math.max(1, Math.min(MINE_PICK_NAMES.length - 1, n));
  }

  /** The best pickaxe in the hotbar: { index, tier, name } or null. */
  function minePickaxe(play) {
    const hotbar = Array.isArray(play?.inv?.hotbar) ? play.inv.hotbar : [];
    let best = null;
    for (let i = 0; i < hotbar.length; i++) {
      const s = hotbar[i];
      if (s?.id !== MINE_PICKAXE_ID) continue;
      const tier = mineTierOf(s.tier);
      if (!best || tier > best.tier) best = { index: i, tier, name: MINE_PICK_NAMES[tier] };
    }
    return best;
  }

  // (pure twins of src/lib/mine-core.js, kept inline: this file has no imports)
  function mineBlowsFor(tier, need) {
    const t = mineTierOf(tier);
    const hits = Number(need?.hits) > 0 ? Number(need.hits) : 3;
    const asks = Number(need?.tier) > 0 ? Number(need.tier) : 1;
    return Math.max(1, hits - Math.max(0, t - asks));
  }

  function mineEnergyPerBlow(tier, need) {
    const t = mineTierOf(tier);
    const asks = Number(need?.tier) > 0 ? Number(need.tier) : 1;
    return need?.ore && t <= asks ? 2 : 1;
  }

  function mineCanBreak(tier, need) {
    const t = mineTierOf(tier);
    return t >= (Number(need?.tier) > 0 ? Number(need.tier) : 1);
  }

  /** The rocks on this map as the game sees them: what each gives, how many blows are left, and where it stands. */
  function mineSurvey(play) {
    const nodes = play?.nodes;
    if (!nodes || !Array.isArray(nodes.rocks) || typeof nodes.yieldOf !== 'function') return null;
    const pick = minePickaxe(play);
    const hero = { x: play?.hero?.x ?? (typeof play?.x === 'number' ? play.x : 0), y: play?.hero?.y ?? (typeof play?.y === 'number' ? play.y : 0) };
    const rocks = [];
    for (const o of nodes.rocks) {
      const need = nodes.yieldOf(o) ?? null;
      if (!need) continue;
      const done = Math.max(0, Number(nodes.hitsById?.[o.id] ?? 0));
      const cx = Math.round((o.x ?? 0) + (o.w ?? 0) / 2);
      const cy = Math.round((o.y ?? 0) + (o.h ?? 0) - 5);
      rocks.push({
        id: o.id,
        x: cx,
        y: cy,
        dist: Math.round((Math.hypot(cx - hero.x, cy - hero.y) / MINE_TILE_PX) * 10) / 10,
        need,
        done,
        down: !!nodes.down(o)
      });
    }
    const list = [];
    const seen = new Set();
    for (const r of rocks) {
      const id = r.need.ore ? `ore:${r.need.item}` : 'rock:stone';
      if (seen.has(id)) continue;
      seen.add(id);
      list.push({ id, label: r.need.item ?? 'Stone', group: r.need.ore ? 'Ore' : 'Stone', tier: Number(r.need.tier) || 1, breakable: !!pick && mineCanBreak(pick.tier, r.need) });
    }
    list.sort((a, b) => (a.group === b.group ? 0 : a.group === 'Stone' ? -1 : 1) || a.tier - b.tier || a.label.localeCompare(b.label));
    return {
      mapId: mineMapId(play),
      pickaxe: pick,
      rocks,
      targets: list,
      standing: rocks.filter((r) => !r.down).length,
      ready: pick ? rocks.filter((r) => !r.down && mineCanBreak(pick.tier, r.need)).length : 0,
      energy: getEnergy()
    };
  }

  function stopMineAuto(reason) {
    mineAuto = false;
    if (mineAutoTimer) {
      clearInterval(mineAutoTimer);
      mineAutoTimer = null;
    }
    if (reason) notifyState('MINE_UPDATED', { auto: false, message: reason });
  }

  async function runMinePass({ targets = [], radiusTiles = 6, energyBudget = 20, globalClaim = false } = {}) {
    const play = getPlay();
    if (!play?.act) {
      notifyState('MINE_RESULT', { success: false, message: 'Game client is not ready' });
      return;
    }
    if (minePassRunning || farmPassRunning || shroomiesSweeping || navigationOwner) {
      notifyState('MINE_RESULT', { success: false, message: 'Another action is in progress — try again in a moment' });
      return;
    }
    const first = mineSurvey(play);
    if (!first) {
      notifyState('MINE_RESULT', { success: false, message: 'No rocks on this map' });
      return;
    }
    if (!first.pickaxe) {
      notifyState('MINE_RESULT', { success: false, message: 'No pickaxe in your hotbar — put one there first' });
      return;
    }
    const want = new Set(Array.isArray(targets) ? targets.map(String) : []);
    if (!want.size) {
      notifyState('MINE_RESULT', { success: false, message: 'No rock types ticked — nothing to mine' });
      return;
    }
    const pick = first.pickaxe;
    const mapId = first.mapId;
    const energyAtStart = getEnergy();
    const spent = () => (typeof energyAtStart === 'number' ? Math.max(0, Math.round(energyAtStart - (getEnergy() ?? energyAtStart))) : 0);
    const budgetHit = () => Number(energyBudget) > 0 && spent() >= Number(energyBudget);
    let broken = 0;
    let got = 0;
    let stopReason = null;
    minePassRunning = true;
    try {
      for (let guard = 0; guard < 400; guard++) {
        const now = getPlay();
        if (!now || String(mineMapId(now)) !== String(mapId)) { stopReason = 'Map changed — pass stopped'; break; }
        const survey = mineSurvey(now);
        if (!survey) { stopReason = 'No rocks on this map'; break; }
        const rock = survey.rocks
          .filter((r) => !r.down && mineCanBreak(pick.tier, r.need) && want.has(r.need.ore ? `ore:${r.need.item}` : 'rock:stone'))
          .filter((r) => globalClaim === true || r.dist <= Number(radiusTiles) || r.done > 0)
          .sort((a, b) => (b.done > 0) - (a.done > 0) || a.dist - b.dist)[0];
        if (!rock) { stopReason = stopReason ?? 'Nothing to mine — every rock here is broken or out of reach'; break; }
        if (budgetHit()) { stopReason = `Energy budget used (${energyBudget}) — pass stopped`; break; }
        const label = rock.need.item ?? 'Stone';
        notifyState('MINE_UPDATED', { message: `Mining ${label}...`, remaining: survey.ready });
        const r = now.act('mine', { map: mapId, node: rock.id, slot: pick.index });
        if (r?.ok) {
          if (r.result === 'broken') {
            broken++;
            mineRocksBroken++;
            const n = Array.isArray(r.got) ? Number(r.got[1]) || 0 : 0;
            got += n;
            if ((r.got?.[0] ?? 'Stone') === 'Stone') mineStoneTotal += n;
            notifyState('MINE_UPDATED', { brokenTotal: mineRocksBroken, stoneTotal: mineStoneTotal, lastGot: r.got ?? null, lastMetal: r.metal ?? null });
          }
          if (r.broke) { stopReason = 'Your pickaxe broke — pass stopped'; break; }
        } else {
          const why = String(r?.reason ?? '');
          if (r?.fail === 'tired' || /energy|tired/i.test(why)) { stopReason = 'Out of energy — pass stopped'; break; }
          if (/full/i.test(why)) { stopReason = 'Your bag is full — pass stopped'; break; }
          if (/not here/i.test(why)) { stopReason = 'Map changed — pass stopped'; break; }
          if (r?.tooSoft || /needs a .* pickaxe/i.test(why)) { stopReason = why; break; }
          // "No rock to break here": someone or a regrow beat us to it -- carry on with the rest
          if (/No rock/i.test(why)) { await new Promise((res) => setTimeout(res, 200)); continue; }
          stopReason = why || 'Mining stopped';
          break;
        }
        if (budgetHit()) { stopReason = `Energy budget used (${energyBudget}) — pass stopped`; break; }
        await new Promise((res) => setTimeout(res, 380 + Math.floor(Math.random() * 420)));
      }
      const gotText = [broken ? `${broken} rock${broken === 1 ? '' : 's'} broken` : '', got ? `${got} gathered` : ''].filter(Boolean).join(', ');
      notifyState('MINE_RESULT', {
        success: !stopReason || /budget/i.test(String(stopReason)),
        broken,
        got,
        brokenTotal: mineRocksBroken,
        stoneTotal: mineStoneTotal,
        energyStop: /budget/i.test(String(stopReason)),
        message: stopReason || (gotText ? gotText : 'Nothing to mine — every rock here is broken'),
        state: mineSurvey(getPlay())
      });
    } finally {
      minePassRunning = false;
    }
  }

  function startMineAuto(opts = {}) {
    mineAutoOpts = {
      targets: Array.isArray(opts.targets) ? [...opts.targets] : [],
      radiusTiles: Number(opts.radiusTiles) || 6,
      energyBudget: Number.isFinite(Number(opts.energyBudget)) ? Number(opts.energyBudget) : 20,
      globalClaim: opts.globalClaim === true
    };
    if (mineAutoTimer) clearInterval(mineAutoTimer);
    mineAuto = true;
    mineAutoTimer = setInterval(() => {
      if (!mineAuto) return;
      runMinePass(mineAutoOpts);
    }, 60000);
    // the switch must do something at once: one pass now, the timer keeps it going
    setTimeout(() => { if (mineAuto) runMinePass(mineAutoOpts); }, 300);
    notifyState('MINE_UPDATED', { auto: true, message: 'Auto-mine on — rescans every minute' });
  }

  // ==========================================
  // FARM — auto plant, water and harvest on the field
  // ==========================================
  // (rules.js SEEDS, in their order: a hotbar slot's id is `seed:<index>` — commands.js:586)
  const FARM_SEED_NAMES = [
    'Carrot', 'Potato', 'Cabbage', 'Cauliflower', 'Strawberry', 'Tomato', 'Wheat', 'Sunflower',
    'Corn', 'Green Beans', 'Cantaloupe', 'Marigold', 'Sweet Potato', 'Saffron', 'Star Fruit', 'Onion',
    'Eggplant', 'Watermelon', 'Beetroot', 'Pumpkin', 'Grapes', 'Hot Pepper', 'Asparagus', 'Blueberry',
    'Broccoli', 'Parsnip', 'Rice', 'Spring Onion', 'Adzuki Bean', 'Green Bell Pepper', 'Red Bell Pepper',
    'Yellow Bell Pepper', 'Blackberry', 'Cucumber', 'Pineapple', 'Aloe'
  ];
  // (rules.js TOOLS: what each does in the hand — a frost tool does the same, nine squares at a time)
  const FARM_TOOL_IDS = {
    hoe: ['tool:hoe', 'tool:frosthoe'],
    water: ['tool:can', 'tool:frostcan'],
    harvest: ['tool:sickle', 'tool:frostsickle']
  };
  let farmPassRunning = false;
  let farmAuto = false;
  let farmAutoTimer = null;
  let farmAutoOpts = null;

  function farmMapId(play) {
    return play?.app?.doc?.id ?? play?.save?.where ?? null;
  }

  function farmSeedName(id) {
    const i = Number(String(id ?? '').slice(5));
    return Number.isInteger(i) && i >= 0 ? (FARM_SEED_NAMES[i] ?? `Seed ${i + 1}`) : 'Seeds';
  }

  function farmToolSlot(play, kind) {
    const ids = FARM_TOOL_IDS[kind] ?? [];
    const hotbar = Array.isArray(play?.inv?.hotbar) ? play.inv.hotbar : [];
    const idx = hotbar.findIndex((s) => s && ids.includes(s.id));
    return idx >= 0 ? idx : null;
  }

  function farmSeedSlots(play) {
    const hotbar = Array.isArray(play?.inv?.hotbar) ? play.inv.hotbar : [];
    const out = [];
    hotbar.forEach((s, slot) => {
      if (s?.id && String(s.id).startsWith('seed:')) out.push({ id: s.id, slot, n: s.n ?? 1, name: farmSeedName(s.id) });
    });
    return out;
  }

  /** The field on this map as the game sees it (farm.js state/at/canSow): ripe, thirsty, growing or free. */
  function farmSurvey(play) {
    const farm = play?.farm;
    if (!farm || !farm.farmable || typeof farm.state !== 'function') return null;
    const now = Date.now();
    const cells = Array.from(farm.farmable);
    let ripe = 0;
    let thirsty = 0;
    let growing = 0;
    let empty = 0;
    let untilled = 0;
    for (const cell of cells) {
      const g = farm.state(cell, now);
      if (g) {
        if (g.ripe || g.withered) ripe++;
        else if (g.needs) thirsty++;
        else growing++;
        continue;
      }
      if (!farm.canSow(cell)) { untilled++; continue; }
      empty++;
    }
    return {
      mapId: farmMapId(play),
      cells: cells.length,
      ripe,
      thirsty,
      growing,
      empty,
      untilled,
      seeds: farmSeedSlots(play),
      tools: {
        hoe: farmToolSlot(play, 'hoe') !== null,
        water: farmToolSlot(play, 'water') !== null,
        harvest: farmToolSlot(play, 'harvest') !== null
      }
    };
  }

  function farmWait() {
    return new Promise((res) => setTimeout(res, 380 + Math.floor(Math.random() * 420)));
  }

  function farmReason(r) {
    return String(r?.reason ?? r?.message ?? '');
  }

  async function runFarmPass({ seedId = null, mode = 'full', energyBudget = 20 } = {}) {
    const play = getPlay();
    if (!play?.act) {
      notifyState('FARM_RESULT', { success: false, message: 'Game client is not ready' });
      return;
    }
    if (farmPassRunning || navigationOwner) {
      notifyState('FARM_RESULT', { success: false, message: 'Another action is in progress — try again in a moment' });
      return;
    }
    const first = farmSurvey(play);
    if (!first || !first.cells) {
      notifyState('FARM_RESULT', { success: false, message: 'No field here — stand on your plot' });
      return;
    }
    farmPassRunning = true;
    const mapId = first.mapId;
    const work = ['water', 'harvest', 'plant', 'tend'].includes(mode) ? mode : 'full';
    const doHarvest = work === 'full' || work === 'harvest';
    const doWater = work === 'full' || work === 'water' || work === 'tend';
    const doSoil = work === 'full' || work === 'plant' || work === 'tend';   // hoe the soil, then sow
    const startEnergy = getEnergy();
    const spentSoFar = () => (typeof startEnergy === 'number' ? Math.max(0, Math.round(startEnergy - (getEnergy() ?? startEnergy))) : 0);
    const budgetHit = () => energyBudget > 0 && spentSoFar() >= energyBudget;
    let harvested = 0;
    let cleared = 0;
    let watered = 0;
    let tilled = 0;
    let planted = 0;
    let plantedName = '';
    let stopReason = null;
    let sowOnPremium = false;

    try {
      for (let guard = 0; guard < 400; guard++) {
        const now = getPlay();
        if (!now || String(farmMapId(now)) !== String(mapId)) { stopReason = 'Map changed — pass stopped'; break; }
        const farm = now.farm;
        if (!farm) { stopReason = 'The field went away — pass stopped'; break; }
        const t = Date.now();
        const cells = Array.from(farm.farmable);
        let acted = false;
        let raced = false;

        // 1. THE SICKLE: what is ripe (or withered, which it clears)
        if (doHarvest) {
          const slot = farmToolSlot(now, 'harvest');
          if (slot === null) {
            if (work === 'harvest') stopReason = 'No sickle in your hotbar';
          } else {
            const target = cells.find((c) => { const g = farm.state(c, t); return g && (g.ripe || g.withered); });
            if (target !== undefined) {
              if (budgetHit()) { stopReason = `Energy budget used (${energyBudget}) — pass stopped`; break; }
              const r = now.act('harvest', { map: mapId, cell: target, slot });
              acted = true;
              if (r?.ok) {
                if (r.cleared) cleared++;
                else harvested += r.n ?? 1;
              } else {
                const why = farmReason(r);
                if (/full/i.test(why)) stopReason = 'Your bag is full — pass stopped';
                else if (/energy|tired/i.test(why)) stopReason = 'Out of energy — pass stopped';
                else if (/sickle/i.test(why)) stopReason = 'No sickle in your hotbar';
                else if (/not ripe/i.test(why)) raced = true;
                else stopReason = why;
              }
            }
          }
        }

        // 2. THE CAN: what is thirsty
        if (!acted && !raced && doWater) {
          const slot = farmToolSlot(now, 'water');
          if (slot !== null) {
            const target = cells.find((c) => farm.state(c, t)?.needs);
            if (target !== undefined) {
              const r = now.act('water', { map: mapId, cell: target, slot });
              acted = true;
              if (r?.ok) watered += r.n ?? 0;
              else {
                const why = farmReason(r);
                if (/energy|tired/i.test(why)) stopReason = 'Out of energy — pass stopped';
                else if (/can in hand/i.test(why)) stopReason = 'No watering can in your hotbar';
                else if (/ripe|need water now|nothing to water/i.test(why)) raced = true;
                else stopReason = why;
              }
            }
          }
        }

        // 3. THE HOE: open soil that has never been turned (a premium bed comes turned; a hoe line does the whole row)
        if (!acted && !raced && doSoil) {
          const slot = farmToolSlot(now, 'hoe');
          const target = slot === null ? undefined : cells.find((c) => !farm.state(c, t) && !farm.isPremium(c) && !farm.at(c)?.tilled);
          if (target !== undefined) {
            const r = now.act('hoe', { map: mapId, cell: target, facing: now?.hero?.facing ?? 'down', slot });
            acted = true;
            if (r?.ok) tilled += Array.isArray(r.cells) ? r.cells.length : 1;
            else {
              const why = farmReason(r);
              if (/already tilled|hoe works in the fields/i.test(why)) raced = true;
              else if (/energy|tired/i.test(why)) stopReason = 'Out of energy — pass stopped';
              else if (/hoe/i.test(why)) stopReason = 'No hoe in your hotbar';
              else stopReason = why;
            }
          }
        }

        // 4. THE SEEDS: turned soil with nothing on it, planted with the chosen seed
        if (!acted && !raced && doSoil) {
          const seeds = farmSeedSlots(now);
          const pick = seedId ? seeds.find((s) => s.id === seedId) : seeds[0];
          if (pick) {
            const open = cells.filter((c) => farm.canSow(c) && !farm.isPremium(c));
            const beds = cells.filter((c) => farm.canSow(c) && farm.isPremium(c));
            const target = sowOnPremium ? beds[0] : (open[0] ?? beds[0]);
            if (target !== undefined) {
              if (budgetHit()) { stopReason = `Energy budget used (${energyBudget}) — pass stopped`; break; }
              const r = now.act('sow', { map: mapId, cell: target, slot: pick.slot, id: pick.id });
              acted = true;
              if (r?.ok) { planted++; plantedName = pick.name; }
              else {
                const why = farmReason(r);
                if (/premium beds of the VIP Quarter/i.test(why)) { sowOnPremium = true; raced = true; }
                else if (/Only Premium Seeds/i.test(why)) raced = true;
                else if (/something is growing|till the soil/i.test(why)) raced = true;
                else if (/energy|tired/i.test(why)) stopReason = 'Out of energy — pass stopped';
                else if (/no seeds in hand|has moved/i.test(why)) stopReason = 'Seeds ran out — pass stopped';
                else if (/full/i.test(why)) stopReason = 'Your bag is full — pass stopped';
                else stopReason = why;                       // season, level, soil or a restricted farm
              }
            } else if (seedId && !seeds.some((s) => s.id === seedId)) {
              stopReason = 'Those seeds are not in your hotbar — move them there first';
            }
          } else if (seedId) {
            const inHotbar = farmSeedSlots(now).some((s) => s.id === seedId);
            if (!inHotbar) stopReason = 'Those seeds are not in your hotbar — move them there first';
          } else if (cells.some((c) => farm.canSow(c))) {
            stopReason = 'No seeds in your hotbar — move some there to plant';
          }
        }

        if (!acted) break;                                  // the field is up to date
        if (stopReason) break;
        await farmWait();
      }
      const bits = [
        harvested ? `${harvested} harvested` : '',
        cleared ? `${cleared} cleared` : '',
        watered ? `${watered} watered` : '',
        tilled ? `${tilled} tilled` : '',
        planted ? `${planted} ${plantedName || 'seed'} planted` : ''
      ].filter(Boolean);
      const message = stopReason || (bits.length ? bits.join(', ') : 'Nothing to do — the field is up to date');
      notifyState('FARM_RESULT', {
        success: !stopReason || /budget/i.test(String(stopReason)),
        planted, watered, harvested, cleared, tilled, message,
        energyStop: /budget/i.test(String(stopReason)),
        state: farmSurvey(getPlay())
      });
    } finally {
      farmPassRunning = false;
    }
  }

  function stopFarmAuto(reason) {
    farmAuto = false;
    if (farmAutoTimer) {
      clearInterval(farmAutoTimer);
      farmAutoTimer = null;
    }
    if (reason) notifyState('FARM_UPDATED', { auto: false, message: reason });
  }

  function startFarmAuto(opts = {}) {
    farmAutoOpts = {
      seedId: opts.seedId ?? null,
      mode: ['water', 'harvest', 'full'].includes(opts.mode) ? opts.mode : 'full',
      energyBudget: Number.isFinite(Number(opts.energyBudget)) ? Number(opts.energyBudget) : 20
    };
    if (farmAutoTimer) clearInterval(farmAutoTimer);
    farmAuto = true;
    farmAutoTimer = setInterval(() => {
      if (!farmAuto) return;
      runFarmPass(farmAutoOpts);
    }, 60000);
    notifyState('FARM_UPDATED', { auto: true, message: 'Auto-farm on — rescans every minute' });
  }

  async function executeSetCheckpoint() {
    const play = getPlay();
    if (!play) {
      notifyState('CHECKPOINT_RESULT', { success: false, message: 'Game client not ready' });
      return;
    }
    const currentDoc = play.app?.doc;
    const currentMapId = String(currentDoc?.id || '').toLowerCase();
    const hero = getHero();
    const cx = Math.round(hero?.x ?? play.hero?.x ?? play.x ?? 0);
    const cy = Math.round(hero?.y ?? play.hero?.y ?? play.y ?? 0);

    userCheckpoint = {
      mapId: currentMapId,
      x: cx,
      y: cy,
      savedAt: Date.now()
    };

    notifyState('CHECKPOINT_UPDATED', {
      checkpoint: { ...userCheckpoint },
      message: `Checkpoint set at (${cx}, ${cy}) on ${currentMapId}!`
    });
    silentAlert(`Checkpoint saved: (${cx}, ${cy})`);
  }

  async function executeMoveToCheckpoint() {
    const play = getPlay();
    if (!play) {
      notifyState('CHECKPOINT_NAVIGATION_RESULT', { success: false, message: 'Game client not ready' });
      return;
    }
    if (!userCheckpoint || typeof userCheckpoint.x !== 'number' || typeof userCheckpoint.y !== 'number') {
      notifyState('CHECKPOINT_NAVIGATION_RESULT', {
        success: false,
        message: 'No checkpoint saved yet! Click Set Spot first.'
      });
      silentAlert('Set a checkpoint first!');
      return;
    }

    if (!tryBeginNavigation('checkpoint')) {
      notifyState('CHECKPOINT_NAVIGATION_RESULT', { success: false, message: 'Another navigation is in progress — try again in a moment' });
      return;
    }

    try {
      notifyState('CHECKPOINT_NAVIGATING', { message: `Moving to checkpoint on ${userCheckpoint.mapId}...` });
      silentAlert('Heading to checkpoint...');

      const nav = await navigateToTarget(play, {
        map: userCheckpoint.mapId,
        x: userCheckpoint.x,
        y: userCheckpoint.y
      });
      if (!nav.ok) {
        notifyState('CHECKPOINT_NAVIGATION_RESULT', {
          success: false,
          message: nav.reason || `Could not reach ${userCheckpoint.mapId} — try again in a moment`
        });
        return;
      }

      notifyState('CHECKPOINT_NAVIGATION_RESULT', {
        success: true,
        message: `Arrived at Checkpoint (${userCheckpoint.x}, ${userCheckpoint.y})!`
      });
      silentAlert('Arrived at checkpoint!');
    } catch (err) {
      notifyState('CHECKPOINT_NAVIGATION_RESULT', {
        success: false,
        message: err?.message || 'Failed to move to checkpoint'
      });
    } finally {
      clearTransitionFlags(getPlay());
      endNavigation('checkpoint');
      notifyState('LOCATION_UPDATED');
    }
  }

  async function executeCustomTeleport(targetX, targetY) {
    const play = getPlay();
    if (!play) {
      notifyState('CUSTOM_TP_RESULT', { success: false, message: 'Game client not ready yet' });
      return;
    }
    const x = Number(targetX);
    const y = Number(targetY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      notifyState('CUSTOM_TP_RESULT', { success: false, message: 'Invalid coordinates' });
      return;
    }
    const targetRoundX = Math.round(x);
    const targetRoundY = Math.round(y);
    if (!tryBeginNavigation('custom-tp')) {
      notifyState('CUSTOM_TP_RESULT', { success: false, message: 'Another navigation is already in progress' });
      return;
    }
    try {
      if (!(await waitForTransitionFree(play))) {
        notifyState('CUSTOM_TP_RESULT', { success: false, message: 'Game is mid-transition, try again in a moment' });
        return;
      }
      landHeroAt(play, targetRoundX, targetRoundY);
      silentAlert(`Teleported to (${targetRoundX}, ${targetRoundY})`);
      notifyState('CUSTOM_TP_RESULT', {
        success: true,
        x: targetRoundX,
        y: targetRoundY,
        message: `Teleported to (${targetRoundX}, ${targetRoundY})!`
      });
    } catch (err) {
      notifyState('CUSTOM_TP_RESULT', { success: false, message: err?.message || 'Teleportation failed' });
    } finally {
      endNavigation('custom-tp');
    }
  }

  function executeSetWaypoint(targetX, targetY) {
    const play = getPlay();
    if (!play) {
      notifyState('CUSTOM_WAYPOINT_RESULT', { success: false, message: 'Game client not ready yet' });
      return;
    }
    const x = Number(targetX);
    const y = Number(targetY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      notifyState('CUSTOM_WAYPOINT_RESULT', { success: false, message: 'Invalid coordinates' });
      return;
    }
    const targetRoundX = Math.round(x);
    const targetRoundY = Math.round(y);

    let cleared = false;
    try {
      if (typeof play.pinAt === 'function') {
        const res = play.pinAt(targetRoundX, targetRoundY);
        cleared = (res === null);
      } else if (typeof play.setPin === 'function') {
        const current = typeof play.pinNow === 'function' ? play.pinNow() : null;
        const here = play.app?.doc?.id;
        if (current && current.map === here && Math.hypot(current.x - targetRoundX, current.y - targetRoundY) <= 24) {
          play.setPin(null);
          cleared = true;
          silentAlert('Pin taken away');
        } else {
          const pinObj = { map: here, x: targetRoundX, y: targetRoundY };
          play.setPin(pinObj);
          silentAlert('Pinned. Follow the red arrow there');
        }
      } else {
        const key = `bloomshire.pin.${play.app?.player?.id ?? 'editor'}`;
        const here = play.app?.doc?.id;
        const pinObj = { map: here, x: targetRoundX, y: targetRoundY };
        try {
          localStorage.setItem(key, JSON.stringify(pinObj));
          silentAlert('Pinned. Follow the red arrow there');
        } catch (e) {
          console.warn('Waypoint save error:', e);
        }
      }

      notifyState('CUSTOM_WAYPOINT_RESULT', {
        success: true,
        cleared,
        x: targetRoundX,
        y: targetRoundY,
        message: cleared
          ? 'Waypoint cleared'
          : `Waypoint set to (${targetRoundX}, ${targetRoundY})`
      });
    } catch (err) {
      notifyState('CUSTOM_WAYPOINT_RESULT', {
        success: false,
        message: `Waypoint error: ${err?.message || 'Failed to set waypoint'}`
      });
    }
  }

  function executeClearWaypoint() {
    const play = getPlay();
    if (!play) {
      notifyState('CUSTOM_WAYPOINT_RESULT', { success: false, message: 'Game client not ready' });
      return;
    }
    try {
      if (typeof play.setPin === 'function') {
        play.setPin(null);
      } else {
        const key = `bloomshire.pin.${play.app?.player?.id ?? 'editor'}`;
        localStorage.removeItem(key);
      }
      silentAlert('Waypoint cleared');
      notifyState('CUSTOM_WAYPOINT_RESULT', { success: true, cleared: true, message: 'Waypoint cleared' });
    } catch (err) {
      notifyState('CUSTOM_WAYPOINT_RESULT', { success: false, message: err?.message || 'Failed to clear waypoint' });
    }
  }

  // --- Soft God Mode Engine (Damage-Through + Randomized Floor / Auto-Restore) ---
  // Lets hits, hurt animations, CC, and 'hurt' actions pass through naturally so
  // the player visibly takes damage.
  // - Auto Restore OFF: clamps HP to the rolled trigger floor (default 7-31) so HP
  //   stays at that number even on further hits.
  // - Auto Restore ON: once HP hits <= trigger HP, restores a random amount in
  //   [restoreMin, restoreMax] (default 10-25).
  // - Whenever HP rises above the current trigger HP, a new trigger HP is rolled.
  let softGodConfig = {
    triggerMin: 7,
    triggerMax: 31,
    autoRestoreEnabled: false,
    restoreMin: 10,
    restoreMax: 25
  };
  let softGodTriggerHp = rollSoftGodTriggerHp();
  let softGodNeedsReroll = false;

  function sanitizeSoftGodConfig(cfg) {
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

  function randomIntInclusive(minVal, maxVal) {
    const lo = Math.min(minVal, maxVal);
    const hi = Math.max(minVal, maxVal);
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  }

  function rollSoftGodTriggerHp(maxHp = 100) {
    const raw = randomIntInclusive(softGodConfig.triggerMin, softGodConfig.triggerMax);
    if (typeof maxHp === 'number' && Number.isFinite(maxHp) && maxHp > 1) {
      return Math.min(raw, Math.max(1, Math.floor(maxHp) - 1));
    }
    return raw;
  }

  function getEffectiveSoftTrigger(maxHp) {
    const cap = typeof maxHp === 'number' && Number.isFinite(maxHp) && maxHp > 1
      ? Math.max(1, Math.floor(maxHp) - 1)
      : softGodTriggerHp;
    return Math.max(1, Math.min(softGodTriggerHp, cap));
  }

  function applySoftGodProtection(play) {
    const health = play?.health;
    if (!health || typeof health.max !== 'number' || !Number.isFinite(health.max) || health.max <= 0) return;

    const maxHp = Math.floor(health.max);
    let curHp = typeof health.hp === 'number' && Number.isFinite(health.hp) ? health.hp : 0;
    let triggerHp = getEffectiveSoftTrigger(maxHp);

    // Reroll trigger HP whenever HP increases / rises above the active trigger HP.
    if (softGodNeedsReroll && curHp > triggerHp) {
      softGodTriggerHp = rollSoftGodTriggerHp(maxHp);
      softGodNeedsReroll = false;
      triggerHp = getEffectiveSoftTrigger(maxHp);
    }

    if (curHp <= triggerHp) {
      softGodNeedsReroll = true;
      if (softGodConfig.autoRestoreEnabled) {
        const baseHp = Math.max(1, Math.floor(curHp));
        const restoreAmt = randomIntInclusive(softGodConfig.restoreMin, softGodConfig.restoreMax);
        const nextHp = Math.min(maxHp, baseHp + restoreAmt);
        health.hp = nextHp;
        health.keep?.();
        if (nextHp > triggerHp) {
          softGodTriggerHp = rollSoftGodTriggerHp(maxHp);
          softGodNeedsReroll = false;
        }
      } else if (curHp < triggerHp) {
        // Auto-restore OFF: stay pinned at the rolled trigger HP even on further hits.
        health.hp = triggerHp;
        health.keep?.();
      }
    } else if (curHp < 1) {
      health.hp = 1;
      health.keep?.();
    }
  }

  function isAtSoftFloor(play) {
    const health = play?.health;
    if (!health || typeof health.max !== 'number' || !Number.isFinite(health.max) || health.max <= 0) return false;
    const curHp = typeof health.hp === 'number' && Number.isFinite(health.hp) ? health.hp : 0;
    const triggerHp = getEffectiveSoftTrigger(Math.floor(health.max));
    if (softGodNeedsReroll && curHp > triggerHp) return false;
    return curHp <= triggerHp;
  }

  function applyGodModeHook() {
    const play = getPlay();
    if (!play) return;

    if (!isGodModeEnabled) {
      softGodNeedsReroll = false;
      softGodTriggerHp = rollSoftGodTriggerHp(play.health?.max);
      if (isHurtHookInstalled && origHurtHeroFn) {
        play.hurtHero = origHurtHeroFn;
        origHurtHeroFn = null;
        isHurtHookInstalled = false;
      }
      if (isActHookInstalled && origActFn) {
        play.act = origActFn;
        origActFn = null;
        isActHookInstalled = false;
      }
      if (play.health && !play.app?.player?.admin) {
        play.health.unlimited = false;
      }
      return;
    }

    if (!isHurtHookInstalled && typeof play.hurtHero === 'function') {
      origHurtHeroFn = play.hurtHero;
      const boundOrigHurtHero = origHurtHeroFn.bind(play);
      play.hurtHero = function(n, from, fx, raw) {
        if (isGodModeEnabled && !softGodConfig.autoRestoreEnabled && isAtSoftFloor(play)) {
          applySoftGodProtection(play);
          if (play.hero) {
            play.hero.stunT = 0;
            play.hero.slowT = 0;
            play.hero.rootT = 0;
          }
          return false;
        }
        const res = boundOrigHurtHero(n, from, fx, raw);
        if (isGodModeEnabled) {
          applySoftGodProtection(play);
        }
        return res;
      };
      isHurtHookInstalled = true;
    }

    if (!isActHookInstalled && typeof play.act === 'function') {
      origActFn = play.act;
      const boundOrigAct = origActFn.bind(play);
      play.act = function(kind, args) {
        if (isGodModeEnabled && (kind === 'faint' || (kind === 'hurt' && !softGodConfig.autoRestoreEnabled && isAtSoftFloor(play)))) {
          applySoftGodProtection(play);
          return { ok: true, hp: Math.max(1, play.health?.hp ?? 1) };
        }
        const res = boundOrigAct(kind, args);
        if (isGodModeEnabled && kind === 'hurt') {
          applySoftGodProtection(play);
        }
        return res;
      };
      isActHookInstalled = true;
    }

    applySoftGodProtection(play);
  }

  // --- Combat Freeze Engine (Boss & Summoned Mobs) ---
  // Freezes position and attack/windup state of bosses (def.boss) and/or
  // summoned adds (master || def.called) inside play.combat.update().
  function shouldFreezeEnemy(e) {
    if (!e || e.dead) return false;
    if (isFreezeAllEnabled) return true;
    if (isFreezeBossEnabled && e.def?.boss) return true;
    if (isFreezeSummonsEnabled && (e.master || e.def?.called)) return true;
    return false;
  }

  function applyCombatFreezeHook() {
    const play = getPlay();
    const combat = play?.combat;
    if (!combat) return;

    const anyEnabled = isFreezeBossEnabled || isFreezeSummonsEnabled || isFreezeAllEnabled;
    if (!anyEnabled) {
      if (isCombatFreezeInstalled && origCombatUpdateFn && hookedCombatObj) {
        hookedCombatObj.update = origCombatUpdateFn;
      }
      isCombatFreezeInstalled = false;
      origCombatUpdateFn = null;
      hookedCombatObj = null;
      return;
    }

    if (isCombatFreezeInstalled && hookedCombatObj === combat) return;

    if (isCombatFreezeInstalled && origCombatUpdateFn && hookedCombatObj && hookedCombatObj !== combat) {
      hookedCombatObj.update = origCombatUpdateFn;
      isCombatFreezeInstalled = false;
      origCombatUpdateFn = null;
      hookedCombatObj = null;
    }

    if (typeof combat.update !== 'function') return;
    origCombatUpdateFn = combat.update;
    hookedCombatObj = combat;
    const boundOrigUpdate = origCombatUpdateFn.bind(combat);

    combat.update = function(dt, hero) {
      const activeFreeze = isFreezeBossEnabled || isFreezeSummonsEnabled || isFreezeAllEnabled;
      const enemies = Array.isArray(combat.enemies) ? combat.enemies : [];
      const snapshots = activeFreeze
        ? enemies.filter(shouldFreezeEnemy).map((e) => ({
            e,
            x: e.x,
            y: e.y,
            z: e.z,
            facing: e.facing,
            dir: e.dir
          }))
        : [];

      const res = boundOrigUpdate(dt, hero);

      if (snapshots.length) {
        for (const s of snapshots) {
          const e = s.e;
          if (!e || e.dead) continue;
          e.x = s.x;
          e.y = s.y;
          if (typeof s.z === 'number') e.z = s.z;
          if (s.facing !== undefined) e.facing = s.facing;
          if (s.dir !== undefined) e.dir = s.dir;
          e.kx = 0;
          e.ky = 0;
          e.chasing = false;
          e.attackT = -1;
          e.struck = false;
          e.special = false;
          e.slam = false;
          e.km = null;
          e.leap = null;
          e.charge = null;
          e.cool = Math.max(typeof e.cool === 'number' ? e.cool : 1.5, 1.5);
        }
      }
      return res;
    };
    isCombatFreezeInstalled = true;
  }

  // --- Auto-Attack Boss Engine (Held Weapon Only) ---
  function autoAttackBossStep() {
    if (!isAutoAttackBossEnabled) return;
    const play = getPlay();
    const hero = play?.hero;
    const combat = play?.combat;
    if (!play || !hero || !combat || typeof hero.use !== 'function') return;
    if (play.gameUi?.windowOpen || play.travelling || play.collapsing || play.crossing) return;
    if ((hero.pose && !hero.pose.hold) || hero.fishGame || (hero.stunT ?? 0) > 0) return;

    const held = hero.held?.();
    const use = held?.use;
    if (!(['sword', 'bow', 'magic'].includes(use) || (use === 'axe' && held?.skin))) return;

    const hx = typeof play.x === 'number' ? play.x : (hero.x ?? 0);
    const hy = typeof play.y === 'number' ? play.y : (hero.y ?? 0);
    const nowMs = Date.now();
    if (autoAtkLastPos && Math.hypot(hx - autoAtkLastPos.x, hy - autoAtkLastPos.y) > 0.5) {
      autoAtkLastMovedAt = nowMs;
    }
    autoAtkLastPos = { x: hx, y: hy };
    if (hero.moving || (nowMs - autoAtkLastMovedAt < 180)) return;
    const enemies = Array.isArray(combat.enemies) ? combat.enemies : [];
    let nearestBoss = null;
    let bestDist = Infinity;
    for (const e of enemies) {
      if (!e || e.dead || e.buried || !e.def?.boss) continue;
      const d = Math.hypot((e.x ?? 0) - hx, (e.y ?? 0) - hy);
      if (d < bestDist) {
        bestDist = d;
        nearestBoss = e;
      }
    }
    if (!nearestBoss) return;

    const bx = Number(nearestBoss.x) || hx;
    const by = Number(nearestBoss.y) || hy;
    hero.x = hx;
    hero.y = hy;

    if (typeof hero.face === 'function') {
      hero.face(bx, by);
    } else {
      const dx = bx - hx;
      const dy = by - (hy - 8);
      hero.facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    }

    let inWeaponRange = false;
    if (use === 'bow') {
      inWeaponRange = bestDist <= 170;
    } else if (use === 'magic') {
      inWeaponRange = bestDist <= 150;
    } else if (typeof combat.inReach === 'function') {
      const dirs = [hero.facing, 'right', 'left', 'down', 'up'];
      for (const dir of dirs) {
        if (!dir) continue;
        const hits = combat.inReach(hx, hy, dir);
        if (Array.isArray(hits) && hits.includes(nearestBoss)) {
          hero.facing = dir;
          inWeaponRange = true;
          break;
        }
      }
    } else {
      inWeaponRange = bestDist <= 48;
    }
    if (!inWeaponRange) return;

    hero.aim = [bx, by];
    hero.use({ at: [bx, by] });
  }

  function syncAutoAttackBossLoop() {
    if (!isAutoAttackBossEnabled) {
      if (autoAttackBossTimer) {
        clearInterval(autoAttackBossTimer);
        autoAttackBossTimer = null;
      }
      return;
    }
    if (!autoAttackBossTimer) {
      autoAttackBossTimer = setInterval(autoAttackBossStep, 120);
      autoAttackBossStep();
    }
  }

  // --- Auto-Skip Dialogs & Cutscenes ---
  function autoSkipDialogsStep() {
    if (!isAutoSkipDialogsEnabled) return;
    const play = getPlay();
    if (!play) return;
    if (play.scenes?.playing) {
      play.scenes.hurry?.();
    }
    if (play.gameUi?.stack?.top === 'dialogue') {
      play.gameUi.talkKey?.({ key: ' ', code: 'Space', preventDefault() {}, stopPropagation() {} });
    }
  }

  function syncAutoSkipDialogsLoop() {
    if (!isAutoSkipDialogsEnabled) {
      if (autoSkipDialogsTimer) {
        clearInterval(autoSkipDialogsTimer);
        autoSkipDialogsTimer = null;
      }
      return;
    }
    if (!autoSkipDialogsTimer) {
      autoSkipDialogsTimer = setInterval(autoSkipDialogsStep, 150);
      autoSkipDialogsStep();
    }
  }

  function resolveActiveMeteorCall(play, ctx, nowMs) {
    const candidates = [
      ctx?.skies?.now?.(),
      capturedSkyCall,
      play?.app?.session?.sky?.call,
      play?.session?.sky?.call,
      play?.skyCall?.call,
      play?.skyCall?.activeCall
    ];
    if (play?.skyCall && typeof play.skyCall === 'object') {
      for (const val of Object.values(play.skyCall)) {
        if (val && typeof val === 'object' && val.kind === 'meteors' && Number.isFinite(+val.at)) {
          candidates.push(val);
        }
      }
      if (Number.isFinite(+play.skyCall.at) && +play.skyCall.at > 0) {
        candidates.push({ kind: 'meteors', at: +play.skyCall.at, until: Number.isFinite(+play.skyCall.until) ? +play.skyCall.until : (+play.skyCall.at + 600000) });
      }
    }
    for (const c of candidates) {
      if (!c || c.kind !== 'meteors') continue;
      const at = +c.at;
      const until = +c.until;
      if (!Number.isFinite(at) || !Number.isFinite(until)) continue;
      if (nowMs >= at && nowMs < until) {
        return { ...c, at, until };
      }
    }
    return null;
  }

  // --- Vacuum Fallen Stars (SKY_CALL meteor shower stars -> sky.star) ---
  function vacuumFallenStarsStep() {
    if (!isVacuumFallenStarsEnabled) return;
    const play = getPlay();
    if (!play?.session?.act || typeof play.rulesCtx !== 'function') return;
    let ctx;
    try {
      ctx = play.rulesCtx();
    } catch (_) {
      return;
    }
    const nowMs = Number(ctx.now) || Date.now();
    const call = resolveActiveMeteorCall(play, ctx, nowMs);
    if (!call) return;
    const save = typeof play.localSave === 'function' ? play.localSave() : play.session?.save;
    const got = (save?.skyStars?.at === call.at && Array.isArray(save.skyStars.got)) ? save.skyStars.got : [];
    const nowReal = Date.now();
    const fullCtx = { ...ctx, skies: { now: () => call } };
    let pickedAny = false;
    for (let k = 1; k <= 5; k++) {
      if (got.includes(k)) continue;
      const fallsAt = call.at + k * 90000;
      if (nowMs < fallsAt - 3000) continue;
      const attemptKey = `${call.at}:${k}`;
      const lastTry = vacuumStarAttempted.get(attemptKey) || 0;
      if (nowReal - lastTry < 5000) continue;
      vacuumStarAttempted.set(attemptKey, nowReal);
      try {
        const res = play.session.act('sky.star', { n: k }, fullCtx);
        if (res?.ok) pickedAny = true;
      } catch (_) {}
    }
    if (pickedAny) {
      try { play.ui?.refresh?.(); } catch (_) {}
    }
    if (vacuumStarAttempted.size > 25) {
      for (const [key, ts] of vacuumStarAttempted.entries()) {
        if (nowReal - ts > 600000) vacuumStarAttempted.delete(key);
      }
    }
  }

  function syncVacuumFallenStarsLoop() {
    if (!isVacuumFallenStarsEnabled) {
      if (vacuumFallenStarsTimer) {
        clearInterval(vacuumFallenStarsTimer);
        vacuumFallenStarsTimer = null;
      }
      return;
    }
    if (!vacuumFallenStarsTimer) {
      vacuumFallenStarsTimer = setInterval(vacuumFallenStarsStep, 2000);
      vacuumFallenStarsStep();
    }
  }

  function findGeneralStoreDoor(zones) {
    if (!Array.isArray(zones)) return null;
    return zones.find((z) => {
      const toTag = (z?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'));
      const to = String(toTag ? toTag.slice(3) : '').toLowerCase();
      const tags = (z?.tags ?? []).map((t) => String(t).toLowerCase());
      const name = String(z?.name || '').toLowerCase();
      return (to === 'interior_general_store' || to === 'interior_store' || to.includes('general_store')
        || tags.includes('building:general') || tags.includes('building:general_store')
        || tags.includes('home:odette') || tags.includes('shop:general')
        || (tags.includes('door') && (name.includes('general store') || name.includes('general'))))
        && !to.includes('storehouse');
    }) || zones.find((z) => {
      const toTag = (z?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'));
      const to = String(toTag ? toTag.slice(3) : '').toLowerCase();
      const name = String(z?.name || '').toLowerCase();
      return (to.includes('store') || name.includes('general')) && !to.includes('storehouse');
    }) || {
      id: 'ext_door_general_store',
      tags: ['door', 'to:interior_general_store'],
      x: 2745,
      y: 2060,
      w: 32,
      h: 32
    };
  }

  // The server's order.deliver only accepts us at Odette's counter: counter(ctx, npcs, npc, 'shop')
  // requires the CURRENT map's doc to carry a zone tagged npc:odette. Map-id guesses are not enough.
  function isAtGeneralStore(play) {
    if (!play) return false;
    const doc = play.app?.doc;
    const zones = Array.isArray(doc?.zones) ? doc.zones : [];
    return zones.some((z) => (z?.tags ?? []).includes('npc:odette'));
  }

  async function ensurePlayerAtGeneralStore(play) {
    if (!play) return false;

    // Same shared navigation lock as Sail / Recall: double-clicks must not run two navigations
    if (!tryBeginNavigation('orders')) {
      notifyState('ORDER_NAVIGATING', { message: 'Another navigation is in progress — try again in a moment' });
      return false;
    }

    try {
      // The game gates all input while crossing || travelling: wait out any in-flight
      // transition instead of hand-clearing the flags mid-flight (that froze the game).
      await waitForTransitionFree(play);

      // Already inside Odette's store (the same npc:odette zone tag the server checks)
      if (isAtGeneralStore(play)) {
        return true;
      }

      notifyState('ORDER_NAVIGATING', { message: 'Navigating to Odette\'s General Store...' });
      silentAlert('Heading to the General Store...');

      // Step 1: inside another interior (cottage, bakery, storehouse...)? Step outside first,
      // and wait for the map to actually change instead of a blind sleep.
      const doc0 = play.app?.doc;
      const mapId0 = String(doc0?.id || '').toLowerCase();
      const zones0 = Array.isArray(doc0?.zones) ? doc0.zones : [];
      const isInterior = (doc0?.region === 'interiors') || mapId0.startsWith('interior_') || mapId0.startsWith('cave_');
      if (isInterior) {
        const exitDoor = zones0.find((z) => (z?.tags ?? []).includes('exit') && (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')))
          || zones0.find((z) => (z?.tags ?? []).includes('exit'))
          || zones0.find((z) => (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')));

        if (exitDoor && typeof play.travel === 'function') {
          notifyState('ORDER_NAVIGATING', { message: 'Stepping outside...' });
          silentAlert('Stepping outside...');
          try {
            await play.travel(exitDoor);
          } catch (e) {
            // Continue to next step
          }
          await waitForTransitionFree(play);
          if (isAtGeneralStore(play)) return true;
        }
      }

      // Step 2: on Home Island? Sail to Bloomshire (nested: we already hold the navigation lock),
      // then wait out the crossing instead of a fixed sleep.
      const loc = getLocationState();
      const mapAfterExit = String(play.app?.doc?.id || '').toLowerCase();
      if (loc.isHomeIsland || mapAfterExit === 'home_island') {
        notifyState('ORDER_NAVIGATING', { message: 'Sailing to Bloomshire...' });
        await executeSetSail('bloomshire', { nested: true });
        await waitForTransitionFree(play);
        if (isAtGeneralStore(play)) return true;
      }

      // Step 3: outdoors on the Bloomshire town map - locate the General Store entrance door
      const outdoorDoc = play.app?.doc;
      const outdoorZones = Array.isArray(outdoorDoc?.zones) ? outdoorDoc.zones : [];
      const storeDoor = findGeneralStoreDoor(outdoorZones);
      if (!storeDoor) {
        return false;
      }

      notifyState('ORDER_NAVIGATING', { message: 'Entering Odette\'s General Store...' });
      silentAlert('Entering General Store...');

      // Position the hero on the door zone (the game's cross/travel resolve the door from where we stand)
      const sx = (storeDoor.x ?? 0) + ((storeDoor.w ?? 32) / 2);
      const sy = (storeDoor.y ?? 0) + ((storeDoor.h ?? 32) / 2);
      if (play.hero) {
        play.hero.x = sx;
        play.hero.y = sy;
      }
      if (typeof play.x === 'number') {
        play.x = sx;
        play.y = sy;
      }

      // Make sure the game's own crossing can run (play.cross refuses while these are set)
      play.crossing = false;
      play.travelling = false;

      // The game's own cross() through the door is the authentic path: it sends act('travel'),
      // opens the map and always clears its own flags. Never leave the flags hand-set.
      let crossed = false;
      if (typeof play.cross === 'function') {
        try {
          await play.cross(storeDoor);
          crossed = true;
        } catch (crossErr) {
          // Fall through to the travel fallback
        }
      }
      if (!(crossed && (await waitForTransitionFree(play, 3000)) && isAtGeneralStore(play))) {
        try {
          if (typeof play.travel === 'function') {
            await play.travel(storeDoor);
          }
        } catch (travelErr) {
          // Last chance below
        }
      }

      // Wait for the store interior to actually load (the game's crossing sleeps ~1.25s internally)
      const arrived = await navWaitFor(() => isAtGeneralStore(play), 8000, 150);
      if (typeof play.clampCam === 'function') {
        play.clampCam();
      }
      if (!arrived) {
        silentAlert('Could not reach Odette\'s counter — walk into the General Store and try again');
      }
      return arrived;
    } finally {
      // Safety net: never leave the game's transition flags stuck or the veil down
      clearTransitionFlags(play);
      endNavigation('orders');
    }
  }

  // --- Boss Navigation & Timers Helper ---
  const BRIDGE_BOSS_CATALOG = [
    {
      kind: 'storm_slime_king',
      name: 'Storm Slime King',
      map: 'whisperwood',
      place: 'The Storm Hollow',
      region: 'Whisperwood',
      x: 1680,
      y: 620,
      perimeterX: 671,
      perimeterY: 3579,
      opens: [],
      weaponWeakness: 'staff',
      weaponImmunity: 'blade',
      tip: 'Blades do it no harm, so bring a staff. Every blow it lands sends a shock round it, so strike and step back.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [1200, 1700]
    },
    {
      kind: 'goblin_warchief',
      name: 'Goblin Warchief',
      map: 'whisperwood',
      place: 'The Goblin Camp',
      region: 'Whisperwood',
      x: 2420,
      y: 1980,
      perimeterX: 617,
      perimeterY: 2765,
      opens: [],
      weaponWeakness: 'blade',
      weaponImmunity: 'arrow',
      tip: 'His great shield takes every arrow. Close in with a blade, and cut down the four goblins at his side.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [1400, 1900]
    },
    {
      kind: 'orc_warlord',
      name: 'Orc Warlord',
      map: 'stonepeak',
      place: "The Warlord's Camp",
      region: 'Stonepeak',
      x: 880,
      y: 2240,
      perimeterX: 1290,
      perimeterY: 5101,
      opens: [],
      weaponWeakness: 'bow',
      weaponImmunity: 'blade',
      tip: 'His shield takes every blade. Keep your distance with a bow. Every third blow he slams the ground and stuns you.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [1500, 2100]
    },
    {
      kind: 'boss_crystal_golem',
      name: 'Great Crystal Golem',
      map: 'stonepeak',
      place: "The Delvers' Court",
      region: 'Stonepeak',
      x: 2160,
      y: 1480,
      perimeterX: 760,
      perimeterY: 349,
      opens: [],
      weaponWeakness: 'blade',
      weaponImmunity: 'staff',
      tip: 'Its crystal turns magic aside, so use a blade. Every third blow it leaps at you, so get out of the ring.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [1700, 2300]
    },
    {
      kind: 'bone_spider',
      name: 'Bone Spider',
      map: 'cave_gloom_3',
      caveEntranceMap: 'stonepeak',
      caveDoorTag: 'to:cave_gloom',
      place: 'The Gloom, the red deep',
      region: 'Stonepeak',
      x: 480,
      y: 380,
      perimeterX: 384,
      perimeterY: 123,
      opens: ['lock:quest:ff10'],
      unlockQuest: 'Founding Farmers chapter 10',
      weaponWeakness: 'blade',
      weaponImmunity: 'arrow',
      tip: 'Arrows pass through its bones. Fight it up close with a blade, and keep your health up against its poison.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [1900, 2500]
    },
    {
      kind: 'vault_queen',
      name: 'Vault Queen',
      map: 'cave_vault_2',
      caveEntranceMap: 'stonepeak',
      caveDoorTag: 'to:cave_vault',
      place: "The Sunken Vault, the delvers' treasury",
      region: 'Stonepeak',
      x: 520,
      y: 420,
      perimeterX: 386,
      perimeterY: 101,
      opens: ['lock:quest:ff13'],
      unlockQuest: 'Founding Farmers chapter 13',
      weaponWeakness: 'staff',
      weaponImmunity: 'blade',
      tip: 'Her shell turns every blade. A staff hurts her most. Her bite poisons you, so keep your health up.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [2000, 2600]
    },
    {
      kind: 'boss_frost_golem',
      name: 'Frost Golem',
      map: 'frosthaven',
      place: 'The failing frost',
      region: 'Frosthaven',
      x: 1240,
      y: 840,
      perimeterX: 1180,
      perimeterY: 840,
      opens: ['lock:step:bk35:1'],
      unlockQuest: 'Book One chapter 35',
      weaponWeakness: 'staff',
      weaponImmunity: 'arrow',
      tip: 'Arrows glance off its ice. A staff hurts it most. It leaps at you every second blow, so watch for the ring.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [2200, 2900]
    },
    {
      kind: 'lich',
      name: 'Arch-Lich',
      map: 'barrowmire',
      place: 'The Necropolis',
      region: 'The Barrowmire',
      x: 1880,
      y: 960,
      perimeterX: 1820,
      perimeterY: 960,
      opens: ['lock:step:bk41:1'],
      unlockQuest: 'Book One chapter 41',
      weaponWeakness: 'bow',
      weaponImmunity: 'staff',
      tip: 'Magic does him no harm. Use a bow, keep moving through his soulfire, and cut down the skeletons he raises.',
      icon: '',
      fpDropRange: [1100, 1300],
      guaranteedSeeds: 3,
      goldRange: [2400, 3100]
    }
  ];

  function formatBossCooldown(ms) {
    if (ms <= 0) return 'READY';
    const totalSec = Math.ceil(ms / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hours > 0) return `${hours}:${pad(minutes)}:${pad(sec)}`;
    return `${minutes}:${pad(sec)}`;
  }

  let cachedBossTimers = null;
  let lastBossTimersJson = '';

  function syncBossTimers(force = false) {
    try {
      const play = getPlay();
      if (!play) return;
      const save = resolveGameSave(play);
      const bossDown = save?.bossDown || play?.bossDown || {};
      const bossesHistory = save?.bosses || {};
      const respawnMs = 120 * 60_000; // Authentic 120-minute (2 hour) boss cooldown
      const now = Date.now();
      const day = Math.floor(now / 86_400_000);

      const computed = BRIDGE_BOSS_CATALOG.map((b) => {
        const canonicalKey = `${b.map}:${b.kind}`;
        const downKey = Object.keys(bossDown).find((k) =>
          k === canonicalKey ||
          k === b.kind ||
          k === `${b.map}/${b.kind}` ||
          k.endsWith(`:${b.kind}`) ||
          k.endsWith(`/${b.kind}`) ||
          k.endsWith(b.kind)
        );
        const downAt = downKey ? Number(bossDown[downKey]) || 0 : 0;
        const elapsed = Math.max(0, now - downAt);
        const cooldownRemainingMs = downAt > 0 && elapsed < respawnMs ? respawnMs - elapsed : 0;
        const isReady = cooldownRemainingMs <= 0;
        const shareReady = isReady ? 1.0 : Math.max(0, Math.min(1.0, elapsed / respawnMs));
        const rec = bossesHistory[b.kind] || null;
        const today = rec?.day === day ? (Number(rec.today) || 0) : (rec?.paid && Math.floor(rec.paid / 86_400_000) === day ? 1 : 0);
        const chestsClaimedToday = Math.min(2, today);
        const isUnlocked = !b.opens.length || Boolean(save?.bosses?.[b.kind]);

        return {
          ...b,
          isReady,
          cooldownRemainingMs,
          cooldownFormatted: formatBossCooldown(cooldownRemainingMs),
          shareReady,
          chestsClaimedToday,
          chestsMaxPerDay: 2,
          canClaimChest: chestsClaimedToday < 2,
          isUnlocked,
          unlockRequirement: isUnlocked ? null : (b.unlockQuest || 'Quest locked'),
          lootPreview: {
            fpDropRange: b.fpDropRange || [1100, 1300],
            guaranteedSeeds: b.guaranteedSeeds || 3,
            goldRange: b.goldRange || [1200, 2000]
          }
        };
      });

      const currentJson = JSON.stringify(computed);
      if (force || currentJson !== lastBossTimersJson) {
        lastBossTimersJson = currentJson;
        cachedBossTimers = computed;
        notifyState('BOSS_TIMERS_UPDATED', { bosses: cachedBossTimers });
      }
    } catch (err) {
      console.error('[bridge] syncBossTimers error:', err);
    }
  }

  // --- Farm Plot & Crop Growth Telemetry ---
  const BRIDGE_CROP_TIMES = {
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
    'Premium Seed': { grow: 15, premium: true },
    'Sunfire Pepper': { grow: 15, premium: true },
    'Diamond Strawberry': { grow: 15, premium: true },
    'Sapphire Blueberry': { grow: 15, premium: true },
    'Golden Pumpkin': { grow: 15, premium: true },
    'Crystal Grapes': { grow: 15, premium: true },
    Starbloom: { grow: 15, premium: true },
    'Celestial Pineapple': { grow: 15, premium: true }
  };

  function formatFarmDuration(ms) {
    if (ms <= 0) return '0s';
    const totalSec = Math.ceil(ms / 1000);
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${sec}s`;
    return `${sec}s`;
  }

  function findDoorLeadingTo(zones = [], targetMap = '') {
    if (!Array.isArray(zones) || !targetMap) return null;
    const tgt = targetMap.toLowerCase();

    // 1. Exact match in to:<target>
    let door = zones.find((z) => {
      const to = (z?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3);
      return to && to.toLowerCase() === tgt;
    });
    if (door) return door;

    // 2. Partial match in to:<target>
    door = zones.find((z) => {
      const to = (z?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3);
      return to && (to.toLowerCase().includes(tgt) || tgt.includes(to.toLowerCase()));
    });
    if (door) return door;

    // 3. Name or id or tag match
    door = zones.find((z) => {
      const tags = (z?.tags ?? []).map((t) => String(t).toLowerCase());
      const name = String(z?.name || z?.id || '').toLowerCase();
      return tags.some((t) => t.includes(tgt)) || name.includes(tgt);
    });
    return door || null;
  }

  async function travelThroughDoor(play, door) {
    if (!play || !door) return false;

    const to = (door.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3);
    const mapIdNow = () => String(play.app?.doc?.id || '').toLowerCase();
    const before = mapIdNow();
    const settled = () => mapIdNow() !== before && !play.crossing && !play.travelling;

    // Let any in-game transition finish first: play.travel refuses while crossing ||
    // travelling are set, and racing a live transition leaves the flags stuck
    if (!(await waitForTransitionFree(play, 4000))) return false;

    const dr = zoneRect(door);
    const dx = dr.x + dr.w / 2;
    const dy = dr.y + dr.h / 2;

    if (play.hero) {
      play.hero.x = dx;
      play.hero.y = dy;
    }
    if (typeof play.x === 'number') {
      play.x = dx;
      play.y = dy;
    }
    try { play.liveAgain?.(); } catch {}

    if (typeof play.travel === 'function') {
      try {
        await play.travel(door);
        // The game's transition sleeps ~1.25s internally: wait for the map to actually
        // change instead of a fixed delay (a fixed sleep raced the transition and the
        // next hop then read the old map's zones)
        if (await navWaitFor(settled, 4000)) {
          await new Promise((r) => setTimeout(r, 280));
          await waitForTransitionFree(play, 2000);
          if (mapIdNow() === (to ? to.toLowerCase() : mapIdNow()) && mapIdNow() !== before) return true;
        }
      } catch (err) {
        console.warn('[bridge] play.travel error:', err);
      }
    }

    if (to && (await syncOpenMapWithServer(play, to))) {
      return true;
    }

    // Travel failed: step the hero off the door tile so the trigger cannot re-fire on its own
    if (play.hero) play.hero.y = dy + 24;
    if (typeof play.x === 'number') play.y = dy + 24;
    return false;
  }

  async function ensurePlayerAtBossMap(play, boss) {
    if (!play?.app) return false;
    // Let any in-game transition finish before reading zones, or the next hop
    // reads the old map's doors and teleports the hero onto the wrong map
    await waitForTransitionFree(play);
    let currentDoc = play.app.doc;
    let currentMapId = String(currentDoc?.id || '').toLowerCase();
    const targetMapId = String(boss.map || '').toLowerCase();

    if (currentMapId === targetMapId) return true;

    // Step 1: If currently in interior or unrelated cave, step outside
    const isInterior = Boolean(
      currentDoc?.region === 'interiors' ||
      currentMapId.startsWith('interior_') ||
      (currentMapId.startsWith('cave_') && !targetMapId.startsWith(currentMapId.slice(0, 8)))
    );

    if (isInterior) {
      const exitDoor = (currentDoc?.zones ?? []).find((z) => (z?.tags ?? []).includes('exit') && (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')))
        || (currentDoc?.zones ?? []).find((z) => (z?.tags ?? []).includes('exit'))
        || (currentDoc?.zones ?? []).find((z) => (z?.tags ?? []).some((t) => typeof t === 'string' && t.startsWith('to:')));

      if (exitDoor) {
        notifyState('BOSS_NAVIGATING', {
          bossKind: boss.kind,
          bossName: boss.name,
          step: 'exiting_interior',
          message: 'Stepping outside...'
        });
        silentAlert('Stepping outside...');
        await travelThroughDoor(play, exitDoor);
        await waitForTransitionFree(play);
        currentDoc = play.app.doc;
        currentMapId = String(currentDoc?.id || '').toLowerCase();
      }
    }

    if (currentMapId === targetMapId) return true;

    // Step 2: If on Home Island, sail to Bloomshire
    const loc = getLocationState();
    if (loc.isHomeIsland || currentMapId === 'home_island') {
      notifyState('BOSS_NAVIGATING', {
        bossKind: boss.kind,
        bossName: boss.name,
        step: 'sailing',
        message: 'Sailing to Bloomshire...'
      });
      silentAlert('Sailing to Bloomshire...');
      await executeSetSail('bloomshire', { nested: true });
      await waitForTransitionFree(play);
      currentDoc = play.app.doc;
      currentMapId = String(currentDoc?.id || '').toLowerCase();
    }

    if (currentMapId === targetMapId) return true;

    // Step 3: Overland transitions from Bloomshire to regional wilderness
    // Bloomshire connects to Whisperwood, Stonepeak, etc.
    if (currentMapId === 'bloomshire') {
      let overlandTarget = targetMapId;
      if (targetMapId === 'whisperwood' || targetMapId.startsWith('cave_glimmer')) {
        overlandTarget = 'whisperwood';
      } else if (targetMapId === 'stonepeak' || targetMapId.startsWith('cave_gloom') || targetMapId.startsWith('cave_vault') || targetMapId.startsWith('cave_topaz') || targetMapId.startsWith('cave_old')) {
        overlandTarget = 'stonepeak';
      } else if (targetMapId === 'frosthaven') {
        overlandTarget = 'frosthaven';
      } else if (targetMapId === 'barrowmire') {
        overlandTarget = 'barrowmire';
      }

      if (overlandTarget !== 'bloomshire') {
        notifyState('BOSS_NAVIGATING', {
          bossKind: boss.kind,
          bossName: boss.name,
          step: 'entering_region',
          message: `Entering ${boss.region || overlandTarget}...`
        });
        silentAlert(`Heading to ${boss.region || overlandTarget}...`);
        const regionalDoor = findDoorLeadingTo(currentDoc?.zones, overlandTarget);
        if (regionalDoor) {
          await travelThroughDoor(play, regionalDoor);
          await waitForTransitionFree(play);
          currentDoc = play.app.doc;
          currentMapId = String(currentDoc?.id || '').toLowerCase();
        }
      }
    }

    if (currentMapId === targetMapId) return true;

    // Step 4: If on overland Stonepeak and destination is inside a cave
    if (currentMapId === 'stonepeak' && targetMapId.startsWith('cave_')) {
      const caveEntranceMap = boss.caveEntranceMap || (targetMapId.startsWith('cave_gloom') ? 'cave_gloom' : (targetMapId.startsWith('cave_vault') ? 'cave_vault' : targetMapId));
      notifyState('BOSS_NAVIGATING', {
        bossKind: boss.kind,
        bossName: boss.name,
        step: 'entering_cave',
        message: `Entering ${boss.place || 'cave'}...`
      });
      silentAlert('Entering cave...');
      const caveDoor = findDoorLeadingTo(currentDoc?.zones, caveEntranceMap)
        || findDoorLeadingTo(currentDoc?.zones, boss.caveDoorTag ? boss.caveDoorTag.replace('to:', '') : 'cave');
      if (caveDoor) {
        await travelThroughDoor(play, caveDoor);
        await waitForTransitionFree(play);
        currentDoc = play.app.doc;
        currentMapId = String(currentDoc?.id || '').toLowerCase();
      }
    }

    if (currentMapId === targetMapId) return true;

    // Step 5: Multi-floor subterranean descent (e.g. cave_gloom -> cave_gloom_2 -> cave_gloom_3)
    let descentHops = 0;
    while (currentMapId !== targetMapId && currentMapId.startsWith('cave_') && descentHops < 5) {
      descentHops++;
      const nextDoor = findDoorLeadingTo(currentDoc?.zones, targetMapId)
        || (currentDoc?.zones ?? []).find((z) => {
          const to = (z?.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3);
          return to && to.startsWith(currentMapId.slice(0, 9)) && to > currentMapId;
        });

      if (nextDoor) {
        const nextMap = (nextDoor.tags ?? []).find((t) => typeof t === 'string' && t.startsWith('to:'))?.slice(3) || targetMapId;
        notifyState('BOSS_NAVIGATING', {
          bossKind: boss.kind,
          bossName: boss.name,
          step: 'descending_cave',
          message: `Descending deeper into ${nextMap}...`
        });
        await travelThroughDoor(play, nextDoor);
        await waitForTransitionFree(play);
        currentDoc = play.app.doc;
        currentMapId = String(currentDoc?.id || '').toLowerCase();
      } else {
        break;
      }
    }

    return currentMapId === targetMapId;
  }

  // Direct map jump using the game's own Recall entry sequence (openMap + artIn).
  async function teleportToBossMap(play, mapId) {
    const app = play?.app;
    if (!app || typeof app.openMap !== 'function') return false;
    try {
      await app.openMap(mapId);
      if (String(app.doc?.id || '').toLowerCase() !== mapId) return false;
      if (typeof play.artIn === 'function') await play.artIn(app.doc);
      if (typeof play.build === 'function') play.build();
      await waitForTransitionFree(play);
      return String(app.doc?.id || '').toLowerCase() === mapId;
    } catch (err) {
      console.warn('[bridge] boss teleport failed:', err);
      return false;
    }
  }

  async function executeBossNavigation(bossKind) {
    const play = getPlay();
    if (!play) {
      notifyState('BOSS_NAVIGATION_RESULT', { success: false, message: 'Game client not ready' });
      return;
    }

    const boss = BRIDGE_BOSS_CATALOG.find((b) => b.kind === bossKind);
    if (!boss) {
      notifyState('BOSS_NAVIGATION_RESULT', { success: false, message: 'Unknown boss target' });
      return;
    }
    if (!tryBeginNavigation('boss')) {
      notifyState('BOSS_NAVIGATION_RESULT', {
        bossKind: boss.kind,
        bossName: boss.name,
        success: false,
        message: 'Another navigation is in progress — try again in a moment'
      });
      return;
    }

    try {
      notifyState('BOSS_NAVIGATING', {
        bossKind: boss.kind,
        bossName: boss.name,
        step: 'starting',
        message: `Routing to ${boss.name} (${boss.place})...`
      });
      silentAlert(`Heading to ${boss.name}...`);

      const customPos = customBossPositions[boss.kind];
      const targetX = (customPos && typeof customPos.x === 'number') ? customPos.x : boss.perimeterX;
      const targetY = (customPos && typeof customPos.y === 'number') ? customPos.y : boss.perimeterY;
      const isCustom = Boolean(customPos && typeof customPos.x === 'number');

      const nav = await navigateToTarget(play, {
        map: boss.map,
        allowClientFallback: true
      });
      if (!nav.ok) {
        notifyState('BOSS_NAVIGATION_RESULT', {
          bossKind: boss.kind,
          bossName: boss.name,
          success: false,
          message: `Could not reach ${boss.name} arena (${boss.unlockQuest ? boss.unlockQuest + ' required' : 'Path or door locked'}).`
        });
        silentAlert(`Could not enter ${boss.name} arena`);
        return;
      }

      await waitForTransitionFree(play);
      landHeroAt(play, targetX, targetY);

      notifyState('BOSS_NAVIGATION_RESULT', {
        bossKind: boss.kind,
        bossName: boss.name,
        targetX,
        targetY,
        isCustom,
        success: true,
        message: `Arrived at ${boss.name} arena at (${targetX}, ${targetY})${isCustom ? ' [Custom Spot]' : ''}! Equip ${boss.weaponWeakness} (Immune to ${boss.weaponImmunity}).`
      });
      silentAlert(`Arrived at ${boss.name}!`);
    } catch (err) {
      notifyState('BOSS_NAVIGATION_RESULT', {
        bossKind: boss?.kind,
        bossName: boss?.name,
        success: false,
        message: err?.message || 'Boss navigation failed'
      });
    } finally {
      clearTransitionFlags(getPlay());
      endNavigation('boss');
      notifyState('LOCATION_UPDATED');
    }
  }

  // MOVE TO QUEST: teleport to where the tracked main-quest step happens.
  // The game computes the place itself (quests.js goalOf, the same call its
  // questTarget()/quest pip use), so this never hard-codes a step.
  // (pure twins of src/lib/quest-core.js helpers, kept inline: this file has no imports)
  function rectMid(r) {
    if (!Array.isArray(r) || r.length < 4 || r.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
    return { x: Math.round(r[0] + r[2] / 2), y: Math.round(r[1] + r[3] / 2) };
  }
  function questGoalPoint(goal) {
    if (!goal || typeof goal !== 'object') return null;
    const spot = goal.spot ? rectMid(goal.spot) : null;
    if (spot) return spot;
    return rectMid(goal.r);
  }

  let questsModule = null;
  async function getQuestsModule() {
    if (questsModule) return questsModule;
    const link = document.querySelector('link[rel="modulepreload"][href*="quests.js"]');
    if (!link) return null;
    questsModule = await import(link.href);
    return questsModule;
  }

  async function resolveQuestGoal(play) {
    const q = await getQuestsModule();
    if (!q || typeof q.goalOf !== 'function' || typeof q.trackedOf !== 'function') {
      return { error: 'Quest definitions not loaded' };
    }
    const save = typeof play.localSave === 'function' ? play.localSave() : null;
    if (!save) return { error: 'No save loaded yet' };
    const ix = play.app?.world?.index;
    const t = q.trackedOf(save, play.inv);
    if (!t) return { error: 'No quest is being tracked — open the journal and track one' };
    const goal = q.goalOf(save, t.q, ix);
    if (!goal || !goal.map) return { error: 'No destination for this step' };
    return { goal, quest: t.q, stepIx: t.ix };
  }

  async function executeQuestNavigation() {
    const play = getPlay();
    if (!play) {
      notifyState('QUEST_NAVIGATION_RESULT', { success: false, message: 'Game client not ready' });
      return;
    }
    if (!tryBeginNavigation('quest')) {
      notifyState('QUEST_NAVIGATION_RESULT', { success: false, message: 'Another navigation is in progress — try again in a moment' });
      return;
    }
    notifyState('QUEST_NAVIGATING', { message: 'Finding where your quest wants you...' });
    try {
      await waitForTransitionFree(play);
      const resolved = await resolveQuestGoal(play);
      if (resolved.error) {
        notifyState('QUEST_NAVIGATION_RESULT', { success: false, message: resolved.error });
        return;
      }
      const { goal } = resolved;
      const qp = questGoalPoint(goal);
      notifyState('QUEST_NAVIGATING', { message: `Routing to ${goal.map}...` });
      const nav = await navigateToTarget(play, {
        map: goal.map,
        x: qp?.x,
        y: qp?.y,
        allowClientFallback: true
      });
      if (!nav.ok) {
        notifyState('QUEST_NAVIGATION_RESULT', {
          success: false,
          message: `Could not reach ${goal.map} — a story gate may still be closed there`
        });
        return;
      }
      notifyState('QUEST_NAVIGATION_RESULT', {
        success: true,
        message: `At your quest${goal.label ? `: ${goal.label}` : ''} (${goal.map})`
      });
      silentAlert(goal.label || goal.map);
    } catch (err) {
      notifyState('QUEST_NAVIGATION_RESULT', { success: false, message: err?.message || 'Quest navigation failed' });
    } finally {
      clearTransitionFlags(getPlay());
      endNavigation('quest');
      notifyState('LOCATION_UPDATED');
    }
  }

  function getEnergy() {
    const play = getPlay();
    const now = Date.now();
    if (typeof play?.energy?.value === 'function') {
      const v = play.energy.value(now);
      if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * 10) / 10;
    }
    const fromEnergy = extractNumeric(play?.energy?.val, null);
    if (fromEnergy !== null) return Math.round(fromEnergy * 10) / 10;
    const fromSave = extractNumeric(play?.localSave?.()?.energy, null);
    if (fromSave !== null) return Math.round(fromSave * 10) / 10;
    return 100;
  }

  // Session FP tracking: remember the first fpDay.n seen this session and
  // accumulate every increase (day rollover resets the counter, so only
  // same-day increases count as gains; a drop means a new day started).
  let sessionFpBaseline = null;
  let sessionFpGained = 0;
  let sessionFpLastDay = null;

  function trackSessionFp(fpEarnedToday, dayStamp) {
    const fp = Math.max(0, Number(fpEarnedToday) || 0);
    if (sessionFpBaseline === null) {
      sessionFpBaseline = fp;
      sessionFpLastDay = dayStamp;
      return;
    }
    if (dayStamp !== sessionFpLastDay) {
      // new day: today's counter restarts, gains keep accumulating
      sessionFpBaseline = fp;
      sessionFpLastDay = dayStamp;
      return;
    }
    if (fp > sessionFpBaseline) {
      sessionFpGained += fp - sessionFpBaseline;
      sessionFpBaseline = fp;
    } else if (fp < sessionFpBaseline) {
      sessionFpBaseline = fp;
    }
  }

  // FP farmed during the current daily-task cycle: keyed to the daily reset stamp so
  // it starts from zero with the tasks. A mid-cycle drop of the game's own counter is
  // folded in instead of losing what was already farmed.
  let fpCycleDay = null;
  let fpCycleBase = 0;
  let fpCycleGain = 0;

  function trackDailyFpCycle(fpEarnedToday, dailyDay) {
    const fp = Math.max(0, Number(fpEarnedToday) || 0);
    if (dailyDay === null || dailyDay === undefined) return fpCycleGain;
    if (dailyDay !== fpCycleDay) {
      fpCycleDay = dailyDay;
      fpCycleBase = 0;
      fpCycleGain = fp;
      return fpCycleGain;
    }
    fpCycleGain = Math.max(fpCycleGain, fp - fpCycleBase);
    return fpCycleGain;
  }

  // Size of the newest single FP increase seen between two polls, so the HUD can
  // print "12,480 FP this day (+340 FP)" instead of a running session sum.
  let fpLastGainDay = null;
  let fpLastGain = 0;
  let fpLastSeen = null;

  function trackLastFpGain(fpEarnedToday, dailyDay) {
    const fp = Math.max(0, Number(fpEarnedToday) || 0);
    if (dailyDay === null || dailyDay === undefined) return fpLastGain;
    if (dailyDay !== fpLastGainDay) {
      fpLastGainDay = dailyDay;
      fpLastSeen = fp;
      fpLastGain = 0;
      return fpLastGain;
    }
    if (fpLastSeen !== null && fp > fpLastSeen) fpLastGain = fp - fpLastSeen;
    fpLastSeen = fp;
    return fpLastGain;
  }

  function getEnergyTelemetry() {
    try { installChestFpHook(); } catch (_) {}
    const play = getPlay();
    const current = getEnergy();
    const rawMax = play?.energy?.max ?? play?.hero?.maxEnergy ?? play?.localSave?.()?.maxEnergy ?? 100;
    const max = extractNumeric(rawMax, 100);
    const isResting = !!(play?.hero?.resting || play?.hero?.place === 'bath' || play?.hero?.place === 'spring');
    const regenRate = isResting ? 0.3 : 0.1;
    const saveDoc = play?.localSave?.() ?? play?.session?.save ?? null;
    const rawFp = saveDoc?.fpDay?.n ?? play?.ctx?.save?.fpDay?.n ?? 0;
    const fpEarnedToday = extractNumeric(rawFp, 0);
    const rawFlatFp = saveDoc?.fp ?? play?.ctx?.save?.fp ?? 0;
    const flatFpBalance = extractNumeric(rawFlatFp, 0);
    const dayStamp = saveDoc?.fpDay?.day ?? play?.ctx?.save?.fpDay?.day ?? null;
    const boardDay = cachedDailyBoard?.day ?? saveDoc?.daily?.day ?? play?.app?.session?.save?.daily?.day ?? null;
    // Use the newest day between fpDay.day and daily.day (never flip backwards)
    // so fpCycleDay, localStorage fpTracker, and cloud FP sync all reset together.
    const cycleDay = pickNewestDayStamp(dayStamp, boardDay);
    const fpFarmedToday = trackDailyFpCycle(fpEarnedToday, cycleDay);
    const fpLastSingleGain = trackLastFpGain(fpEarnedToday, cycleDay);
    trackSessionFp(fpEarnedToday, dayStamp);
    const liveBalance = readSaveFpBalance(play);
    const trackerDay = cycleDay ?? Math.floor(Date.now() / 86400000);
    ensureFpTrackerDay(trackerDay, liveBalance);
    if (typeof liveBalance === 'number') syncSaveFpPoll(liveBalance, trackerDay);
    const hasTrackedDay = fpTracker.day !== null;
    return {
      hasHandle: !!play,
      current,
      max,
      isResting,
      regenRate,
      fpEarnedToday,
      fpFarmedToday,
      fpCycleDay,
      fpFarmedDay: fpCycleDay,
      fpLastGain: fpLastSingleGain,
      fpPrizeToday: chestFpTotal,
      fpPrizeLastGain: chestFpLastGain,
      flatFpBalance,
      realFpToday: hasTrackedDay ? fpTracker.total : fpFarmedToday + chestFpTotal,
      realLastGain: fpTracker.lastGain > 0 ? fpTracker.lastGain : Math.max(fpLastSingleGain, chestFpLastGain),
      realLastAction: fpTracker.lastAction || null,
      realLastLabel: fpTracker.lastLabel || null,
      realLastAt: fpTracker.lastAt || 0,
      fpDropSeq: fpTracker.seq || 0,
      fpByAction: { ...fpTracker.byAction },
      fpRecentDrops: [...(fpTracker.recent || [])],
      sessionFpGained,
      sessionFpBaseline,
      sessionFpReceived: Math.max(sessionRealFpTotal, sessionFpGained + sessionPrizeFp)
    };
  }

  function getHeldTool() {
    return getHero()?.held?.() ?? null;
  }

  function checkSafety() {
    const play = getPlay();
    if (!play) return 'GAME_NOT_READY';

    const checkCard = document.querySelector('.check-card, .emp-card.check-card, div[class*="check-card"]');
    if (checkCard) return 'HUMAN_CHECK';

    if (play.travelling || play.crossing || play.uiLock) return 'TRANSITION_LOCK';

    const held = getHeldTool();
    const isRod = held && (
      held.use === 'fish' ||
      String(held.id || '').toLowerCase().includes('rod') ||
      String(held.name || '').toLowerCase().includes('rod')
    );
    if (!isRod) return 'NO_ROD_EQUIPPED';

    if (settings.stopOnLowDurability && typeof held.dur === 'number' && held.dur <= 1) {
      return 'LOW_DURABILITY';
    }

    const energy = getEnergy();
    if (
      settings.energyBudget > 0 &&
      typeof energy === 'number' &&
      typeof fishingEnergyAtStart === 'number' &&
      fishingEnergyAtStart - energy >= settings.energyBudget
    ) return 'ENERGY_BUDGET_USED';

    return null;
  }

  function sendMouseButton(type) {
    const canvas = document.querySelector('canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    canvas.dispatchEvent(new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: type === 'mousedown' ? 1 : 0,
      clientX: cx,
      clientY: cy
    }));
  }

  function triggerStrike() {
    if (strikeTriggered) return;
    strikeTriggered = true;
    const play = getPlay();
    const hero = play?.hero;
    const elapsedCastMs = activeCastStartMs > 0 ? Math.max(0, Date.now() - activeCastStartMs) : 0;
    if (typeof hero?.strike === 'function') {
      hero.strike();
    } else if (typeof play?.fish?.strike === 'function') {
      play.fish.strike();
    } else if (typeof play?.act === 'function') {
      play.act('fish.strike', {});
    } else {
      sendMouseButton('mousedown');
      setTimeout(() => sendMouseButton('mouseup'), 40);
    }
    addDiagnostic({
      action: 'STRIKE',
      elapsedCastMs,
      reason: 'Inner core needle strike'
    });
    notifyState('STRIKE_EXECUTED', { elapsedCastMs });
  }

  function triggerDeepStrike() {
    const play = getPlay();
    const hero = play?.hero;
    const isDeep = Boolean(hero?.deep);
    if (hero?.deep && typeof hero.deep.press === 'function') {
      hero.deep.press();
    } else if (typeof play?.fish?.deepStrike === 'function') {
      play.fish.deepStrike();
    } else if (typeof play?.act === 'function') {
      play.act('fish.deepStrike', {});
    } else {
      sendMouseButton('mousedown');
      setTimeout(() => sendMouseButton('mouseup'), 40);
    }
    addDiagnostic({
      action: 'DEEP_STRIKE',
      reason: 'Lucky Fish deep strike',
      deep: isDeep
    });
    notifyState('DEEP_STRIKE_EXECUTED');
  }

  function triggerCast() {
    const play = getPlay();
    if (!play) return;
    const reason = checkSafety();
    if (reason) {
      safetyPausedReason = reason;
      notifyState('SAFETY_PAUSE');
      return;
    }

    safetyPausedReason = null;
    isCasting = true;
    strikeTriggered = false;
    activeCastStartMs = Date.now();
    sessionStats.totalCasts++;
    sessionStats.lastCastMs = activeCastStartMs;

    const hero = play.hero;
    if (typeof hero?.castLine === 'function' && typeof hero?.waterWithin === 'function' && hero.waterWithin(12, 120)) {
      hero.castLine(0.4);
    } else if (typeof hero?.fish === 'function') {
      hero.fish();
    } else if (typeof play?.fish?.cast === 'function') {
      play.fish.cast();
    } else if (typeof play?.act === 'function') {
      play.act('fish.cast', {});
    } else {
      sendMouseButton('mousedown');
      setTimeout(() => sendMouseButton('mouseup'), 60);
    }

    notifyState('CAST_STARTED');
  }

  function scheduleNextCast() {
    if (!helperActive || !settings.autoCastEnabled) return;
    if (recastTimer) clearTimeout(recastTimer);
    const delay = getRandomDelay(settings.interCastDelayMinMs, settings.interCastDelayMaxMs);
    recastTimer = setTimeout(() => {
      recastTimer = null;
      if (helperActive && settings.autoCastEnabled) {
        triggerCast();
      }
    }, delay);
  }

  function resolveFishingState(play) {
    if (!play) return null;
    if (play.fish && typeof play.fish === 'object') {
      return play.fish;
    }

    const hero = play.hero;
    if (!hero) return null;

    const hasLine = Boolean(hero.line);
    const poseName = String(hero.pose?.name || '');
    const isCastingPose = poseName === 'fishCast';
    const isWaitingPose = poseName === 'fishWait';
    const isBitePose = poseName === 'fishBite';
    const isReelPose = poseName === 'fishReel' || poseName === 'fishLand';

    const fishGame = hero.fishGame || null;
    const lucky = hero.lucky || null;
    const deep = hero.deep || null;

    const isHooked = Boolean(fishGame);
    const isLucky = Boolean(lucky);
    const isDeep = Boolean(deep);

    const isEngaged = hasLine || isCastingPose || isWaitingPose || isBitePose || isReelPose || isHooked || isLucky || isDeep;
    if (!isEngaged) return null;

    let luckyState = null;
    if (isLucky) {
      const lNow = typeof hero.luckyNow === 'function' ? hero.luckyNow() : null;
      const s = lucky.s || {};
      const y = lNow?.y ?? s.y ?? 0.5;
      const c = lNow?.c ?? s.c ?? 0.5;
      const band = lNow?.band ?? s.band ?? 0.177;
      luckyState = {
        y,
        v: s.v ?? 0,
        c,
        band,
        readyToStrike: false
      };
    }

    const needlePos = typeof hero.needle === 'function' ? hero.needle() : 0.5;

    return {
      active: true,
      casting: isCastingPose,
      waiting: isWaitingPose,
      hooked: isHooked,
      lucky: luckyState,
      deep: isDeep,
      pos: needlePos,
      phase: fishGame?.phase ?? 0,
      t: fishGame?.t ?? 0,
      speed: fishGame?.speed ?? 1,
      velocity: undefined,
      at: fishGame?.at ?? 0.4,
      band: fishGame?.band ?? 0.18,
      slack: 0.02,
      strike: () => {
        if (typeof hero.strike === 'function') hero.strike();
        else if (typeof play.act === 'function') play.act('strike', {});
        else sendMouseButton('mousedown');
      },
      deepStrike: () => {
        if (hero.deep && typeof hero.deep.press === 'function') hero.deep.press();
        else sendMouseButton('mousedown');
      },
      setHold: (hold) => {
        if (hero.lucky) hero.lucky.hold = hold;
      },
      cast: () => {
        if (typeof hero.castLine === 'function' && typeof hero.waterWithin === 'function' && hero.waterWithin(12, 120)) {
          hero.castLine(0.4);
        } else if (typeof hero.fish === 'function') {
          hero.fish();
        } else if (typeof play.act === 'function') {
          play.act('fish', {});
        } else {
          sendMouseButton('mousedown');
          setTimeout(() => sendMouseButton('mouseup'), 60);
        }
      }
    };
  }

  let wasFishingActive = false;
  let luckyHoldState = false;
  let lastNeedleLogTime = 0;

  function mainLoop() {
    const play = getPlay();
    const hero = play?.hero;
    const fish = resolveFishingState(play);
    const activeMinigame = Boolean(fish && (fish.active || fish.casting || fish.waiting || fish.hooked || fish.lucky || fish.deep));

    if (wasFishingActive && !activeMinigame) {
      isCasting = false;
      strikeTriggered = false;
      if (luckyHoldState) {
        luckyHoldState = false;
        sendMouseButton('mouseup');
      }
      sessionStats.successfulCatches++;
      checkFishingQuota();
      notifyState('CATCH_COMPLETED');
      if (helperActive && settings.autoCastEnabled) {
        scheduleNextCast();
      }
    }
    wasFishingActive = activeMinigame;

    if (helperActive && activeMinigame && fish) {
      const reason = checkSafety();
      if (reason) {
        safetyPausedReason = reason;
        if (luckyHoldState) {
          luckyHoldState = false;
          sendMouseButton('mouseup');
        }
        notifyState('SAFETY_PAUSE');
      } else if (fish.lucky && settings.luckyFishSolver) {
        const s = fish.lucky;
        if (s.readyToStrike) {
          if (luckyHoldState) {
            luckyHoldState = false;
            sendMouseButton('mouseup');
          }
          triggerDeepStrike();
        } else {
          const shouldHold = solveLuckyStep({
            y: s.y ?? 0.5,
            v: s.v ?? 0,
            c: s.c ?? 0.5,
            band: s.band ?? 0.177
          });
          if (shouldHold !== luckyHoldState) {
            luckyHoldState = shouldHold;
            if (typeof fish.setHold === 'function') {
              fish.setHold(shouldHold);
            } else {
              sendMouseButton(shouldHold ? 'mousedown' : 'mouseup');
            }
          }
        }
      } else if (fish.hooked) {
        if (activeCastStartMs === 0) {
          activeCastStartMs = Date.now() - 600;
        }
        const elapsedCastMs = activeCastStartMs > 0 ? Math.max(0, Date.now() - activeCastStartMs) : 600;
        const at = fish.at ?? 0.4;
        const band = fish.band ?? 0.18;
        const slack = fish.slack ?? 0.02;
        const needlePos = typeof hero?.needle === 'function' ? hero.needle() : (typeof fish.pos === 'number' ? fish.pos : 0.5);
        const zoneCenter = at + (band / 2);
        const inBand = needlePos >= (at - 0.002) && needlePos <= (at + band + 0.002);
        const inCore = Math.abs(needlePos - zoneCenter) <= (band * 0.40);
        const fishGameTime = hero?.fishGame?.t ?? fish.t ?? 0;
        const isUrgent = fishGameTime > 2.0;

        const evalResult = evaluatePrecisionStrike(
          {
            pos: needlePos,
            phase: fish.phase,
            speed: fish.speed ?? 1,
            velocity: fish.velocity
          },
          {
            at,
            band,
            slack
          },
          {
            elapsedCastMs,
            minServerDurationMs: CONSTANTS.minReelDurationMs
          }
        );

        const serverSafe = elapsedCastMs >= CONSTANTS.minReelDurationMs;
        const strikeAllowed = settings.perfectReelEnabled ? (
          evalResult.readyToStrike ||
          (inBand && inCore) ||
          (isUrgent && inBand)
        ) : inBand;

        const shouldStrike = serverSafe && strikeAllowed;

        if (shouldStrike) {
          triggerStrike();
        } else if (evalResult.suppressReason && Date.now() - lastNeedleLogTime > 600) {
          lastNeedleLogTime = Date.now();
          addDiagnostic({
            action: 'SUPPRESS',
            reason: evalResult.suppressReason,
            needlePos: Math.round(evalResult.needlePos * 100) / 100
          });
        }
      }
    } else if (helperActive && !activeMinigame && !isCasting && !recastTimer && settings.autoCastEnabled) {
      const reason = checkSafety();
      if (!reason) {
        scheduleNextCast();
      } else if (reason !== safetyPausedReason) {
        safetyPausedReason = reason;
        notifyState('SAFETY_PAUSE');
      }
    }

    requestAnimationFrame(mainLoop);
  }

  // --- Daily Task Board Sync & Auto-Solvers ---
  let cachedDailyBoard = null;
  let lastDailyJson = '';

  const DAILY_TASK_CATALOG = {
    // Official 19 Bloomshire Daily Tasks (src/lib/task-core.js)
    water15: { text: 'Water 15 crops', tier: 'easy', stars: 1, fp: 800, n: 15, zoneHint: 'Farm Fields', toolNeeded: 'tool:can' },
    harvest10: { text: 'Harvest 10 crops', tier: 'easy', stars: 1, fp: 800, n: 10, zoneHint: 'Farm Fields', toolNeeded: null },
    forage4: { text: 'Pick 4 mushrooms in the wild', tier: 'easy', stars: 1, fp: 800, n: 4, zoneHint: 'Whisperwood & Southvale', toolNeeded: null },
    chop2: { text: 'Fell 2 trees in the Woodlot', tier: 'easy', stars: 1, fp: 800, n: 2, zoneHint: 'Woodlot & Forests', toolNeeded: 'tool:axe' },
    fish5: { text: 'Catch 5 fish', tier: 'easy', stars: 1, fp: 800, n: 5, zoneHint: 'Rivers, Lakes & Sea', toolNeeded: 'tool:rod' },
    kill5: { text: 'Defeat 5 creatures', tier: 'easy', stars: 1, fp: 800, n: 5, zoneHint: 'The Wilds & Dungeons', toolNeeded: null },
    cook5: { text: 'Cook 5 dishes', tier: 'medium', stars: 2, fp: 1600, n: 5, zoneHint: 'Farmhouse Kitchen Stove', toolNeeded: null },
    mine15: { text: 'Break 15 rocks', tier: 'medium', stars: 2, fp: 1600, n: 15, zoneHint: 'Mines & Stonepeak', toolNeeded: 'tool:pickaxe' },
    net3: { text: 'Net 3 butterflies', tier: 'medium', stars: 2, fp: 1600, n: 3, zoneHint: 'Meadows & Whisperwood', toolNeeded: 'tool:bugnet' },
    order2: { text: 'Fill 2 orders at the General Store', tier: 'medium', stars: 2, fp: 1600, n: 2, zoneHint: 'Town Square Store', toolNeeded: null },
    kill20: { text: 'Defeat 20 creatures', tier: 'medium', stars: 2, fp: 1600, n: 20, zoneHint: 'The Wilds & Dungeons', toolNeeded: null },
    fish12: { text: 'Catch 12 fish', tier: 'medium', stars: 2, fp: 1600, n: 12, zoneHint: 'Rivers, Lakes & Sea', toolNeeded: 'tool:rod' },
    harvest30: { text: 'Harvest 30 crops', tier: 'medium', stars: 2, fp: 1600, n: 30, zoneHint: 'Farm Fields', toolNeeded: null },
    boss1: { text: 'Defeat a boss', tier: 'hard', stars: 3, fp: 2500, n: 1, zoneHint: 'World Bosses & Dungeons', toolNeeded: null },
    kill50: { text: 'Defeat 50 creatures', tier: 'hard', stars: 3, fp: 2500, n: 50, zoneHint: 'Dungeons & Arena', toolNeeded: null },
    fish25: { text: 'Catch 25 fish', tier: 'hard', stars: 3, fp: 2500, n: 25, zoneHint: 'Rivers, Lakes & Sea', toolNeeded: 'tool:rod' },
    cook15: { text: 'Cook 15 dishes', tier: 'hard', stars: 3, fp: 2500, n: 15, zoneHint: 'Farmhouse Kitchen Stove', toolNeeded: null },
    mine40: { text: 'Break 40 rocks', tier: 'hard', stars: 3, fp: 2500, n: 40, zoneHint: 'Mines & Stonepeak', toolNeeded: 'tool:pickaxe' },
    order5: { text: 'Fill 5 orders at the General Store', tier: 'hard', stars: 3, fp: 2500, n: 5, zoneHint: 'Town Square Store', toolNeeded: null },

    // Legacy Fallbacks
    harvest25: { text: 'Harvest 25 crops', tier: 'medium', stars: 2, fp: 1600, n: 25, zoneHint: 'Home Farm Plot', toolNeeded: null },
    mine8: { text: 'Mine 8 rocks', tier: 'easy', stars: 1, fp: 800, n: 8, zoneHint: 'Stonepeak / Caves', toolNeeded: 'tool:pickaxe' },
    mine20: { text: 'Mine 20 rocks', tier: 'medium', stars: 2, fp: 1600, n: 20, zoneHint: 'Stonepeak / Caves', toolNeeded: 'tool:pickaxe' },
    chop8: { text: 'Chop 8 trees', tier: 'medium', stars: 2, fp: 1600, n: 8, zoneHint: 'Woodlot / Forest', toolNeeded: 'tool:axe' },
    forage6: { text: 'Forage 6 wild items', tier: 'easy', stars: 1, fp: 800, n: 6, zoneHint: 'Meadows & Woods', toolNeeded: null },
    bug5: { text: 'Catch 5 bugs', tier: 'easy', stars: 1, fp: 800, n: 5, zoneHint: 'Meadows & Fields', toolNeeded: 'tool:bugnet' },
    cook2: { text: 'Cook 2 dishes', tier: 'easy', stars: 1, fp: 800, n: 2, zoneHint: 'Kitchen / Campfire', toolNeeded: null }
  };

  function parseDailyTasks(dailyDoc, now = Date.now(), carriedBag = []) {
    if (!dailyDoc) return null;

    const rawList = Array.isArray(dailyDoc.list)
      ? dailyDoc.list
      : (Array.isArray(dailyDoc.tasks)
        ? dailyDoc.tasks
        : (Array.isArray(dailyDoc) ? dailyDoc : null));

    if (!rawList) return null;

    const nextResetMs = (Math.floor(now / 86400000) + 1) * 86400000;
    const msLeft = Math.max(0, nextResetMs - now);
    const hrs = Math.floor(msLeft / 3600000);
    const mins = Math.floor((msLeft % 3600000) / 60000);
    const secs = Math.floor((msLeft % 60000) / 1000);
    const resetCountdownFormatted = `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;

    const bagArr = Array.isArray(carriedBag) ? carriedBag : [];
    const hasTool = (toolId) => {
      if (!toolId) return true;
      const held = getHeldTool();
      const cleanTool = toolId.replace('tool:', '').toLowerCase();
      const checkItem = (item) => {
        if (!item) return false;
        const id = String(item.id || '').toLowerCase();
        const use = String(item.use || '').toLowerCase();
        if (cleanTool === 'axe' && (id.includes('pickaxe') || use === 'pickaxe')) return false;
        if (id === toolId.toLowerCase() || use === cleanTool) return true;
        const tokens = id.split(/[:_\s-]+/);
        return tokens.includes(cleanTool);
      };
      if (held && checkItem(held)) return true;
      return bagArr.some(checkItem);
    };

    let totalFpEarned = 0;
    let totalFpPossible = 0;
    let completedCount = 0;

    const tasks = rawList.map((t) => {
      const meta = DAILY_TASK_CATALOG[t.id] || {
        text: t.text || t.id,
        tier: t.tier || 'easy',
        stars: t.stars || 1,
        fp: t.fp || 800,
        n: t.goal || 1,
        zoneHint: 'Bloomshire Valley',
        toolNeeded: null
      };
      const goal = meta.n || t.goal || 1;
      const current = Math.min(goal, Math.max(0, t.n ?? t.current ?? (t.done ? goal : 0)));
      const done = Boolean(t.done || current >= goal);
      if (done) {
        completedCount++;
        totalFpEarned += meta.fp;
      }
      totalFpPossible += meta.fp;

      const actionPlan = buildTaskActionPlan(t.id, current, goal, done, bagArr);

      return {
        id: t.id,
        tier: meta.tier || 'easy',
        text: meta.text,
        stars: meta.stars,
        fpReward: meta.fp,
        current,
        goal,
        done,
        progressRatio: goal > 0 ? Math.min(1, current / goal) : 0,
        zoneHint: meta.zoneHint,
        toolNeeded: meta.toolNeeded,
        hasTool: hasTool(meta.toolNeeded),
        actionPlan
      };
    });

    const allDone = tasks.length > 0 && completedCount === tasks.length;
    const bonusClaimed = Boolean(dailyDoc.bonusClaimed || dailyDoc.bonus);
    const bonusClaimable = allDone && !bonusClaimed;

    return {
      day: dailyDoc.day ?? Math.floor(now / 86400000),
      tasks,
      completedCount,
      totalTasks: tasks.length,
      totalFpEarned,
      totalFpPossible: totalFpPossible || 8100,
      bonusClaimed,
      bonusClaimable,
      resetCountdownFormatted
    };
  }

  function buildTaskActionPlan(taskId, current, goal, done, bagArr) {
    if (done) return null;
    const portionsNeeded = Math.max(1, goal - current);

    if (taskId === 'cook2' || taskId === 'cook5' || taskId === 'cook15') {
      const fishItems = bagArr.filter((i) => i && ['bass', 'carp', 'perch', 'shad', 'chub', 'sunfish', 'sardine', 'anchovy', 'salmon', 'pike', 'tuna'].includes(String(i.id || '').toLowerCase()));
      const totalFish = fishItems.reduce((acc, i) => acc + (i.n ?? 1), 0);
      const eggItem = bagArr.find((i) => i && String(i.id || '').toLowerCase() === 'egg');
      const totalEggs = eggItem ? (eggItem.n ?? 1) : 0;

      let recipeName = 'Grilled Fish';
      let available = totalFish;
      if (totalEggs > totalFish) {
        recipeName = 'Fried Egg';
        available = totalEggs;
      }

      const batchSize = Math.min(portionsNeeded, available);
      if (batchSize <= 0) {
        return {
          taskId,
          actionType: 'COOK_BATCH',
          canExecute: false,
          buttonLabel: 'Need Fish or Eggs to Cook',
          disabledReason: 'Carry fish or eggs in your bag first'
        };
      }

      return {
        taskId,
        actionType: 'COOK_BATCH',
        canExecute: true,
        buttonLabel: `Quick Cook (${batchSize}x ${recipeName})`,
        recipeName,
        portionsNeeded: batchSize
      };
    }

    if (taskId === 'order2' || taskId === 'order5') {
      return {
        taskId,
        actionType: 'DELIVER_ORDER',
        canExecute: true,
        buttonLabel: `Fulfill Orders (${portionsNeeded}x)`,
        portionsNeeded
      };
    }

    if (taskId === 'fish5' || taskId === 'fish12' || taskId === 'fish25') {
      return {
        taskId,
        actionType: 'SYNC_FISHING',
        canExecute: true,
        buttonLabel: `Auto-Fish Goal (${current}/${goal})`,
        portionsNeeded
      };
    }

    return null;
  }

  function evaluateFishingQuota(activeTasks = [], successfulCatches = 0) {
    if (!Array.isArray(activeTasks)) return { shouldHalt: false, linkedTask: null, quotaTarget: 0 };
    const fishingTask = activeTasks.find((t) => t && (t.id === 'fish5' || t.id === 'fish12' || t.id === 'fish25'));
    if (!fishingTask) return { shouldHalt: false, linkedTask: null, quotaTarget: 0 };

    const goal = fishingTask.goal ?? (fishingTask.id === 'fish25' ? 25 : fishingTask.id === 'fish12' ? 12 : 5);
    const current = Math.max(fishingTask.current ?? 0, successfulCatches);
    const isDone = !!fishingTask.done || current >= goal;

    return {
      shouldHalt: isDone,
      linkedTask: fishingTask.id,
      quotaTarget: goal
    };
  }

  function checkFishingQuota() {
    if (!settings.syncFishingQuota || !cachedDailyBoard) return;
    const quota = evaluateFishingQuota(cachedDailyBoard.tasks, sessionStats.successfulCatches);
    if (quota.shouldHalt) {
      helperActive = false;
      if (recastTimer) {
        clearTimeout(recastTimer);
        recastTimer = null;
      }
      notifyState('FISHING_QUOTA_REACHED', {
        taskId: quota.linkedTask,
        targetCatch: quota.quotaTarget
      });
    }
  }

  function resolveGameSave(play) {
    if (!play) return null;
    return play.localSave?.() ??
      play.app?.session?.save ??
      play.session?.save ??
      play.rulesCtx?.()?.save ??
      (typeof window !== 'undefined' && typeof window.saveDoc === 'function' ? window.saveDoc() : null) ??
      window.bloomshire?.save ??
      window.save ??
      null;
  }

  function syncDailyTasks(force = false) {
    const play = getPlay();
    if (!play) return;
    let save = resolveGameSave(play);
    const boardFromInstance = typeof play.taskBoard?.board === 'function' ? play.taskBoard.board() : null;
    let daily = boardFromInstance ?? save?.daily ?? play.session?.save?.daily ?? play.app?.session?.save?.daily ?? null;

    if (!daily && !play.dailyWhy?.(save)) {
      if (typeof play.act === 'function') {
        play.act?.('daily.look', {});
      } else if (typeof play.session?.act === 'function') {
        play.session?.act?.('daily.look', {});
      }
      save = resolveGameSave(play);
      daily = (typeof play.taskBoard?.board === 'function' ? play.taskBoard.board() : null) ?? save?.daily ?? play.session?.save?.daily ?? play.app?.session?.save?.daily ?? null;
      if (!daily) return;
    }

    const currentJson = JSON.stringify(daily);
    if (force || currentJson !== lastDailyJson) {
      lastDailyJson = currentJson;
      const hotbar = play.inv?.hotbar ?? save?.hotbar ?? [];
      const bag = play.inv?.bag ?? save?.bag ?? [];
      const carried = Array.isArray(hotbar) && Array.isArray(bag)
        ? [...hotbar, ...bag]
        : (Array.isArray(hotbar) ? hotbar : (Array.isArray(bag) ? bag : []));
      cachedDailyBoard = parseDailyTasks(daily, Date.now(), carried);
      notifyState('DAILY_TASKS_UPDATED', { board: cachedDailyBoard });
    }
  }

  // --- General Store Orders Core & Sync (REA Bloomshire v/6a23691782d2) ---
  const DEFAULT_ORDER_FP = 40;

  const ORDER_SKILLS = ['farming', 'fishing', 'mining', 'foraging', 'crafting'];

  const SKILL_META = {
    farming: { label: 'Farming', icon: '', color: '#81c784' },
    fishing: { label: 'Fishing', icon: '', color: '#64b5f6' },
    mining: { label: 'Mining', icon: '', color: '#ffb74d' },
    foraging: { label: 'Foraging', icon: '', color: '#ce93d8' },
    crafting: { label: 'Crafting', icon: '', color: '#90caf9' },
    woodcutting: { label: 'Woodcutting', icon: '', color: '#a1887f' }
  };

  const ORDERS_CONFIG = {
    perDay: 6,
    moreEvery: 3,
    moreMost: 16,
    woodPerDay: 3,
    woodXpPerLog: 10,
    refreshMost: 2,
    refreshGoldCosts: [3000, 6000],
    refreshAvynCosts: [10, 20],
    orderDayWeekdayUtc: 6, // Saturday UTC
    orderDayXpMultiplier: 2
  };

  const ITEM_SOURCE_CATALOG = {
    // Farming Crops
    carrot: { name: 'Carrot', category: 'FARMING', location: 'Farm Plot', detail: '4m growth time; Clara seeds (15g)', rainAffinity: false },
    tomato: { name: 'Tomato', category: 'FARMING', location: 'Farm Plot', detail: '10m growth time; Clara seeds (35g)', rainAffinity: false },
    potato: { name: 'Potato', category: 'FARMING', location: 'Farm Plot', detail: '6m growth time; Clara seeds (25g)', rainAffinity: false },
    cabbage: { name: 'Cabbage', category: 'FARMING', location: 'Farm Plot', detail: '15m growth time; Clara seeds (50g)', rainAffinity: false },
    cauliflower: { name: 'Cauliflower', category: 'FARMING', location: 'Farm Plot', detail: '20m growth time; Clara seeds (60g)', rainAffinity: false },
    wheat: { name: 'Wheat', category: 'FARMING', location: 'Farm Plot', detail: '8m growth time; Clara seeds (20g)', rainAffinity: false },
    strawberry: { name: 'Strawberry', category: 'FARMING', location: 'Farm Plot', detail: '25m growth time; Clara seeds (80g)', rainAffinity: false },
    pumpkin: { name: 'Pumpkin', category: 'FARMING', location: 'Farm Plot', detail: '45m growth time; Clara seeds (120g)', rainAffinity: false },
    corn: { name: 'Corn', category: 'FARMING', location: 'Farm Plot', detail: '30m growth time; Clara seeds (90g)', rainAffinity: false },
    marigold: { name: 'Marigold', category: 'FARMING', location: 'Farm Plot', detail: 'Flower crop; Clara seeds (75g)', rainAffinity: false },
    parsnip: { name: 'Parsnip', category: 'FARMING', location: 'Farm Plot', detail: 'Spring crop; Clara seeds (12g)', rainAffinity: false },
    'spring onion': { name: 'Spring Onion', category: 'FARMING', location: 'Farm Plot', detail: '6m growth time; Clara seeds (Farming 2+)', rainAffinity: false },
    onion: { name: 'Onion', category: 'FARMING', location: 'Farm Plot', detail: 'Farm crop; Clara seeds (22g)', rainAffinity: false },
    clover: { name: 'Clover', category: 'FARMING', location: 'Farm Plot', detail: 'Fast crop; Clara seeds', rainAffinity: false },
    turnip: { name: 'Turnip', category: 'FARMING', location: 'Farm Plot', detail: 'Spring crop; Clara seeds', rainAffinity: false },
    radish: { name: 'Radish', category: 'FARMING', location: 'Farm Plot', detail: 'Spring crop; Clara seeds', rainAffinity: false },
    lettuce: { name: 'Lettuce', category: 'FARMING', location: 'Farm Plot', detail: 'Leafy crop; Clara seeds', rainAffinity: false },
    sunflower: { name: 'Sunflower', category: 'FARMING', location: 'Farm Plot', detail: 'Summer flower; Clara seeds', rainAffinity: false },
    blueberry: { name: 'Blueberry', category: 'FARMING', location: 'Farm Plot', detail: 'Summer berry; Clara seeds', rainAffinity: false },
    melon: { name: 'Melon', category: 'FARMING', location: 'Farm Plot', detail: 'Summer melon; Clara seeds', rainAffinity: false },
    eggplant: { name: 'Eggplant', category: 'FARMING', location: 'Farm Plot', detail: 'Autumn crop; Clara seeds', rainAffinity: false },
    yam: { name: 'Yam', category: 'FARMING', location: 'Farm Plot', detail: 'Autumn root; Clara seeds', rainAffinity: false },
    cranberry: { name: 'Cranberry', category: 'FARMING', location: 'Farm Plot', detail: 'Autumn berry; Clara seeds', rainAffinity: false },

    // Mining Ores & Gems
    'copper ore': { name: 'Copper Ore', category: 'MINING', location: 'Stonepeak & Caves', detail: 'Mine copper nodes; Iron Pickaxe+', rainAffinity: false },
    quartz: { name: 'Quartz', category: 'MINING', location: 'Stonepeak & Caves', detail: 'Mine white crystal seams; Iron Pickaxe+', rainAffinity: false },
    'rose quartz': { name: 'Rose Quartz', category: 'MINING', location: 'Stonepeak & Caves', detail: 'Mine pink crystal seams; Iron Pickaxe+', rainAffinity: false },
    topaz: { name: 'Topaz', category: 'MINING', location: 'Caves (Tier 2)', detail: 'Mine topaz seams; Bronze Pickaxe+', rainAffinity: false },
    sapphire: { name: 'Sapphire', category: 'MINING', location: 'Caves (Tier 2)', detail: 'Mine sapphire seams; Bronze Pickaxe+', rainAffinity: false },
    moonstone: { name: 'Moonstone', category: 'MINING', location: 'Caves (Tier 2)', detail: 'Mine moonstone seams; Bronze Pickaxe+', rainAffinity: false },
    emerald: { name: 'Emerald', category: 'MINING', location: 'Deep Caves (Tier 3)', detail: 'Mine emerald nodes; Gold Pickaxe+', rainAffinity: false },
    amethyst: { name: 'Amethyst', category: 'MINING', location: 'Deep Caves (Tier 3)', detail: 'Mine amethyst nodes; Gold Pickaxe+', rainAffinity: false },
    ruby: { name: 'Ruby', category: 'MINING', location: 'Deep Caves (Tier 3)', detail: 'Mine ruby nodes; Gold Pickaxe+', rainAffinity: false },
    'gold ore': { name: 'Gold Ore', category: 'MINING', location: 'Deep Caves (Tier 4)', detail: 'Mine gold seams; Amethyst Pickaxe+', rainAffinity: false },
    diamond: { name: 'Diamond', category: 'MINING', location: 'Deep Caves (Tier 4)', detail: 'Mine diamond crystals; Amethyst Pickaxe+', rainAffinity: false },
    'iron ore': { name: 'Iron Ore', category: 'MINING', location: 'Stonepeak & Caves', detail: 'Rare metal from rocks; Mining 5+', rainAffinity: false },
    'platinum ore': { name: 'Platinum Ore', category: 'MINING', location: 'Caves', detail: 'Rare metal from rocks; Mining 10+', rainAffinity: false },

    // Fishing (Common & Ladder)
    anchovy: { name: 'Anchovy', category: 'FISHING', location: 'Ocean Pier / Sea', detail: 'Common sea fish; Fishing level 4+', rainAffinity: false },
    sardine: { name: 'Sardine', category: 'FISHING', location: 'Ocean Pier / Sea', detail: 'Common sea fish; Fishing level 2+', rainAffinity: false },
    shad: { name: 'Shad', category: 'FISHING', location: 'Town River', detail: 'River catch; Fishing level 2+', rainAffinity: true },
    carp: { name: 'Carp', category: 'FISHING', location: 'Farm Pond / River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    perch: { name: 'Perch', category: 'FISHING', location: 'River & Lake', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    'pike fish': { name: 'Pike Fish', category: 'FISHING', location: 'Deep River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    pike: { name: 'Pike Fish', category: 'FISHING', location: 'Deep River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    sunfish: { name: 'Sunfish', category: 'FISHING', location: 'River & Lake', detail: 'Common daytime catch; Basic Rod+', rainAffinity: false },
    chub: { name: 'Chub', category: 'FISHING', location: 'Town Lake / River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    'tiger trout': { name: 'Tiger Trout', category: 'FISHING', location: 'Town River', detail: 'River catch; Basic Rod+', rainAffinity: true },
    bass: { name: 'Bass', category: 'FISHING', location: 'Town Lake / River', detail: 'Common catch; Basic Rod+', rainAffinity: true },
    'large mouth bass': { name: 'Large Mouth Bass', category: 'FISHING', location: 'Town Lake', detail: 'Lake catch; Fishing level 3+', rainAffinity: true },
    walleye: { name: 'Walleye', category: 'FISHING', location: 'Town River', detail: 'River catch; Fishing level 5+', rainAffinity: true },
    'smallmouth bass': { name: 'Smallmouth Bass', category: 'FISHING', location: 'Town Lake', detail: 'Lake catch; Fishing level 6+', rainAffinity: true },
    herring: { name: 'Herring', category: 'FISHING', location: 'Ocean Pier / Sea', detail: 'Sea catch; Fishing level 7+', rainAffinity: false },
    'bullhead catfish': { name: 'Bullhead Catfish', category: 'FISHING', location: 'River (Night)', detail: 'Night river catch; Fishing level 8+', rainAffinity: true },
    bream: { name: 'Bream', category: 'FISHING', location: 'Ocean Pier / Sea', detail: 'Sea catch; Fishing level 9+', rainAffinity: false },
    flounder: { name: 'Flounder', category: 'FISHING', location: 'Ocean Pier / Sea', detail: 'Sea catch; Fishing level 10+', rainAffinity: false },
    salmon: { name: 'Salmon', category: 'FISHING', location: 'Highland Waterfall / River', detail: 'Rare river catch; Fishing level 20+', rainAffinity: true },
    tuna: { name: 'Tuna', category: 'FISHING', location: 'Open Sea / Boat', detail: 'Deep sea catch; Fishing level 22+', rainAffinity: false },
    amethyst_koi: { name: 'Amethyst Koi', category: 'FISHING', location: 'Mystic Grotto', detail: 'Legendary catch; Amethyst Rod only', rainAffinity: true },

    // Foraging & Woodcutting
    wood: { name: 'Wood', category: 'WOODCUTTING', location: 'Woodlot & Forests', detail: 'Chop trees with Axe; 10 XP/log (3 orders/day)', rainAffinity: false },
    stone: { name: 'Stone', category: 'MINING', location: 'Stonepeak & Mines', detail: 'Break boulders with Pickaxe', rainAffinity: false },
    egg: { name: 'Egg', category: 'FORAGING', location: 'Coop / Chicken', detail: 'Feed chickens with Feed Bin', rainAffinity: false },
    milk: { name: 'Milk', category: 'FORAGING', location: 'Barn / Cow', detail: 'Feed cows with Feed Bin', rainAffinity: false },
    wool: { name: 'Wool', category: 'FORAGING', location: 'Barn / Sheep', detail: 'Feed sheep with Feed Bin', rainAffinity: false },
    mushroom: { name: 'Mushroom', category: 'FORAGING', location: 'Forest Groves', detail: 'Wild forage in forest tiles', rainAffinity: true },
    'silvercap mushroom': { name: 'Silvercap Mushroom', category: 'FORAGING', location: 'Whisperwood Forest', detail: 'Wild forest mushroom', rainAffinity: true },
    chanterelle: { name: 'Chanterelle', category: 'FORAGING', location: 'Whisperwood Forest', detail: 'Wild golden mushroom', rainAffinity: true },
    butterfly: { name: 'Butterfly', category: 'FORAGING', location: 'Meadows & Fields', detail: 'Catch with Bug Net; Foraging 1+', rainAffinity: false },
    'cabbage white': { name: 'Cabbage White', category: 'FORAGING', location: 'Meadows & Lake', detail: 'Catch with Bug Net; Foraging 2+', rainAffinity: false },
    'wood white': { name: 'Wood White', category: 'FORAGING', location: 'Whisperwood Forest', detail: 'Catch with Bug Net; Foraging 3+', rainAffinity: false },
    'red admiral': { name: 'Red Admiral', category: 'FORAGING', location: 'Meadows & Stonepeak', detail: 'Catch with Bug Net; Foraging 5+', rainAffinity: false },
    'monarch butterfly': { name: 'Monarch Butterfly', category: 'FORAGING', location: 'Meadows & Town', detail: 'Catch with Bug Net; Foraging 10+', rainAffinity: false },

    // Crafting (Pell's Workbench, Bram's Smelter, Lapidary Bench, Tilly's Loom)
    'fishing weight': { name: 'Fishing Weight', category: 'CRAFTING', location: "Pell's Workbench", detail: 'Recipe: 10x Stone, 1x Copper Bar', rainAffinity: false },
    plank: { name: 'Plank', category: 'CRAFTING', location: "Pell's Workbench", detail: 'Craft from Wood at Workbench', rainAffinity: false },
    rope: { name: 'Rope', category: 'CRAFTING', location: "Pell's Workbench", detail: 'Craft fiber rope at Workbench', rainAffinity: false },
    cloth: { name: 'Cloth', category: 'CRAFTING', location: "Tilly's Loom", detail: 'Weave wool/fiber at Loom', rainAffinity: false },
    'copper bar': { name: 'Copper Bar', category: 'CRAFTING', location: "Bram's Smelter", detail: 'Smelt: 2x Copper Ore', rainAffinity: false },
    'iron bar': { name: 'Iron Bar', category: 'CRAFTING', location: "Bram's Smelter", detail: 'Smelt: 2x Iron Ore', rainAffinity: false },
    'gold bar': { name: 'Gold Bar', category: 'CRAFTING', location: "Bram's Smelter", detail: 'Smelt: 2x Gold Ore', rainAffinity: false },
    'platinum bar': { name: 'Platinum Bar', category: 'CRAFTING', location: "Bram's Smelter", detail: 'Smelt: 2x Platinum Ore', rainAffinity: false },
    'cut topaz': { name: 'Cut Topaz', category: 'CRAFTING', location: 'Lapidary Bench', detail: 'Cut: 1x Topaz', rainAffinity: false },
    'cut sapphire': { name: 'Cut Sapphire', category: 'CRAFTING', location: 'Lapidary Bench', detail: 'Cut: 1x Sapphire', rainAffinity: false },
    'cut emerald': { name: 'Cut Emerald', category: 'CRAFTING', location: 'Lapidary Bench', detail: 'Cut: 1x Emerald', rainAffinity: false },
    'cut amethyst': { name: 'Cut Amethyst', category: 'CRAFTING', location: 'Lapidary Bench', detail: 'Cut: 1x Amethyst', rainAffinity: false },
    'cut ruby': { name: 'Cut Ruby', category: 'CRAFTING', location: 'Lapidary Bench', detail: 'Cut: 1x Ruby', rainAffinity: false },
    'copper ring': { name: 'Copper Ring', category: 'CRAFTING', location: 'Jeweler Bench', detail: 'Smith copper jewelry', rainAffinity: false },
    'silver ring': { name: 'Silver Ring', category: 'CRAFTING', location: 'Jeweler Bench', detail: 'Smith silver jewelry', rainAffinity: false },
    'gold ring': { name: 'Gold Ring', category: 'CRAFTING', location: 'Jeweler Bench', detail: 'Smith gold jewelry', rainAffinity: false },
    amulet: { name: 'Amulet', category: 'CRAFTING', location: 'Jeweler Bench', detail: 'Craft gem amulet', rainAffinity: false },

    // Cooking
    grilled_fish: { name: 'Grilled Fish', category: 'COOKING', location: 'Campfire / Kitchen', detail: 'Recipe: 1x Any Fish (Stamina +15)', rainAffinity: false },
    fried_egg: { name: 'Fried Egg', category: 'COOKING', location: 'Kitchen Stove', detail: 'Recipe: 1x Egg (Stamina +10)', rainAffinity: false },
    vegetable_soup: { name: 'Vegetable Soup', category: 'COOKING', location: 'Kitchen Pot', detail: 'Recipe: 2x Mixed Veggies', rainAffinity: false }
  };

  function seededPrng(text) {
    let h = 2166136261;
    for (const c of String(text)) {
      h ^= c.charCodeAt(0);
      h = Math.imul(h, 16777619);
    }
    let a = h >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function dayOfUtc(now = Date.now()) {
    return Math.floor(now / 86_400_000);
  }

  function nextOrdersResetMs(now = Date.now()) {
    return (dayOfUtc(now) + 1) * 86_400_000;
  }

  function isOrderDay(now = Date.now()) {
    return new Date(now).getUTCDay() === ORDERS_CONFIG.orderDayWeekdayUtc;
  }

  function getDailyLeaning(day = dayOfUtc()) {
    const r = seededPrng(`${day}|leaning`)();
    return ORDER_SKILLS[Math.floor(r * ORDER_SKILLS.length)];
  }

  function getOrderBoardCapacity(farmingLevel = 1) {
    const lvl = Math.max(1, Math.floor(Number(farmingLevel) || 1));
    return Math.min(ORDERS_CONFIG.moreMost, ORDERS_CONFIG.perDay + Math.floor(lvl / ORDERS_CONFIG.moreEvery));
  }

  function calculateOrderFpPayout(fpEarnedToday = 0, baseFp = DEFAULT_ORDER_FP) {
    const fp = Math.max(0, Number(fpEarnedToday) || 0);
    if (fp <= 5000) return baseFp;
    if (fp <= 10000) return Math.round(baseFp * 0.5);
    return Math.round(baseFp * 0.25);
  }

  function normalizeItemKey(rawKey = '') {
    const clean = String(rawKey).toLowerCase().trim().replace(/[-_]+/g, ' ');
    const aliases = {
      copper: 'copper ore',
      gold: 'gold ore',
      iron: 'iron ore',
      platinum: 'platinum ore',
      rosequartz: 'rose quartz',
      'amethyst koi': 'amethyst_koi'
    };
    return aliases[clean] || clean;
  }

  function normalizeInventory(rawBag) {
    const stock = new Map();
    if (!rawBag) return stock;

    if (Array.isArray(rawBag)) {
      for (const entry of rawBag) {
        if (!entry) continue;
        const rawKey = entry.id || entry.name || (typeof entry === 'string' ? entry : '');
        const key = normalizeItemKey(rawKey);
        if (!key) continue;
        const count = typeof entry.n === 'number' ? entry.n : typeof entry.count === 'number' ? entry.count : 1;
        stock.set(key, (stock.get(key) || 0) + count);
      }
    } else if (typeof rawBag === 'object') {
      for (const [rawKey, countVal] of Object.entries(rawBag)) {
        if (!rawKey) continue;
        const key = normalizeItemKey(rawKey);
        const count = typeof countVal === 'number' ? countVal : typeof countVal?.n === 'number' ? countVal.n : 1;
        stock.set(key, (stock.get(key) || 0) + count);
      }
    }

    return stock;
  }

  function getItemSourceHint(itemId = '') {
    const cleanId = normalizeItemKey(itemId);
    if (ITEM_SOURCE_CATALOG[cleanId]) {
      return { ...ITEM_SOURCE_CATALOG[cleanId] };
    }
    const fallbackName = cleanId
      .split(' ')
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

      const key = normalizeItemKey(order.itemId || '');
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

  function getPlayerOrdersTelemetryContext(play, save) {
    const now = Date.now();
    const levels = save?.levels ?? save?.skills ?? play?.hero?.levels ?? {};
    const rawFarming = levels?.farming?.lvl ?? levels?.farming?.level ?? levels?.farming ?? 1;
    const farmingLevel = Math.max(1, extractNumeric(rawFarming, 1));
    const energyInfo = getEnergyTelemetry();
    const fpEarnedToday = energyInfo.fpEarnedToday;

    const rawGold = save?.gold ?? play?.hero?.gold ?? play?.wallet?.gold ?? null;
    const gold = typeof rawGold === 'number' && Number.isFinite(rawGold) ? rawGold : extractNumeric(rawGold, null);

    const rawAvyn = save?.avyn ?? save?.tokens?.avyn ?? play?.wallet?.avyn ?? play?.hero?.avyn ?? null;
    const avyn = typeof rawAvyn === 'number' && Number.isFinite(rawAvyn) ? rawAvyn : extractNumeric(rawAvyn, null);

    const docId = String(play?.app?.doc?.id || '').toLowerCase();
    const hasOdetteZone = Array.isArray(play?.app?.doc?.zones) && play.app.doc.zones.some((z) => (z?.tags ?? []).includes('npc:odette'));
    const atGeneralStore = docId === 'interior_store' || docId === 'interior_general_store' || (docId.includes('store') && !docId.includes('storehouse')) || hasOdetteZone;

    const favourErrand = save?.favour?.odette ?? save?.favours?.odette ?? null;

    // Flattened chest storage stock (save.inventory.chests: storehouse, cottage chests, etc.)
    const chestStock = {};
    const chests = save?.inventory?.chests ?? save?.chests ?? {};
    if (chests && typeof chests === 'object') {
      for (const slots of Object.values(chests)) {
        if (!Array.isArray(slots)) continue;
        for (const slot of slots) {
          const key = normalizeItemKey(slot?.id ?? slot?.item ?? '');
          if (!key) continue;
          chestStock[key] = (chestStock[key] || 0) + (Math.max(0, Number(slot?.n ?? slot?.count ?? 1)) || 0);
        }
      }
    }

    return {
      now,
      farmingLevel,
      fpEarnedToday,
      gold,
      avyn,
      atGeneralStore,
      favourErrand,
      chestStock
    };
  }

  function parseStoreOrders(rawOrders, rawBag = [], context = {}) {
    let list = [];
    let doneIds = [];
    let day = dayOfUtc(context.now ?? Date.now());
    let madeCount = 0;
    let refreshedCount = 0;

    if (Array.isArray(rawOrders)) {
      list = rawOrders;
      madeCount = list.length;
    } else if (rawOrders && typeof rawOrders === 'object') {
      list = Array.isArray(rawOrders.list) ? rawOrders.list : [];
      doneIds = Array.isArray(rawOrders.done) ? rawOrders.done.map(String) : [];
      if (typeof rawOrders.day === 'number') day = rawOrders.day;
      madeCount = typeof rawOrders.made === 'number' ? rawOrders.made : list.length;
      refreshedCount = typeof rawOrders.refreshed === 'number' ? rawOrders.refreshed : 0;
    }

    const now = context.now ?? Date.now();
    const orderDayActive = isOrderDay(now);
    const dailyLeaning = getDailyLeaning(day);
    const leaningMeta = SKILL_META[dailyLeaning] || SKILL_META.farming;
    const farmingLevel = Math.max(1, Math.floor(Number(context.farmingLevel) || 1));
    const fpEarnedToday = Math.max(0, Number(context.fpEarnedToday) || 0);
    const effectiveFpPerOrder = calculateOrderFpPayout(fpEarnedToday, DEFAULT_ORDER_FP);
    const boardCapacity = getOrderBoardCapacity(farmingLevel);
    const favourErrand = context.favourErrand || null;
    const playerGold = typeof context.gold === 'number' ? context.gold : null;
    const playerAvyn = typeof context.avyn === 'number' ? context.avyn : null;
    const atGeneralStore = Boolean(context.atGeneralStore);

    const woodDeliveredToday = doneIds.filter((id) => /-w\d+$/.test(String(id))).length;
    const woodRemainingToday = Math.max(0, ORDERS_CONFIG.woodPerDay - woodDeliveredToday);

    const refreshesRemaining = Math.max(0, ORDERS_CONFIG.refreshMost - refreshedCount);
    const nextRefreshGoldCost = refreshesRemaining > 0 ? ORDERS_CONFIG.refreshGoldCosts[refreshedCount] : null;
    const nextRefreshAvynCost = refreshesRemaining > 0 ? ORDERS_CONFIG.refreshAvynCosts[refreshedCount] : null;

    const stockMap = normalizeInventory(rawBag);

    const normalizedList = list.map((item, idx) => {
      const id = item?.id ? String(item.id) : `ord_${idx}`;
      const rawItem = item?.item || item?.req || item?.id || '';
      const itemId = normalizeItemKey(typeof rawItem === 'string' ? rawItem : rawItem?.id || '');
      const countRequired = typeof item?.n === 'number' ? item.n : typeof item?.count === 'number' ? item.count : 1;
      const isDone = doneIds.includes(id) || !!item?.done;
      const isWoodOrder = item?.slot === 'woodcutting' || /-w\d+$/.test(id) || itemId === 'wood';
      const rewardGold = typeof item?.reward?.gold === 'number' ? item.reward.gold : typeof item?.gold === 'number' ? item.gold : 50;
      const rewardFp = typeof item?.reward?.fp === 'number' ? item.reward.fp : typeof item?.fp === 'number' ? item.fp : effectiveFpPerOrder;
      const baseXp = typeof item?.xp === 'number' ? item.xp : rewardFp;
      const effectiveXp = orderDayActive ? Math.round(baseXp * ORDERS_CONFIG.orderDayXpMultiplier) : baseXp;
      const skill = isWoodOrder ? 'woodcutting' : (item?.skill || 'farming');
      const skillMeta = SKILL_META[skill] || SKILL_META.farming;
      const isLeaningSkill = skill === dailyLeaning;
      const npc = item?.npc || 'odette';
      const carriedCount = stockMap.get(itemId) || 0;
      const chestCount = Math.max(0, Number(context.chestStock?.[itemId]) || 0);
      const sourceInfo = getItemSourceHint(itemId);

      const favourConflict = Boolean(
        favourErrand &&
        !favourErrand.done &&
        normalizeItemKey(favourErrand.item || '') === itemId
      );
      const favourExtraNeeded = favourConflict ? (Number(favourErrand.n) || 1) : 0;

      return {
        id,
        npc,
        itemId,
        itemName: sourceInfo.name,
        countRequired,
        carriedCount,
        chestCount,
        isDone,
        isWoodOrder,
        rewardGold,
        rewardFp,
        baseXp,
        rewardXp: effectiveXp,
        isDoubleXp: orderDayActive,
        skill,
        skillLabel: skillMeta.label,
        skillIcon: skillMeta.icon,
        isLeaningSkill,
        favourConflict,
        favourExtraNeeded,
        sourceInfo
      };
    });

    const allocations = allocateInventoryToOrders(normalizedList, stockMap);

    let totalOrders = normalizedList.length;
    let readyCount = 0;
    let doneCount = 0;
    let claimableGold = 0;
    let claimableFp = 0;
    let claimableXp = 0;
    let potentialTotalFp = 0;

    const orders = normalizedList.map((order, idx) => {
      const allocatedCount = allocations[idx] || 0;
      const totalNeededWithFavour = order.countRequired + order.favourExtraNeeded;
      const hasEnoughForFavour = !order.favourConflict || order.carriedCount >= totalNeededWithFavour;
      const isReady = !order.isDone && allocatedCount >= order.countRequired && hasEnoughForFavour;

      if (order.isDone) {
        doneCount++;
      } else {
        potentialTotalFp += order.rewardFp;
        if (isReady) {
          readyCount++;
          claimableGold += order.rewardGold;
          claimableFp += order.rewardFp;
          claimableXp += order.rewardXp;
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
        day,
        totalOrders,
        readyCount,
        doneCount,
        pendingCount,
        claimableGold,
        claimableFp,
        claimableXp,
        potentialTotalFp,
        dailyLeaning,
        dailyLeaningLabel: leaningMeta.label,
        dailyLeaningIcon: leaningMeta.icon,
        isOrderDay: orderDayActive,
        xpMultiplier: orderDayActive ? ORDERS_CONFIG.orderDayXpMultiplier : 1,
        farmingLevel,
        boardCapacity,
        madeCount,
        totalCompletedToday: doneIds.length,
        woodDeliveredToday,
        woodRemainingToday,
        woodMaxPerDay: ORDERS_CONFIG.woodPerDay,
        refreshedCount,
        refreshesRemaining,
        refreshMaxPerDay: ORDERS_CONFIG.refreshMost,
        nextRefreshGoldCost,
        nextRefreshAvynCost,
        canRefreshGold: refreshesRemaining > 0 && (playerGold === null || playerGold >= nextRefreshGoldCost),
        canRefreshAvyn: refreshesRemaining > 0 && (playerAvyn === null || playerAvyn >= nextRefreshAvynCost),
        effectiveFpPerOrder,
        atGeneralStore,
        favourErrand: favourErrand && !favourErrand.done ? favourErrand : null,
        resetTimestampMs: nextOrdersResetMs(now)
      }
    };
  }

  let cachedStoreOrders = null;
  let lastStoreOrdersJson = '';

  function syncStoreOrders(force = false) {
    try {
      const play = getPlay();
      if (!play) return;
      let save = resolveGameSave(play);
      let ordersData = save?.orders ?? play.session?.save?.orders ?? play.app?.session?.save?.orders ?? play?.orders ?? play?.storeOrders ?? play?.taskBoard?.orders ?? null;
      const today = dayOfUtc();

      // Auto-query General Store bulletin orders if not yet fetched today or on game day rollover
      const hasOrders = Array.isArray(ordersData) ? ordersData.length > 0 : (Array.isArray(ordersData?.list) && ordersData.list.length > 0);
      if (!ordersData || !hasOrders || (typeof ordersData.day === 'number' && ordersData.day !== today)) {
        if (typeof play.act === 'function') {
          try {
            play.act('orders.look', {});
          } catch (e) {
            console.warn('[bridge] play.act orders.look error:', e);
          }
        } else if (typeof play.session?.act === 'function') {
          try {
            play.session.act('orders.look', {}, typeof play.rulesCtx === 'function' ? play.rulesCtx() : { save, now: Date.now() });
          } catch (e) {
            console.warn('[bridge] play.session.act orders.look error:', e);
          }
        }
        save = resolveGameSave(play);
        ordersData = save?.orders ?? play.session?.save?.orders ?? play.app?.session?.save?.orders ?? play?.orders ?? play?.storeOrders ?? play?.taskBoard?.orders ?? null;
      }

      // Carried inventory spans both quick-access hotbar slots and backpack bag
      const hotbar = play.inv?.hotbar ?? save?.hotbar ?? [];
      const bag = play.inv?.bag ?? save?.bag ?? [];
      const combinedInventory = Array.isArray(hotbar) && Array.isArray(bag)
        ? [...hotbar, ...bag]
        : (Array.isArray(hotbar) ? hotbar : (Array.isArray(bag) ? bag : []));

      const context = getPlayerOrdersTelemetryContext(play, save);
      const currentJson = JSON.stringify({ orders: ordersData, inv: combinedInventory, ctx: context });
      if (force || currentJson !== lastStoreOrdersJson) {
        lastStoreOrdersJson = currentJson;
        cachedStoreOrders = parseStoreOrders(ordersData, combinedInventory, context);
        notifyState('STORE_ORDERS_UPDATED', cachedStoreOrders);
      }
    } catch (err) {
      console.error('[bridge] syncStoreOrders error:', err);
    }
  }

  // Periodic daily task, store orders, energy & location sync check (every 1 second)
  let lastEnergyVal = -1;
  let lastLocationKey = '';
  function syncTick() {
    syncDailyTasks(false);
    syncStoreOrders(false);
    syncBossTimers(false);
    applyGodModeHook();
    applyCombatFreezeHook();
    const e = getEnergy();
    if (e !== lastEnergyVal) {
      lastEnergyVal = e;
      notifyState('ENERGY_UPDATED');
    }
    const loc = getLocationState();
    const locKey = `${loc.mapId}|${loc.isHomeIsland}|${loc.isBloomshire}|${loc.isSailing}|${loc.sailingTarget}`;
    if (locKey !== lastLocationKey) {
      lastLocationKey = locKey;
      notifyState('LOCATION_UPDATED');
    }
  }

  // State dispatch to extension content script
  function notifyState(type, extra = {}) {
    window.dispatchEvent(new CustomEvent('bloomshire:helper_event', {
      detail: {
        type,
        active: helperActive,
        stats: sessionStats,
        safetyReason: safetyPausedReason,
        energy: getEnergy(),
        energyTelemetry: getEnergyTelemetry(),
        location: getLocationState(),
        diagnostics: [...diagnosticBuffer],
        board: cachedDailyBoard,
        bosses: cachedBossTimers,
        godMode: isGodModeEnabled,
        ...extra
      }
    }));
  }

  // Listen for commands from content script
  window.addEventListener('bloomshire:helper_command', async (e) => {
    const data = e.detail;
    if (!data) return;

    if (data.action === 'REVOKE_SESSION') {
      if (data.nonce && data.nonce === bridgeSessionNonce) {
        bridgeSessionActive = false;
        bridgeSessionNonce = null;
        helperActive = false;
        isGodModeEnabled = false;
        if (recastTimer) {
          clearTimeout(recastTimer);
          recastTimer = null;
        }
      }
      return;
    }

    if (!isAuthorizedCommand(data)) {
      // Unauthorized execution attempt dropped silently
      return;
    }

    if (data.action === 'TOGGLE_ACTIVE') {
      helperActive = (typeof data.value === 'boolean') ? data.value : !helperActive;
      fishingEnergyAtStart = helperActive ? getEnergy() : null;
      isCasting = false;
      strikeTriggered = false;
      if (!helperActive && recastTimer) {
        clearTimeout(recastTimer);
        recastTimer = null;
      }
      if (helperActive && !recastTimer) {
        scheduleNextCast();
      }
      notifyState('ACTIVE_TOGGLED');
    } else if (data.action === 'UPDATE_SETTINGS') {
      settings = { ...settings, ...data.settings };
      notifyState('SETTINGS_UPDATED');
    } else if (data.action === 'RESET_STATS') {
      sessionStats = {
        totalCasts: 0,
        successfulCatches: 0,
        doubleCatches: 0,
        energySpent: 0,
        lastCastMs: 0
      };
      diagnosticBuffer.length = 0;
      notifyState('STATS_RESET');
    } else if (data.action === 'GET_DIAGNOSTICS') {
      notifyState('DIAGNOSTICS_RESULT', { diagnostics: [...diagnosticBuffer] });
    } else if (data.action === 'GET_ENERGY_TELEMETRY') {
      notifyState('ENERGY_TELEMETRY_RESULT', { energyTelemetry: getEnergyTelemetry() });
    } else if (data.action === 'GET_LOCATION_STATE') {
      notifyState('LOCATION_UPDATED');
    } else if (data.action === 'SET_SAIL') {
      executeSetSail(data.destination);
    } else if (data.action === 'EXECUTE_RECALL') {
      executeRecall();
    } else if (data.action === 'SET_CHECKPOINT') {
      executeSetCheckpoint();
    } else if (data.action === 'MOVE_TO_CHECKPOINT') {
      executeMoveToCheckpoint();
    } else if (data.action === 'SYNC_CHECKPOINT') {
      if (data.checkpoint && typeof data.checkpoint === 'object') {
        userCheckpoint = { ...data.checkpoint };
      }
    } else if (data.action === 'GET_PLAYER_POSITION') {
      const play = getPlay();
      const x = Math.round(play?.hero?.x ?? (typeof play?.x === 'number' ? play.x : 0));
      const y = Math.round(play?.hero?.y ?? (typeof play?.y === 'number' ? play.y : 0));
      const mapId = String(play?.app?.doc?.id || '').toLowerCase();
      notifyState('PLAYER_POSITION_RESULT', { x, y, mapId });
    } else if (data.action === 'EXECUTE_TOWN_TP') {
      executeTownTeleport(data.townId);
    } else if (data.action === 'SHROOMIES_PICK') {
      sweepShroomies({ radiusTiles: Number(data.radiusTiles) || 6, energyBudget: Number.isFinite(Number(data.energyBudget)) ? Number(data.energyBudget) : 20, globalClaim: data.globalClaim === true, mode: data.mode, targets: data.targets });
    } else if (data.action === 'SHROOMIES_TARGETS') {
      notifyState('SHROOMIES_UPDATED', { targets: shroomiesTargetList(getPlay()) });
    } else if (data.action === 'SHROOMIES_RADAR') {
      const play = getPlay();
      notifyState('SHROOMIES_RADAR_RESULT', { radar: play ? getShroomiesRadar(play, data.targets) : { total: 0, inRangeCount: 0, nearest: [] } });
    } else if (data.action === 'SHROOMIES_TP_SPOT') {
      const play = getPlay();
      if (play && Number.isFinite(Number(data.x)) && Number.isFinite(Number(data.y))) {
        landHeroAt(play, Number(data.x), Number(data.y));
        notifyState('SHROOMIES_RADAR_RESULT', { radar: getShroomiesRadar(play, data.targets) });
      }
    } else if (data.action === 'SHROOMIES_AUTO') {
      if (data.value === false) {
        stopShroomiesAuto('Auto-pick off');
      } else if (data.value === true) {
        startShroomiesAuto(Number(data.radiusTiles) || 6, Number.isFinite(Number(data.energyBudget)) ? Number(data.energyBudget) : 20, data.globalClaim === true, data.mode, data.targets);
      }
    } else if (data.action === 'SHROOMIES_AUTO_MOVE') {
      if (data.value === false) {
        stopShroomiesAutoMove('Auto-move off');
      } else if (data.value === true) {
        shroomiesAutoMoveTargets = Array.isArray(data.targets) ? [...data.targets] : [];
        if (Number.isFinite(Number(data.radiusTiles)) && Number(data.radiusTiles) > 0) shroomiesAutoMoveRadius = Number(data.radiusTiles);
        if (Number.isFinite(Number(data.energyBudget))) shroomiesAutoMoveEnergy = Number(data.energyBudget);
        if (!shroomiesAutoMove) startShroomiesAutoMove();
      }
    } else if (data.action === 'MINE_STATE') {
      const play = getPlay();
      notifyState('MINE_STATE', { state: play ? mineSurvey(play) : null });
    } else if (data.action === 'MINE_PASS') {
      runMinePass({
        targets: Array.isArray(data.targets) ? data.targets : [],
        radiusTiles: Number(data.radiusTiles) || 6,
        energyBudget: Number.isFinite(Number(data.energyBudget)) ? Number(data.energyBudget) : 20,
        globalClaim: data.globalClaim === true
      });
    } else if (data.action === 'MINE_AUTO') {
      if (data.value === false) stopMineAuto('Auto-mine off');
      else if (data.value === true) startMineAuto({ targets: data.targets, radiusTiles: data.radiusTiles, energyBudget: data.energyBudget, globalClaim: data.globalClaim });
    } else if (data.action === 'FARM_STATE') {
      const play = getPlay();
      notifyState('FARM_STATE', { state: play ? farmSurvey(play) : null });
    } else if (data.action === 'FARM_PASS') {
      runFarmPass({
        seedId: data.seedId ?? null,
        mode: data.mode,
        energyBudget: Number.isFinite(Number(data.energyBudget)) ? Number(data.energyBudget) : 20
      });
    } else if (data.action === 'FARM_AUTO') {
      if (data.value === false) stopFarmAuto('Auto-farm off');
      else if (data.value === true) startFarmAuto({ seedId: data.seedId ?? null, mode: data.mode, energyBudget: data.energyBudget });
    } else if (data.action === 'EXECUTE_CUSTOM_TP') {
      executeCustomTeleport(data.x, data.y);
    } else if (data.action === 'SET_CUSTOM_WAYPOINT') {
      executeSetWaypoint(data.x, data.y);
    } else if (data.action === 'CLEAR_CUSTOM_WAYPOINT') {
      executeClearWaypoint();
    } else if (data.action === 'SYNC_GOD_MODE') {
      if (data.config) {
        softGodConfig = sanitizeSoftGodConfig(data.config);
        softGodTriggerHp = rollSoftGodTriggerHp(getPlay()?.health?.max);
        softGodNeedsReroll = false;
      }
      isGodModeEnabled = Boolean(data.enabled);
      applyGodModeHook();
    applyCombatFreezeHook();
    } else if (data.action === 'UPDATE_SOFT_GOD_CONFIG') {
      softGodConfig = sanitizeSoftGodConfig(data.config);
      softGodTriggerHp = rollSoftGodTriggerHp(getPlay()?.health?.max);
      softGodNeedsReroll = false;
      if (isGodModeEnabled) applyGodModeHook();
    } else if (data.action === 'TOGGLE_GOD_MODE') {
      if (data.config) {
        softGodConfig = sanitizeSoftGodConfig(data.config);
      }
      isGodModeEnabled = Boolean(data.enabled);
      softGodTriggerHp = rollSoftGodTriggerHp(getPlay()?.health?.max);
      softGodNeedsReroll = false;
      applyGodModeHook();
    applyCombatFreezeHook();
      silentAlert(isGodModeEnabled ? 'Soft God Mode (Damage-Through): ON' : 'God Mode: OFF');
      notifyState('GOD_MODE_UPDATED', { enabled: isGodModeEnabled });
    } else if (data.action === 'SYNC_COMBAT_FREEZE') {
      if (typeof data.freezeBoss === 'boolean') isFreezeBossEnabled = data.freezeBoss;
      if (typeof data.freezeSummons === 'boolean') isFreezeSummonsEnabled = data.freezeSummons;
      if (typeof data.freezeAll === 'boolean') isFreezeAllEnabled = data.freezeAll;
      applyCombatFreezeHook();
    } else if (data.action === 'SYNC_AUTO_ATTACK_BOSS') {
      isAutoAttackBossEnabled = Boolean(data.enabled);
      syncAutoAttackBossLoop();
    } else if (data.action === 'SYNC_AUTO_SKIP_DIALOGS') {
      isAutoSkipDialogsEnabled = Boolean(data.enabled);
      syncAutoSkipDialogsLoop();
    } else if (data.action === 'SYNC_VACUUM_FALLEN_STARS') {
      isVacuumFallenStarsEnabled = Boolean(data.enabled);
      syncVacuumFallenStarsLoop();
    } else if (data.action === 'REFRESH_DAILY_TASKS') {
      const play = getPlay();
      if (typeof play?.act === 'function') {
        play.act('daily.look', {});
      } else if (typeof play?.session?.act === 'function') {
        play.session.act('daily.look', {});
      }
      setTimeout(() => syncDailyTasks(true), 150);
    } else if (data.action === 'CLAIM_DAILY_BONUS') {
      const play = getPlay();
      const pick = data.pick === 'gold' ? 'gold' : 'seeds';
      if (play?.session?.ask) {
        play.session.ask('daily.bonus', { pick })
          .then((res) => {
            notifyState('DAILY_BONUS_CLAIM_RESULT', { result: res });
            setTimeout(() => syncDailyTasks(true), 250);
          })
          .catch((err) => {
            notifyState('DAILY_BONUS_CLAIM_RESULT', {
              result: { ok: false, reason: err?.message || 'Failed to claim bonus' }
            });
          });
      } else {
        notifyState('DAILY_BONUS_CLAIM_RESULT', {
          result: { ok: false, reason: 'Game session unavailable' }
        });
      }
    } else if (data.action === 'EXECUTE_QUICK_COOK') {
      const play = getPlay();
      if (!play?.act) {
        notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: 'Game client not ready' });
        return;
      }
      const recipe = data.recipe || 'Grilled Fish';
      const portions = Math.max(1, parseInt(data.portions, 10) || 1);

      try {
        const startRes = play.act('cook.start', { recipe, n: portions });
        if (startRes && startRes.ok === false) {
          notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: startRes.reason || 'Could not start cooking' });
          return;
        }

        setTimeout(() => {
          try {
            const takeRes = play.act('cook.take', { place: 'cook' });
            const ok = !takeRes || takeRes.ok !== false;
            notifyState('TASK_ACTION_RESULT', {
              taskId: data.taskId,
              success: ok,
              message: ok ? `Successfully cooked ${portions}x ${recipe}!` : (takeRes.reason || 'Failed to take dish')
            });
            setTimeout(() => syncDailyTasks(true), 200);
          } catch (e) {
            notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: e.message });
          }
        }, 350);
      } catch (err) {
        notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: err.message });
      }
    } else if (data.action === 'EXECUTE_QUICK_ORDER') {
      const play = getPlay();
      if (!play?.act) {
        notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: 'Game client not ready' });
        return;
      }

      try {
        const atStore = await ensurePlayerAtGeneralStore(play);
        if (!atStore) {
          notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: 'Could not reach Odette\'s counter — walk into the General Store and try again' });
          return;
        }
        const save = play.localSave?.();
        const orders = save?.orders?.list || [];
        const hotbar = play.inv?.hotbar ?? save?.hotbar ?? [];
        const bag = play.inv?.bag ?? save?.bag ?? [];
        const carriedItems = [...(Array.isArray(hotbar) ? hotbar : []), ...(Array.isArray(bag) ? bag : [])];

        let deliveredCount = 0;
        let lastErr = null;

        for (const order of orders) {
          if (save?.orders?.done?.includes(order.id)) continue;
          const matchingItem = carriedItems.find((item) => item && (item.id === order.item || item.name === order.item));
          if (matchingItem && (matchingItem.n ?? 1) >= (order.n ?? 1)) {
            const res = play.act('order.deliver', { npc: 'odette', id: order.id });
            if (res && res.ok !== false) {
              deliveredCount++;
            } else {
              lastErr = res?.reason;
            }
          }
        }

        const success = deliveredCount > 0;
        notifyState('TASK_ACTION_RESULT', {
          taskId: data.taskId,
          success,
          message: success ? `Delivered ${deliveredCount} General Store orders!` : (lastErr || 'No matching order items in bag')
        });
        setTimeout(() => {
          syncDailyTasks(true);
          syncStoreOrders(true);
        }, 250);
      } catch (err) {
        notifyState('TASK_ACTION_RESULT', { taskId: data.taskId, success: false, message: err.message });
      }
    } else if (data.action === 'GET_STORE_ORDERS' || data.action === 'REFRESH_STORE_ORDERS') {
      syncStoreOrders(true);
    } else if (data.action === 'REFRESH_ORDERS_BOARD') {
      const play = getPlay();
      const currency = data.currency === 'avyn' ? 'avyn' : 'gold';
      if (!play?.act && !play?.session?.ask) {
        notifyState('ORDERS_REFRESH_RESULT', { success: false, currency, message: 'Game client not ready' });
        return;
      }
      try {
        const payload = { npc: 'odette', currency, pay: currency };
        if (typeof play.session?.ask === 'function') {
          play.session.ask('orders.refresh', payload)
            .then((res) => {
              const ok = res && res.ok !== false;
              notifyState('ORDERS_REFRESH_RESULT', {
                success: ok,
                currency,
                message: ok
                  ? `Refreshed orders board with ${currency === 'avyn' ? '$AVYN' : 'Gold'}!`
                  : (res?.reason || 'Board refresh failed')
              });
              setTimeout(() => syncStoreOrders(true), 250);
            })
            .catch((err) => {
              notifyState('ORDERS_REFRESH_RESULT', {
                success: false,
                currency,
                message: err?.message || 'Board refresh failed'
              });
            });
        } else {
          const res = play.act('orders.refresh', payload);
          const ok = res && res.ok !== false;
          notifyState('ORDERS_REFRESH_RESULT', {
            success: ok,
            currency,
            message: ok
              ? `Refreshed orders board with ${currency === 'avyn' ? '$AVYN' : 'Gold'}!`
              : (res?.reason || 'Board refresh failed')
          });
          setTimeout(() => syncStoreOrders(true), 250);
        }
      } catch (err) {
        notifyState('ORDERS_REFRESH_RESULT', { success: false, currency, message: err?.message || 'Board refresh failed' });
      }
    } else if (data.action === 'DELIVER_STORE_ORDER') {
      const play = getPlay();
      if (!play?.act) {
        notifyState('ORDER_DELIVERY_RESULT', { orderId: data.orderId, success: false, message: 'Game client not ready' });
        return;
      }
      try {
        const atStore = await ensurePlayerAtGeneralStore(play);
        if (!atStore) {
          notifyState('ORDER_DELIVERY_RESULT', { orderId: data.orderId, success: false, message: 'Could not reach Odette\'s counter — walk into the General Store and try again' });
          return;
        }
        const res = play.act('order.deliver', { npc: data.npc || 'odette', id: data.orderId });
        const ok = res && res.ok !== false;
        notifyState('ORDER_DELIVERY_RESULT', {
          orderId: data.orderId,
          success: ok,
          message: ok ? 'Order delivered to Odette!' : (res?.reason || 'Failed to deliver order')
        });
        setTimeout(() => {
          syncStoreOrders(true);
          syncDailyTasks(true);
        }, 200);
      } catch (err) {
        notifyState('ORDER_DELIVERY_RESULT', { orderId: data.orderId, success: false, message: err.message });
      }
    } else if (data.action === 'DELIVER_ALL_READY_ORDERS') {
      const play = getPlay();
      if (!play?.act) {
        notifyState('BATCH_ORDER_DELIVERY_RESULT', { success: false, message: 'Game client not ready', count: 0 });
        return;
      }

      try {
        const save = play.localSave?.();
        const ordersData = save?.orders ?? null;
        const currentHotbar = play.inv?.hotbar ?? save?.hotbar ?? [];
        const currentBag = play.inv?.bag ?? save?.bag ?? [];
        const combined = [...(Array.isArray(currentHotbar) ? currentHotbar : []), ...(Array.isArray(currentBag) ? currentBag : [])];
        const context = getPlayerOrdersTelemetryContext(play, save);
        const parsed = parseStoreOrders(ordersData, combined, context);
        const readyOrders = parsed.orders.filter((o) => o.isReady);

        if (readyOrders.length === 0) {
          notifyState('BATCH_ORDER_DELIVERY_RESULT', { success: false, message: 'No orders ready to deliver', count: 0 });
          return;
        }

        // Ensure player is at Odette's General Store before initiating deliveries
        const atStore = await ensurePlayerAtGeneralStore(play);
        if (!atStore) {
          notifyState('BATCH_ORDER_DELIVERY_RESULT', { success: false, message: 'Could not reach Odette\'s counter — walk into the General Store and try again', count: 0 });
          return;
        }

        let deliveredCount = 0;
        let lastErr = '';
        let idx = 0;

        function processNextOrder() {
          if (idx >= readyOrders.length) {
            notifyState('BATCH_ORDER_DELIVERY_RESULT', {
              success: deliveredCount > 0,
              message: deliveredCount > 0 ? `Delivered ${deliveredCount} orders to Odette!` : (lastErr || 'Failed to deliver orders'),
              count: deliveredCount
            });
            setTimeout(() => {
              syncStoreOrders(true);
              syncDailyTasks(true);
            }, 200);
            return;
          }

          const target = readyOrders[idx++];
          const latestSave = play.localSave?.();
          const latestHotbar = play.inv?.hotbar ?? latestSave?.hotbar ?? [];
          const latestBag = play.inv?.bag ?? latestSave?.bag ?? [];
          const latestCtx = getPlayerOrdersTelemetryContext(play, latestSave);
          const check = parseStoreOrders(latestSave?.orders ?? ordersData, [
            ...(Array.isArray(latestHotbar) ? latestHotbar : []),
            ...(Array.isArray(latestBag) ? latestBag : [])
          ], latestCtx);
          const currentTarget = check.orders.find((o) => o.id === target.id);

          if (currentTarget && currentTarget.isReady) {
            const res = play.act('order.deliver', { npc: target.npc || 'odette', id: target.id });
            if (res && res.ok !== false) {
              deliveredCount++;
            } else {
              lastErr = res?.reason || lastErr;
            }
          } else if (!lastErr) {
            lastErr = 'Order no longer ready — missing items in bag';
          }

          const delay = 150 + Math.floor(Math.random() * 200);
          setTimeout(processNextOrder, delay);
        }

        processNextOrder();
      } catch (err) {
        notifyState('BATCH_ORDER_DELIVERY_RESULT', { success: false, message: err.message, count: 0 });
      }
    } else if (data.action === 'SET_FISHING_QUOTA_SYNC') {
      settings.syncFishingQuota = (typeof data.enabled === 'boolean') ? data.enabled : true;
    } else if (data.action === 'GET_BOSS_TIMERS' || data.action === 'REFRESH_BOSS_TIMERS') {
      syncBossTimers(true);
    } else if (data.action === 'NAVIGATE_TO_BOSS') {
      executeBossNavigation(data.bossKind);
    } else if (data.action === 'NAVIGATE_TO_QUEST') {
      executeQuestNavigation();
    } else if (data.action === 'SET_BOSS_POSITION') {
      const boss = BRIDGE_BOSS_CATALOG.find((b) => b.kind === data.bossKind);
      if (!boss) {
        notifyState('BOSS_POSITION_RESULT', { success: false, message: 'Unknown boss target' });
        return;
      }
      const play = getPlay();
      let targetX = data.coords?.x;
      let targetY = data.coords?.y;

      if (data.captureLive || (targetX === undefined && targetY === undefined)) {
        if (!play) {
          notifyState('BOSS_POSITION_RESULT', { success: false, message: 'Game client not ready' });
          return;
        }
        const currentDoc = play.app?.doc;
        const currentMapId = String(currentDoc?.id || '').toLowerCase();
        if (currentMapId !== boss.map) {
          notifyState('BOSS_POSITION_RESULT', {
            success: false,
            bossKind: boss.kind,
            message: `Must be in ${boss.place} (${boss.map}) to capture spot!`
          });
          silentAlert(`Must be on ${boss.map} to save spot`);
          return;
        }
        const hero = getHero();
        targetX = Math.round(hero?.x ?? play.hero?.x ?? play.x ?? 0);
        targetY = Math.round(hero?.y ?? play.hero?.y ?? play.y ?? 0);
      }

      if (typeof targetX !== 'number' || typeof targetY !== 'number') {
        notifyState('BOSS_POSITION_RESULT', { success: false, message: 'Invalid coordinates' });
        return;
      }

      customBossPositions[boss.kind] = {
        x: targetX,
        y: targetY,
        mapId: boss.map,
        savedAt: Date.now()
      };

      notifyState('BOSS_POSITION_UPDATED', {
        bossKind: boss.kind,
        isCustom: true,
        targetX,
        targetY,
        positions: { ...customBossPositions },
        message: `Saved custom spot for ${boss.name}: (${targetX}, ${targetY})`
      });
      silentAlert(`Spot saved: (${targetX}, ${targetY})`);
    } else if (data.action === 'RESET_BOSS_POSITION') {
      const boss = BRIDGE_BOSS_CATALOG.find((b) => b.kind === data.bossKind);
      if (boss && customBossPositions[boss.kind]) {
        delete customBossPositions[boss.kind];
      }
      notifyState('BOSS_POSITION_UPDATED', {
        bossKind: data.bossKind,
        isCustom: false,
        targetX: boss?.perimeterX,
        targetY: boss?.perimeterY,
        positions: { ...customBossPositions },
        message: `Reset ${boss?.name || data.bossKind} to default spot`
      });
    } else if (data.action === 'SYNC_BOSS_POSITIONS') {
      if (data.positions && typeof data.positions === 'object') {
        customBossPositions = { ...data.positions };
      }
    } else if (data.action === 'GET_BOSS_POSITIONS') {
      notifyState('BOSS_POSITIONS_SYNCED', { positions: { ...customBossPositions } });
    }
  });

  // Track double catches from hero cue/dialog
  const origCue = Audio.prototype.play;
  // Also track say messages
  function bannerTick() {
    const banner = document.querySelector('.play-place');
    if (banner && banner.textContent) {
      const txt = banner.textContent.toLowerCase();
      if (txt.includes('double') || txt.includes('two fish')) {
        sessionStats.doubleCatches++;
        notifyState('DOUBLE_CATCH');
      }
    }
  }

  // Pause on manual movement keys (WASD / Arrows)
  window.addEventListener('keydown', (e) => {
    if (helperActive && ['w', 'a', 's', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      if (recastTimer) {
        clearTimeout(recastTimer);
        recastTimer = null;
      }
    }
  }, true);

  // Start the game loop and periodic syncs only once the main game is fully loaded
  function startBridgeLoops() {
    requestAnimationFrame(mainLoop);
    setInterval(syncTick, 1000);
    setInterval(bannerTick, 500);
  }
  startWhenGameFullyLoaded();
})();