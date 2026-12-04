/**
 * quest-core.js -- Pure helpers for Move to Quest (the tracked main-quest step).
 *
 * The game's own quests.js goalOf() yields where a step happens:
 *   { map, r: [x, y, w, h] | null, exact, npc?, label?, spot? }
 * World pixels. r null: somewhere on that map (a visit, a hidden clue).
 * spot: the thing itself inside a named area to search.
 */

/** Middle of a zone rect [x, y, w, h], or null. */
export function rectMid(r) {
  if (!Array.isArray(r) || r.length < 4 || r.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
  return { x: Math.round(r[0] + r[2] / 2), y: Math.round(r[1] + r[3] / 2) };
}

/**
 * Where to stand for a goal: the spot itself once inside its area, else the
 * area/zone middle; null when the map is all the target there is.
 */
export function goalPoint(goal) {
  if (!goal || typeof goal !== 'object') return null;
  const spot = goal.spot ? rectMid(goal.spot) : null;
  if (spot) return spot;
  return rectMid(goal.r);
}

/** Short human line for toasts: 'Marlow · Whisperwood' or 'Whisperwood'. */
export function goalLabel(goal, mapNames = {}) {
  if (!goal || typeof goal !== 'object') return 'No destination for this step';
  const name = mapNames[goal.map] || goal.map || 'unknown map';
  return goal.label ? `${goal.label} · ${name}` : name;
}

/**
 * Can this step be walked to at all? talk/meet/deliver/clue/visit/puzzle and a
 * `do` with `at` have a place; a bare `do`/`have`/`all` part does not.
 */
export function stepHasPlace(step) {
  if (!step || typeof step !== 'object') return false;
  return ['talk', 'meet', 'deliver', 'clue', 'visit', 'puzzle'].includes(step.kind)
    || (step.kind === 'do' && Boolean(step.at));
}
