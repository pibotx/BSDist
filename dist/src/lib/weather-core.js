// weather-core.js -- THE PURE DETERMINISTIC WEATHER & CALENDAR ENGINE FOR BLOOMSHIRE
//
// Accurately replicates the game's deterministic weather algorithms (game/weather.js & rules.js)
// with zero external dependencies. Can run in Node.js, Service Workers, Popups, and Content Scripts.

export const WORLD_TIME = {
  epoch: 1729692000000,          // Date.UTC(2026, 9, 23, 14, 0, 0) - Season 0 launch epoch
  dayRealHours: 8,               // 1 Bloomshire day = 8 real-world hours (28,800,000 ms)
  dayRealMs: 28800000,
  daylight: {
    from: 5,                     // 05:00 dawn
    to: 21,                      // 21:00 dusk
    realHours: 6,                // 6 real-world hours daylight
    realMs: 21600000,
  },
  daysPerSeason: 42,
  seasons: ['Spring', 'Summer', 'Fall', 'Winter'],
};

const DAY_MS = WORLD_TIME.dayRealMs;
const LIGHT_MS = WORLD_TIME.daylight.realMs;
const DAWN = WORLD_TIME.daylight.from * 60;                    // 300 minutes (05:00)
const LIGHT_MIN = (WORLD_TIME.daylight.to - WORLD_TIME.daylight.from) * 60; // 960 minutes
const NIGHT_MIN = 24 * 60 - LIGHT_MIN;                         // 480 minutes
export const DRY_THRESHOLD = 0.02;

/**
 * Deterministic pseudo-random float in [0, 1) for a given integer seed.
 * Identical to game/weather.js dayRandom.
 */
export function dayRandom(n) {
  let h = Math.imul((n | 0) ^ 0x9e3779b9, 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489917) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * The Bloomshire calendar day (from 0) at real-world timestamp t, and how far into it.
 * @param {number} t - Absolute timestamp in ms (e.g. Date.now())
 * @param {number} shift - Optional admin server shift in ms
 * @returns {{ day: number, fromDawn: number, clockMinutes: number, clockText: string }}
 */
export function dayAt(t, shift = 0) {
  const since = t + shift - WORLD_TIME.epoch;
  const day = Math.floor(since / DAY_MS);
  const into = since - day * DAY_MS;
  const fromDawn = into < LIGHT_MS
    ? (into / LIGHT_MS) * LIGHT_MIN
    : LIGHT_MIN + ((into - LIGHT_MS) / (DAY_MS - LIGHT_MS)) * NIGHT_MIN;

  const clockMinutes = (DAWN + fromDawn) % 1440;
  const h = Math.floor(clockMinutes / 60);
  const m = Math.floor(clockMinutes % 60);
  const clockText = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  return { day, fromDawn, clockMinutes, clockText };
}

/**
 * World timestamp (ms) corresponding to a given day and minute since dawn.
 */
export function worldAt(day, fromDawn) {
  const into = fromDawn < LIGHT_MIN
    ? (fromDawn / LIGHT_MIN) * LIGHT_MS
    : LIGHT_MS + ((fromDawn - LIGHT_MIN) / NIGHT_MIN) * (DAY_MS - LIGHT_MS);
  return WORLD_TIME.epoch + day * DAY_MS + into;
}

/**
 * Real-world timestamp at a Bloomshire day's minute since dawn.
 */
export function timeOf(day, fromDawn, shift = 0) {
  return worldAt(day, fromDawn) - shift;
}

// Internal cache for rainsOn calculation
const rainyCache = new Map();
let cacheReach = -1;
let cacheNextRain = 1;

/**
 * Determines whether rain falls on a given Bloomshire day.
 * Day 1 is rainy; each subsequent rain day is 2 or 3 days later.
 */
export function rainsOn(day) {
  if (day < 0) return false;
  if (day > cacheReach) {
    for (let d = cacheReach + 1; d <= day; d++) {
      const yes = d === cacheNextRain;
      rainyCache.set(d, yes);
      if (yes) {
        cacheNextRain = d + (dayRandom(d * 3 + 11) < 0.5 ? 2 : 3);
      }
    }
    cacheReach = day;
    if (rainyCache.size > 5000) {
      for (const k of rainyCache.keys()) {
        if (k < day - 100) rainyCache.delete(k);
        else break;
      }
    }
  }
  return rainyCache.get(day) ?? false;
}

/**
 * Computes shower details for a rainy day.
 * @param {number} day
 * @returns {{ fromMinutes: number, toMinutes: number, durationMinutes: number, isHeavy: boolean }}
 */
export function showerOf(day) {
  const start = (2 + dayRandom(day * 7 + 1) * 9) * 60; // 07:00 - 16:00 in-game (2h-11h from dawn 05:00)
  const hours = 5 + dayRandom(day * 7 + 2) * 4;        // 5 to 9 in-game hours
  const durationMinutes = hours * 60;
  const isHeavy = dayRandom(day * 7 + 3) > 0.62;
  return {
    fromMinutes: start,
    toMinutes: start + durationMinutes,
    durationMinutes,
    isHeavy,
  };
}

/**
 * Returns the current rain intensity at timestamp t: 0.0 (dry) to 1.0 (heavy rain).
 */
export function rainAt(t, shift = 0) {
  const { day, fromDawn } = dayAt(t, shift);
  for (const d of [day, day - 1]) {
    if (!rainsOn(d)) continue;
    const s = showerOf(d);
    const m = fromDawn + (d === day ? 0 : 1440);
    if (m < s.fromMinutes || m > s.toMinutes) continue;
    const ease = Math.min(1, (m - s.fromMinutes) / 40, (s.toMinutes - m) / 40);
    return Math.max(0, ease) * (s.isHeavy ? 1 : 0.62);
  }
  return 0;
}

/**
 * Computes complete metadata for a given day's shower episode.
 */
export function getShowerEvent(day, shift = 0) {
  if (!rainsOn(day)) return null;
  const s = showerOf(day);
  const startTimeMs = timeOf(day, s.fromMinutes, shift);
  const endTimeMs = timeOf(day, s.toMinutes, shift);
  return {
    day,
    isRainy: true,
    startTimeMs,
    endTimeMs,
    durationMinutes: s.durationMinutes,
    durationHoursText: (s.durationMinutes / 60).toFixed(1),
    startFromDawn: s.fromMinutes,
    isHeavy: s.isHeavy,
    intensityLabel: s.isHeavy ? 'Heavy Rain' : 'Light Rain',
  };
}

/**
 * Finds the upcoming rain shower (or current shower if raining now).
 * @param {number} t - Current timestamp ms
 * @param {number} shift - Optional admin shift ms
 */
export function getNextShower(t = Date.now(), shift = 0) {
  const current = dayAt(t, shift);
  
  // First check if currently in a shower from yesterday or today
  for (const d of [current.day - 1, current.day]) {
    const ev = getShowerEvent(d, shift);
    if (ev && t >= ev.startTimeMs && t < ev.endTimeMs) {
      return {
        ...ev,
        isCurrentlyRaining: true,
        timeUntilStartMs: 0,
        timeUntilEndMs: Math.max(0, ev.endTimeMs - t),
      };
    }
  }

  // Scan future days until next shower is found
  let d = current.day;
  while (true) {
    const ev = getShowerEvent(d, shift);
    if (ev && ev.startTimeMs > t) {
      return {
        ...ev,
        isCurrentlyRaining: false,
        timeUntilStartMs: ev.startTimeMs - t,
        timeUntilEndMs: ev.endTimeMs - t,
      };
    }
    d++;
  }
}

/**
 * Returns a comprehensive current weather status snapshot.
 */
export function getCurrentWeatherStatus(t = Date.now(), shift = 0) {
  const cur = dayAt(t, shift);
  const intensity = rainAt(t, shift);
  const isRaining = intensity > DRY_THRESHOLD;
  const nextShower = getNextShower(t, shift);

  let intensityLabel = 'Clear';
  if (isRaining) {
    intensityLabel = nextShower.isHeavy ? 'Heavy Rain' : 'Light Rain';
  }

  return {
    timestampMs: t,
    day: cur.day,
    clock: cur.clockText,
    isRaining,
    intensity,
    intensityLabel,
    nextShower,
    timeUntilStartMs: nextShower.isCurrentlyRaining ? 0 : nextShower.timeUntilStartMs,
    timeUntilEndMs: nextShower.isCurrentlyRaining ? nextShower.timeUntilEndMs : 0,
  };
}

/**
 * Returns forecast for `count` consecutive Bloomshire days.
 */
export function getForecast(count = 5, t = Date.now(), shift = 0) {
  const current = dayAt(t, shift);
  const forecast = [];

  for (let i = 0; i < count; i++) {
    const d = current.day + i;
    const isRain = rainsOn(d);
    let shower = null;

    if (isRain) {
      const s = showerOf(d);
      const startMs = timeOf(d, s.fromMinutes, shift);
      const endMs = timeOf(d, s.toMinutes, shift);
      
      const startClock = `${String(Math.floor((DAWN + s.fromMinutes) % 1440 / 60)).padStart(2, '0')}:${String(Math.floor((DAWN + s.fromMinutes) % 60)).padStart(2, '0')}`;
      const endClock = `${String(Math.floor((DAWN + s.toMinutes) % 1440 / 60)).padStart(2, '0')}:${String(Math.floor((DAWN + s.toMinutes) % 60)).padStart(2, '0')}`;

      shower = {
        startTimeMs: startMs,
        endTimeMs: endMs,
        startRealTime: formatLocalTime(startMs),
        endRealTime: formatLocalTime(endMs),
        startGameTime: startClock,
        endGameTime: endClock,
        durationHours: (s.durationMinutes / 60).toFixed(1),
        isHeavy: s.isHeavy,
        intensityLabel: s.isHeavy ? 'Heavy Rain' : 'Light Rain',
      };
    }

    forecast.push({
      day: d,
      isToday: i === 0,
      isRainy: isRain,
      shower,
    });
  }

  return forecast;
}

/**
 * Formats duration in milliseconds into human-readable countdown string.
 * Example: "1h 42m 15s" or "32m 04s"
 */
export function formatCountdown(ms) {
  if (ms <= 0) return '00m 00s';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const mStr = String(minutes).padStart(2, '0');
  const sStr = String(seconds).padStart(2, '0');

  if (hours > 0) {
    return `${hours}h ${mStr}m ${sStr}s`;
  }
  return `${mStr}m ${sStr}s`;
}

/**
 * Formats timestamp into local wall-clock time string (e.g. "15:42").
 */
export function formatLocalTime(ms) {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}
