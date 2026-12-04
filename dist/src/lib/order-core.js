/**
 * order-core.js -- Pure Business Logic for General Store Orders
 * 
 * Aligned with Bloomshire v/6a23691782d2 reverse-engineered orders.js & commands.js:
 * - Daily Leaning (seeded(`${day}|leaning`))
 * - Saturday UTC 2x XP Multiplier (`orderDay`)
 * - Board Slot Capacity (`orderSlots(farmingLevel)`: 6..16 + dedicated Woodcutting slot)
 * - Endless Refill tracking (`made`, `refreshed`, `done`)
 * - Daily Refresh limits & costs (`ORDERS.refresh`: max 2/day, 3000/6000g or 10/20 $AVYN)
 * - Labor-tier adjusted FP payout (+40 base FP scaled by daily FP tier)
 * - Progressive inventory allocation across hotbar + bag with item key normalization
 * - Complete Bloomshire catalog sourcing metadata & trade skill badges
 */

export const DEFAULT_ORDER_FP = 40;

export const ORDER_SKILLS = ['farming', 'fishing', 'mining', 'foraging', 'crafting'];

export const SKILL_META = {
  farming: { label: 'Farming', icon: '🌾', color: '#81c784' },
  fishing: { label: 'Fishing', icon: '🎣', color: '#64b5f6' },
  mining: { label: 'Mining', icon: '⛏️', color: '#ffb74d' },
  foraging: { label: 'Foraging', icon: '🦋', color: '#ce93d8' },
  crafting: { label: 'Crafting', icon: '⚒️', color: '#90caf9' },
  woodcutting: { label: 'Woodcutting', icon: '🪓', color: '#a1887f' }
};

export const ORDERS_CONFIG = {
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

export const ITEM_SOURCE_CATALOG = {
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

/**
 * Mulberry32 PRNG seeded with FNV-1a 32-bit hash (matches Bloomshire orders.js:111).
 */
export function seededPrng(text) {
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

/**
 * Whole UTC days since Unix epoch (matches Bloomshire orders.js:106).
 */
export function dayOfUtc(now = Date.now()) {
  return Math.floor(now / 86_400_000);
}

/**
 * Next UTC midnight reset timestamp in ms (matches Bloomshire orders.js:108).
 */
export function nextOrdersResetMs(now = Date.now()) {
  return (dayOfUtc(now) + 1) * 86_400_000;
}

/**
 * Checks whether `now` is Saturday UTC (Weekly Order Day: 2x skill XP).
 */
export function isOrderDay(now = Date.now()) {
  return new Date(now).getUTCDay() === ORDERS_CONFIG.orderDayWeekdayUtc;
}

/**
 * Computes the global Daily Leaning profession for a UTC day (`seeded(`${day}|leaning`)`).
 */
export function getDailyLeaning(day = dayOfUtc()) {
  const r = seededPrng(`${day}|leaning`)();
  return ORDER_SKILLS[Math.floor(r * ORDER_SKILLS.length)];
}

/**
 * Computes active board capacity (excluding Woodcutting slot) for a player's Farming level.
 * Formula: min(16, 6 + floor(max(1, farmingLevel) / 3))
 */
export function getOrderBoardCapacity(farmingLevel = 1) {
  const lvl = Math.max(1, Math.floor(Number(farmingLevel) || 1));
  return Math.min(ORDERS_CONFIG.moreMost, ORDERS_CONFIG.perDay + Math.floor(lvl / ORDERS_CONFIG.moreEvery));
}

/**
 * Computes effective FP per order based on daily FP labor tier.
 * Tier 1 (<=5,000 FP): 40 FP (100%)
 * Tier 2 (<=10,000 FP): 20 FP (50%)
 * Tier 3 (>10,000 FP): 10 FP (25%)
 */
export function calculateOrderFpPayout(fpEarnedToday = 0, baseFp = DEFAULT_ORDER_FP) {
  const fp = Math.max(0, Number(fpEarnedToday) || 0);
  if (fp <= 5000) return baseFp;
  if (fp <= 10000) return Math.round(baseFp * 0.5);
  return Math.round(baseFp * 0.25);
}

/**
 * Normalizes an item identifier to support spaces, underscores, and common aliases (e.g. 'copper' -> 'copper ore').
 */
export function normalizeItemKey(rawKey = '') {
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

/**
 * Normalizes carried inventory into a Map<string, number> representing item counts.
 * Handles Array of { id, name, n } objects or plain dictionary { [key]: count }.
 */
export function normalizeInventory(rawBag) {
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

/**
 * Retrieves item sourcing hint and readable metadata.
 */
export function getItemSourceHint(itemId = '') {
  const cleanId = normalizeItemKey(itemId);
  if (ITEM_SOURCE_CATALOG[cleanId]) {
    return { ...ITEM_SOURCE_CATALOG[cleanId] };
  }

  // Capitalize formatted name fallback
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

/**
 * Progressively allocates available inventory across a sequence of orders.
 * Prevents multiple orders claiming the same limited inventory stock.
 * Returns an array of allocated numbers matching each order index.
 */
export function allocateInventoryToOrders(orderEntries = [], stockMap = new Map()) {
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

/**
 * Parses raw orders from game state and compiles complete readiness telemetry,
 * including Bloomshire REA board dynamics (leaning, Saturday 2x XP, wood quota, refresh costs, FP tier).
 */
export function parseStoreOrders(rawOrders, rawBag = [], context = {}) {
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

  // Pre-normalize order objects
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
    const sourceInfo = getItemSourceHint(itemId);

    // Check if Odette's daily favour errand conflicts with this order item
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

  // Calculate progressive allocations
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
      // Bloomshire REA Board Telemetry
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

/**
 * Filters orders by completion/readiness status or trade skill.
 */
export function filterOrders(orders = [], filter = 'all') {
  if (!Array.isArray(orders)) return [];
  switch (filter) {
    case 'ready':
      return orders.filter((o) => o.isReady);
    case 'missing':
      return orders.filter((o) => !o.isDone && !o.isReady);
    case 'done':
      return orders.filter((o) => o.isDone);
    case 'leaning':
      return orders.filter((o) => o.isLeaningSkill);
    case 'all':
    default:
      return orders;
  }
}
