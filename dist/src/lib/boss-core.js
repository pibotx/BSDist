/**
 * boss-core.js
 * Pure data structures and calculations for Bloomshire World Bosses:
 * catalog, live countdowns, readiness math, combat advisories, and navigation route planning.
 */

export const DEFAULT_RESPAWN_MINUTES = 120;
export const CHESTS_MAX_PER_DAY = 2;
export const FP_DROP_RANGE = [1100, 1300];

export const BOSS_CATALOG = [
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
    icon: '⚡',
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
    icon: '👺',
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
    icon: '👹',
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
    icon: '💎',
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
    icon: '🕷️',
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
    icon: '🦂',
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
    icon: '❄️',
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
    icon: '💀',
    fpDropRange: [1100, 1300],
    guaranteedSeeds: 3,
    goldRange: [2400, 3100]
  }
];

export function getBossCatalog() {
  return [...BOSS_CATALOG];
}

export function formatBossCountdown(ms) {
  if (ms <= 0) return 'READY';
  const totalSec = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(sec)}`;
  }
  return `${minutes}:${pad(sec)}`;
}

export function parseBossTimers(saveDoc = {}, now = Date.now()) {
  const bossDown = saveDoc?.bossDown || {};
  const bossesHistory = saveDoc?.bosses || {};
  const respawnMs = (saveDoc?.respawnMin || DEFAULT_RESPAWN_MINUTES) * 60_000;
  const day = Math.floor(now / 86_400_000);

  return BOSS_CATALOG.map((b) => {
    // Check when slain: matches `${map}:${kind}` (official format), `${map}/${kind}`, exact `kind`, or ending with `kind`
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

    // Daily chest checks (up to CHESTS_MAX_PER_DAY = 2)
    const rec = bossesHistory[b.kind] || null;
    const today = rec?.day === day ? (Number(rec.today) || 0) : (rec?.paid && Math.floor(rec.paid / 86_400_000) === day ? 1 : 0);
    const chestsClaimedToday = Math.min(CHESTS_MAX_PER_DAY, today);
    const canClaimChest = chestsClaimedToday < CHESTS_MAX_PER_DAY;

    // Quest lock check
    const isUnlocked = !b.opens.length || Boolean(saveDoc?.bosses?.[b.kind]);

    return {
      ...b,
      isReady,
      cooldownRemainingMs,
      cooldownFormatted: formatBossCountdown(cooldownRemainingMs),
      shareReady,
      chestsClaimedToday,
      chestsMaxPerDay: CHESTS_MAX_PER_DAY,
      canClaimChest,
      isUnlocked,
      unlockRequirement: isUnlocked ? null : (b.unlockQuest || 'Quest locked'),
      lootPreview: {
        fpDropRange: b.fpDropRange || [1100, 1300],
        guaranteedSeeds: b.guaranteedSeeds || 3,
        goldRange: b.goldRange || [1200, 2000]
      }
    };
  });
}

export function validateArenaPosition(coords, bounds = { minX: 16, minY: 16, maxX: 4000, maxY: 6000 }) {
  if (!coords || typeof coords !== 'object') return false;
  const { x, y } = coords;
  if (typeof x !== 'number' || typeof y !== 'number') return false;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const minX = bounds.minX ?? 16;
  const minY = bounds.minY ?? 16;
  const maxX = bounds.maxX ?? 4000;
  const maxY = bounds.maxY ?? 4000;
  return x >= minX && x <= maxX && y >= minY && y <= maxY;
}

export function resolveBossArenaPosition(boss = {}, customPositions = {}) {
  const bossKind = boss.kind || '';
  const custom = customPositions[bossKind] || null;
  const defaultX = typeof boss.perimeterX === 'number' ? boss.perimeterX : (boss.x ?? 0);
  const defaultY = typeof boss.perimeterY === 'number' ? boss.perimeterY : (boss.y ?? 0);

  if (custom && validateArenaPosition(custom)) {
    return {
      targetX: Math.round(custom.x),
      targetY: Math.round(custom.y),
      isCustom: true,
      defaultX,
      defaultY,
      mapId: custom.mapId || boss.map || ''
    };
  }

  return {
    targetX: defaultX,
    targetY: defaultY,
    isCustom: false,
    defaultX,
    defaultY,
    mapId: boss.map || ''
  };
}

export function planBossRoute(locationState = {}, bossKind = '', currentDoc = {}, customPositions = {}) {
  const boss = BOSS_CATALOG.find((b) => b.kind === bossKind) || BOSS_CATALOG[0];
  const currentMapId = String(locationState.mapId || currentDoc?.id || '').toLowerCase();
  const isInterior = Boolean(
    locationState.isInterior ||
    currentMapId.startsWith('interior_') ||
    currentMapId.startsWith('cave_') ||
    currentDoc?.region === 'interiors'
  );

  // Target island for sea crossing
  let targetIsland = 'bloomshire';
  if (boss.region === 'Stonepeak' || boss.map === 'stonepeak' || boss.caveEntranceMap === 'stonepeak') {
    targetIsland = 'stonepeak';
  } else if (boss.region === 'Whisperwood' || boss.map === 'whisperwood') {
    targetIsland = 'bloomshire';
  } else if (boss.region === 'Frosthaven') {
    targetIsland = 'frosthaven';
  }

  const isAlreadyOnIsland =
    (targetIsland === 'bloomshire' && (locationState.isBloomshire || currentMapId === 'whisperwood' || currentMapId === 'bloomshire')) ||
    (targetIsland === 'stonepeak' && (currentMapId === 'stonepeak' || currentMapId.startsWith('cave_')));

  const requiresSailing = !locationState.isHomeIsland ? !isAlreadyOnIsland : true;
  const isDirectlyOnBossMap = currentMapId === boss.map;

  const resolvedPos = resolveBossArenaPosition(boss, customPositions);

  return {
    boss,
    currentMapId,
    targetMapId: boss.map,
    requiresExitInterior: isInterior && !isDirectlyOnBossMap,
    requiresSailing: !isDirectlyOnBossMap && requiresSailing,
    targetIsland,
    destinationCoords: {
      x: resolvedPos.targetX,
      y: resolvedPos.targetY
    },
    bossCoords: {
      x: boss.x,
      y: boss.y
    },
    isDirectlyOnBossMap,
    isCaveBoss: Boolean(boss.caveEntranceMap),
    isCustomPosition: resolvedPos.isCustom
  };
}

export const BANK_RECALL_COORDS = {
  map: 'bloomshire',
  x: 3498,
  y: 2420,
  place: 'The Bank, Bloomshire'
};

/**
 * Pure evaluation helper for God Mode invulnerability protection.
 *
 * @param {boolean} isGodModeActive Whether god mode is toggled on
 * @returns {boolean} True if player should be invulnerable to damage
 */
export function evaluateGodModeProtection(isGodModeActive) {
  return Boolean(isGodModeActive);
}

/**
 * Checks whether an incoming client-to-server action should be suppressed under God Mode.
 *
 * @param {boolean} isGodModeActive Whether god mode is toggled on
 * @param {string} actionName Name of the action (e.g. 'hurt', 'faint')
 * @returns {boolean} True if the action must be prevented from reaching the server
 */
export function shouldSuppressHurtRpc(isGodModeActive, actionName) {
  if (!isGodModeActive) return false;
  return actionName === 'hurt' || actionName === 'faint';
}

/**
 * Resolves floating pill God Mode button attributes and labels.
 *
 * @param {boolean} isGodModeActive Whether god mode is toggled on
 * @returns {{ isActive: boolean, className: string, label: string, title: string }}
 */
export function getPillGodModeAttributes(isGodModeActive) {
  const active = Boolean(isGodModeActive);
  return {
    isActive: active,
    className: active ? 'bs-pill-godmode-btn is-active' : 'bs-pill-godmode-btn',
    label: active ? '🛡️ God: ON' : '🛡️ God',
    title: active
      ? 'God Mode Active (Zero damage from monsters) - Click to Deactivate'
      : 'Toggle God Mode (Zero damage from monsters)'
  };
}


