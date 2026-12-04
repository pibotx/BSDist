/**
 * mine-core.js
 * Pure helpers for the Mining helper: pickaxe tiers and slots, blows and energy
 * per rock, what a pickaxe can break, and nearest-first ordering.
 *
 * The game's own rules are copied here so the HUD and the bridge agree with them:
 * TOOL_TIERS, pickHits, pickEnergy, ROCK_HITS, COST.pickaxe and COST.heavyOre
 * (game/rules.js).
 */

export const PICKAXE_ID = 'tool:pickaxe';
export const PICK_TIER_NAMES = [null, 'Iron', 'Bronze', 'Gold', 'Amethyst'];
export const PICK_COST = 1;
export const HEAVY_COST = 2;
export const ROCK_HITS = 3;
export const TILE_PX = 32;

/** A tier the game knows: 1..4, whole numbers only (rules.js TOOL_TIERS). */
export function clampTier(tier) {
  const n = Math.floor(Number(tier) || 1);
  return Math.max(1, Math.min(PICK_TIER_NAMES.length - 1, n));
}

/** The tier a tool slot carries; 0 when the slot holds something else. */
export function pickaxeTier(slot) {
  if (!slot || slot.id !== PICKAXE_ID) return 0;
  return clampTier(slot.tier);
}

/** The best pickaxe in a hotbar: { index, tier } or null when none is there. */
export function findPickaxeSlot(hotbar) {
  if (!Array.isArray(hotbar)) return null;
  let best = null;
  for (let i = 0; i < hotbar.length; i++) {
    const tier = pickaxeTier(hotbar[i]);
    if (!tier) continue;
    if (!best || tier > best.tier) best = { index: i, tier };
  }
  return best;
}

/** rules.js pickHits: one blow fewer per tier above what the rock asks, never under one. */
export function blowsFor(tier, need) {
  const t = clampTier(tier);
  const hits = Number(need?.hits) > 0 ? Number(need.hits) : ROCK_HITS;
  const asks = Number(need?.tier) > 0 ? Number(need.tier) : 1;
  return Math.max(1, hits - Math.max(0, t - asks));
}

/** rules.js pickEnergy: a seam of exactly your tier is heavy work; a better pickaxe is not. */
export function energyPerBlow(tier, need) {
  const t = clampTier(tier);
  const asks = Number(need?.tier) > 0 ? Number(need.tier) : 1;
  return need?.ore && t <= asks ? HEAVY_COST : PICK_COST;
}

/** A rock a pickaxe of this tier may break at all (rules.js work: tooSoft). */
export function canBreak(tier, need) {
  const t = clampTier(tier);
  const asks = Number(need?.tier) > 0 ? Number(need.tier) : 1;
  return t >= asks;
}

/** Blows, energy and the go-ahead for one rock, in one shape for the HUD and the pass. */
export function breakdown(tier, need) {
  const t = clampTier(tier);
  const blows = blowsFor(t, need);
  const each = energyPerBlow(t, need);
  return { tier: t, blows, energyEach: each, energy: blows * each, can: canBreak(t, need), item: need?.item ?? 'Stone' };
}

/** `rock:stone` for plain rock, `ore:Copper Ore` for a seam: the picker's tick ids. */
export function targetIdOf(need) {
  return need?.ore ? `ore:${need.item ?? need.ore}` : 'rock:stone';
}

/** What a target id means to a player: the item's name, never the seam's key. */
export function targetLabelOf(need) {
  return need?.item ?? (need?.ore ? String(need.ore) : 'Stone');
}

/** Which group the picker files a rock under. */
export function targetGroupOf(need) {
  return need?.ore ? 'Ore' : 'Stone';
}

/** Every distinct thing rocks here yield, in tier order. */
export function targetList(needs, tier) {
  const out = [], seen = new Set();
  for (const need of Array.isArray(needs) ? needs : []) {
    if (!need) continue;
    const id = targetIdOf(need);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: targetLabelOf(need),
      group: targetGroupOf(need),
      tier: Math.max(1, Number(need.tier) || 1),
      breakable: canBreak(tier, need)
    });
  }
  return out.sort((a, b) => (a.group === b.group ? 0 : a.group === 'Stone' ? -1 : 1) || a.tier - b.tier || a.label.localeCompare(b.label));
}

/** The picker's chosen ids, or null when nothing was ticked (everything). */
export function wantedOf(targets) {
  if (!Array.isArray(targets) || !targets.length) return null;
  const set = new Set(targets.map(String).filter(Boolean));
  return set.size ? set : null;
}

/** Rocks nearest to the hero first, each with its distance in tiles. */
export function orderRocks(rocks, hero, tilePx = TILE_PX) {
  const px = Number(tilePx) > 0 ? Number(tilePx) : TILE_PX;
  const hx = Number(hero?.x) || 0;
  const hy = Number(hero?.y) || 0;
  return (Array.isArray(rocks) ? rocks : [])
    .map((r) => ({ ...r, dist: Math.round((Math.hypot((Number(r.x) || 0) - hx, (Number(r.y) || 0) - hy) / px) * 10) / 10 }))
    .sort((a, b) => a.dist - b.dist);
}

/** What a pass will take, before spending anything: rocks, blows and energy. */
export function passSummary(rocks, tier, needsById) {
  let blows = 0, energy = 0, count = 0;
  for (const r of Array.isArray(rocks) ? rocks : []) {
    const need = needsById instanceof Map ? needsById.get(r.id) : needsById?.[r.id];
    if (!need || !canBreak(tier, need)) continue;
    const b = breakdown(tier, need);
    blows += b.blows;
    energy += b.energy;
    count++;
  }
  return { rocks: count, blows, energy };
}
