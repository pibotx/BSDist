/**
 * task-core.js -- Daily Task Catalog, Progress Parser & Guidance Engine
 * 
 * Provides mathematical and domain logic for Bloomshire's Daily Task Board (game/taskboard.js).
 * Decoupled from browser and DOM APIs for 100% automated testability.
 */

export const DAILY_REWARDS = {
  fp: {
    easy: 800,
    medium: 1600,
    hard: 2500
  },
  stars: {
    easy: 1,
    medium: 2,
    hard: 3
  },
  bonusSeeds: 10,
  bonusGold: 5000,
  totalPossibleFp: 8100
};

/**
 * Master catalog of all 19 daily tasks from Bloomshire's DAILY_POOL
 */
export const DAILY_TASK_CATALOG = {
  water15: {
    id: 'water15',
    tier: 'easy',
    on: 'water',
    n: 15,
    text: 'Water 15 crops',
    toolNeeded: 'tool:can',
    defaultZoneHint: 'Farm Fields'
  },
  harvest10: {
    id: 'harvest10',
    tier: 'easy',
    on: 'harvest',
    n: 10,
    text: 'Harvest 10 crops',
    defaultZoneHint: 'Farm Fields'
  },
  forage4: {
    id: 'forage4',
    tier: 'easy',
    on: 'forage',
    n: 4,
    text: 'Pick 4 mushrooms in the wild',
    defaultZoneHint: 'Whisperwood & Southvale'
  },
  chop2: {
    id: 'chop2',
    tier: 'easy',
    on: 'chop',
    n: 2,
    text: 'Fell 2 trees in the Woodlot',
    toolNeeded: 'tool:axe',
    defaultZoneHint: 'Woodlot & Forests'
  },
  fish5: {
    id: 'fish5',
    tier: 'easy',
    on: 'fish',
    n: 5,
    text: 'Catch 5 fish',
    toolNeeded: 'tool:rod',
    defaultZoneHint: 'Rivers, Lakes & Sea'
  },
  kill5: {
    id: 'kill5',
    tier: 'easy',
    on: 'kill',
    n: 5,
    text: 'Defeat 5 creatures',
    defaultZoneHint: 'The Wilds & Dungeons'
  },
  cook5: {
    id: 'cook5',
    tier: 'medium',
    on: 'cook',
    n: 5,
    text: 'Cook 5 dishes',
    defaultZoneHint: 'Farmhouse Kitchen Stove'
  },
  mine15: {
    id: 'mine15',
    tier: 'medium',
    on: 'mine',
    n: 15,
    text: 'Break 15 rocks',
    toolNeeded: 'tool:pickaxe',
    defaultZoneHint: 'Mines & Stonepeak'
  },
  net3: {
    id: 'net3',
    tier: 'medium',
    on: 'net',
    n: 3,
    text: 'Net 3 butterflies',
    toolNeeded: 'tool:bugnet',
    defaultZoneHint: 'Meadows & Whisperwood'
  },
  order2: {
    id: 'order2',
    tier: 'medium',
    on: 'order',
    n: 2,
    text: 'Fill 2 orders at the General Store',
    defaultZoneHint: 'Town Square Store'
  },
  kill20: {
    id: 'kill20',
    tier: 'medium',
    on: 'kill',
    n: 20,
    text: 'Defeat 20 creatures',
    defaultZoneHint: 'The Wilds & Dungeons'
  },
  fish12: {
    id: 'fish12',
    tier: 'medium',
    on: 'fish',
    n: 12,
    text: 'Catch 12 fish',
    toolNeeded: 'tool:rod',
    defaultZoneHint: 'Rivers, Lakes & Sea'
  },
  harvest30: {
    id: 'harvest30',
    tier: 'medium',
    on: 'harvest',
    n: 30,
    text: 'Harvest 30 crops',
    defaultZoneHint: 'Farm Fields'
  },
  boss1: {
    id: 'boss1',
    tier: 'hard',
    on: 'kill',
    n: 1,
    boss: true,
    text: 'Defeat a boss',
    defaultZoneHint: 'World Bosses & Dungeons'
  },
  kill50: {
    id: 'kill50',
    tier: 'hard',
    on: 'kill',
    n: 50,
    text: 'Defeat 50 creatures',
    defaultZoneHint: 'Dungeons & Arena'
  },
  fish25: {
    id: 'fish25',
    tier: 'hard',
    on: 'fish',
    n: 25,
    text: 'Catch 25 fish',
    toolNeeded: 'tool:rod',
    defaultZoneHint: 'Rivers, Lakes & Sea'
  },
  cook15: {
    id: 'cook15',
    tier: 'hard',
    on: 'cook',
    n: 15,
    text: 'Cook 15 dishes',
    defaultZoneHint: 'Farmhouse Kitchen Stove'
  },
  mine40: {
    id: 'mine40',
    tier: 'hard',
    on: 'mine',
    n: 40,
    text: 'Break 40 rocks',
    toolNeeded: 'tool:pickaxe',
    defaultZoneHint: 'Mines & Stonepeak'
  },
  order5: {
    id: 'order5',
    tier: 'hard',
    on: 'order',
    n: 5,
    text: 'Fill 5 orders at the General Store',
    defaultZoneHint: 'Town Square Store'
  }
};

/**
 * Calculates milliseconds remaining until 00:00 UTC daily reset.
 */
export function getTimeUntilUtcReset(now = Date.now()) {
  const nextMidnight = Math.ceil(now / 86400000) * 86400000;
  return Math.max(0, nextMidnight - now);
}

/**
 * Formats milliseconds into human-readable countdown: e.g. "06h 42m".
 */
export function formatUtcCountdown(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * Returns location and tool hints for a given task ID.
 */
export function getTaskLocationAndTool(taskId) {
  const def = DAILY_TASK_CATALOG[taskId];
  if (!def) {
    return { toolNeeded: null, zoneHint: 'Valley' };
  }
  return {
    toolNeeded: def.toolNeeded ?? null,
    zoneHint: def.defaultZoneHint
  };
}

/**
 * Inspects carried items in player inventory to determine whether a required tool is present.
 */
export function hasRequiredTool(toolTag, carriedItems = []) {
  if (!toolTag) return true;
  if (!Array.isArray(carriedItems)) return false;

  const targetUse = toolTag.replace('tool:', '').toLowerCase();
  return carriedItems.some((item) => {
    if (!item) return false;
    const itemUse = (item.use || '').toLowerCase();
    const itemId = (item.id || '').toLowerCase();

    // Direct match against tool tag or item use property
    if (itemId === toolTag.toLowerCase() || itemUse === targetUse) return true;

    // Distinguish between 'axe' and 'pickaxe'
    if (targetUse === 'axe' && (itemUse === 'pickaxe' || itemId.includes('pickaxe'))) {
      return false;
    }

    // Match word or token boundaries in item id (e.g., 'copper_rod' -> 'rod', 'iron_pickaxe' -> 'pickaxe')
    const tokens = itemId.split(/[:_\s-]+/);
    if (tokens.includes(targetUse)) return true;

    return false;
  });
}

/**
 * Analyzes player inventory to suggest the easiest zero-cost recipe for cook tasks.
 */
export function suggestOptimalRecipe(carriedItems = []) {
  let normalizedItems = [];
  if (Array.isArray(carriedItems)) {
    normalizedItems = carriedItems;
  } else if (carriedItems && typeof carriedItems === 'object') {
    normalizedItems = Object.entries(carriedItems).map(([id, val]) => {
      if (typeof val === 'number') return { id, n: val };
      if (val && typeof val === 'object') return { id, ...val };
      return { id, n: 1 };
    });
  }

  if (normalizedItems.length === 0) {
    return {
      recipeName: 'Grilled Fish',
      portionsPossible: 0,
      ingredientsSummary: 'Catch fish via Auto-Fish helper'
    };
  }

  // Count available fish
  let fishCount = 0;
  let eggCount = 0;
  const fishKeywords = ['fish', 'salmon', 'trout', 'bass', 'chub', 'carp', 'eel', 'bream', 'tilapia', 'perch', 'catfish', 'tuna', 'cod', 'pike', 'sunfish'];

  for (const item of normalizedItems) {
    if (!item) continue;
    const count = item.n ?? 1;
    const name = (item.name || item.id || '').toLowerCase();

    if (fishKeywords.some((kw) => name.includes(kw))) {
      fishCount += count;
    } else if (name.includes('egg')) {
      eggCount += count;
    }
  }

  if (fishCount > 0) {
    return {
      recipeName: 'Grilled Fish',
      portionsPossible: fishCount,
      ingredientsSummary: `${fishCount}x raw fish available (1 fish per dish)`
    };
  }

  if (eggCount > 0) {
    return {
      recipeName: 'Fried Egg',
      portionsPossible: eggCount,
      ingredientsSummary: `${eggCount}x eggs available (1 egg per dish)`
    };
  }

  return {
    recipeName: 'Grilled Fish',
    portionsPossible: 0,
    ingredientsSummary: '0 ingredients ready (Catch fish with Auto-Fish to cook)'
  };
}

/**
 * Parses raw game save data into a typed, structured DailyBoardState.
 */
export function parseDailyTasks(dailySave, now = Date.now(), carriedItems = []) {
  const currentUtcDay = Math.floor(now / 86400000);
  const msUntilReset = getTimeUntilUtcReset(now);
  const resetCountdownFormatted = formatUtcCountdown(msUntilReset);

  if (!dailySave || typeof dailySave !== 'object' || !Array.isArray(dailySave.list)) {
    return {
      day: currentUtcDay,
      tasks: [],
      completedCount: 0,
      totalFpEarned: 0,
      totalFpPossible: DAILY_REWARDS.totalPossibleFp,
      allCompleted: false,
      bonusClaimed: false,
      bonusClaimable: false,
      msUntilReset,
      resetCountdownFormatted
    };
  }

  let completedCount = 0;
  let totalFpEarned = 0;

  const tasks = dailySave.list.map((taskRaw) => {
    const id = taskRaw?.id ?? 'unknown';
    const def = DAILY_TASK_CATALOG[id] ?? {
      id,
      tier: 'easy',
      n: taskRaw.n ?? 1,
      text: id,
      defaultZoneHint: 'Valley'
    };

    const tier = def.tier;
    const stars = DAILY_REWARDS.stars[tier] ?? 1;
    const fpReward = DAILY_REWARDS.fp[tier] ?? 800;
    const goal = def.n ?? 1;
    const current = Math.min(goal, Math.max(0, taskRaw.n ?? (taskRaw.done ? goal : 0)));
    const done = !!taskRaw.done || current >= goal;
    const progressRatio = goal > 0 ? Math.min(1, current / goal) : 1;

    if (done) {
      completedCount++;
      totalFpEarned += fpReward;
    }

    const toolNeeded = def.toolNeeded ?? null;
    const hasTool = hasRequiredTool(toolNeeded, carriedItems);

    return {
      id,
      tier,
      stars,
      fpReward,
      text: def.text,
      goal,
      current,
      done,
      progressRatio,
      toolNeeded,
      zoneHint: def.defaultZoneHint,
      hasTool
    };
  });

  const allCompleted = tasks.length > 0 && completedCount === tasks.length;
  const bonusClaimed = !!dailySave.bonus;
  const bonusClaimable = allCompleted && !bonusClaimed;

  return {
    day: dailySave.day ?? currentUtcDay,
    tasks,
    completedCount,
    totalFpEarned,
    totalFpPossible: DAILY_REWARDS.totalPossibleFp,
    allCompleted,
    bonusClaimed,
    bonusClaimable,
    msUntilReset,
    resetCountdownFormatted
  };
}
