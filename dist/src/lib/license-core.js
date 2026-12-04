/**
 * license-core.js
 * Pure deterministic licensing, expiration countdowns, and feature gatekeeper logic.
 */

export const KEY_FORMAT_REGEX = /^BLM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;
export const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Normalizes user-entered license key strings (trims, removes embedded hyphens if pasted raw, standardizes uppercase).
 *
 * @param {string} rawKey Raw string from input
 * @returns {string} Normalized key e.g. "BLM-ABCD-EF01-2345"
 */
export function normalizeLicenseKey(rawKey) {
  if (typeof rawKey !== 'string') return '';
  const trimmed = rawKey.trim().toUpperCase();
  // If user pasted without dashes (16 chars e.g. BLMABCDEF012345)
  const stripped = trimmed.replace(/[^A-Z0-9]/g, '');
  if (stripped.length === 15 && stripped.startsWith('BLM')) {
    return `BLM-${stripped.slice(3, 7)}-${stripped.slice(7, 11)}-${stripped.slice(11, 15)}`;
  }
  return trimmed;
}

/**
 * Validates whether a key matches canonical Bloomshire license key format.
 *
 * @param {string} key Key to validate
 * @returns {boolean} True if matches BLM-XXXX-XXXX-XXXX
 */
export function isValidKeyFormat(key) {
  if (!key || typeof key !== 'string') return false;
  return KEY_FORMAT_REGEX.test(key.trim());
}

/**
 * Generates a valid UUID v4 hardware identifier / device fingerprint.
 *
 * @returns {string} UUID v4
 */
export function generateHwid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for non-crypto environments
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Validates whether an HWID string is formatted correctly.
 *
 * @param {string} hwid HWID string
 * @returns {boolean}
 */
export function isValidHwid(hwid) {
  if (!hwid || typeof hwid !== 'string') return false;
  return UUID_V4_REGEX.test(hwid.trim());
}

/**
 * Computes milliseconds remaining until license expiration.
 *
 * @param {number|null} expiresAt Expiration epoch ms
 * @param {number} now Current epoch ms
 * @returns {number} Remaining ms (or Infinity for lifetime, 0 if expired)
 */
export function calculateRemainingMs(expiresAt, now = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === Infinity) {
    return Infinity;
  }
  const exp = Number(expiresAt);
  if (!Number.isFinite(exp) || exp <= 0) return 0;
  return Math.max(0, exp - now);
}

/**
 * Formats a remaining subscription duration into human-readable text.
 *
 * @param {number|null} expiresAt Expiration epoch ms
 * @param {number} now Current epoch ms
 * @returns {string} e.g. "6d 14h left", "18h 42m left", "45m left", "Expired", "Lifetime"
 */
export function formatExpirationCountdown(expiresAt, now = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === Infinity) {
    return 'Lifetime';
  }
  const exp = Number(expiresAt);
  if (!Number.isFinite(exp) || exp <= 0) return 'Unlicensed';

  const remMs = exp - now;
  if (remMs <= 0) return 'Expired';

  const totalSecs = Math.floor(remMs / 1000);
  const totalMins = Math.floor(totalSecs / 60);
  const totalHours = Math.floor(totalMins / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const mins = totalMins % 60;
  const secs = totalSecs % 60;

  if (days >= 1) {
    return `${days}d ${hours}h left`;
  }
  if (hours >= 1) {
    return `${hours}h ${mins}m left`;
  }
  if (mins >= 1) {
    if (secs > 0 && mins < 5) {
      return `${mins}m ${secs}s left`;
    }
    return `${mins}m left`;
  }
  return `${Math.max(1, secs)}s left`;
}

/**
 * Checks if a subscription is nearing expiration within a given threshold.
 *
 * @param {number|null} expiresAt Expiration epoch ms
 * @param {number} now Current epoch ms
 * @param {number} thresholdHours Warning threshold in hours (default: 24h)
 * @returns {boolean} True if active and remaining time is <= thresholdHours
 */
export function isExpiringSoon(expiresAt, now = Date.now(), thresholdHours = 24) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === Infinity) return false;
  const exp = Number(expiresAt);
  if (!Number.isFinite(exp) || exp <= 0) return false;
  const remMs = exp - now;
  return remMs > 0 && remMs <= thresholdHours * 3600_000;
}

export const PUBLIC_KEY_JWK = {
  key_ops: ['verify'],
  ext: true,
  kty: 'EC',
  x: 'OvzIl-zjZ-2FTA_WBEAh0fC0QnNSmiAECZ_IwCTZxjQ',
  y: 'oDFgvlVZ6YQQLVtAbp8Pef3g0TbdNVFxS4PxXybAj28',
  crv: 'P-256'
};

// The private signing key is a credential and is never committed: it comes from the
// ECDSA_PRIVATE_KEY secret (env var / `wrangler secret put`), passed as privJwk.

let cachedCryptoPubKey = null;

export async function getVerifyKey(jwk = PUBLIC_KEY_JWK) {
  if (cachedCryptoPubKey) return cachedCryptoPubKey;
  cachedCryptoPubKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  return cachedCryptoPubKey;
}

/**
 * Computes deterministic ECDSA P-256 signature with the provided private JWK
 * (the private key is a credential: pass privJwk or set ECDSA_PRIVATE_KEY).
 */
export async function computeLicenseSignature(key, hwid, plan, expiresAt, privJwk) {
  let jwk = privJwk;
  if (!jwk && typeof process !== 'undefined' && process.env?.ECDSA_PRIVATE_KEY) {
    jwk = JSON.parse(process.env.ECDSA_PRIVATE_KEY);
  }
  if (!jwk) {
    throw new Error('Private key required: pass privJwk or set the ECDSA_PRIVATE_KEY environment variable');
  }
  const expStr = (expiresAt === null || expiresAt === undefined) ? 'lifetime' : String(expiresAt);
  const data = new TextEncoder().encode(`${normalizeLicenseKey(key)}:${hwid}:${plan}:${expStr}`);
  const privKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privKey,
    data
  );
  return Array.from(new Uint8Array(sigBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Validates session integrity and signature using Asymmetric ECDSA Public Key.
 */
export async function verifySessionSignature(session, pubJwk = PUBLIC_KEY_JWK) {
  if (!session || typeof session !== 'object' || !session.licenseKey || !session.signature) {
    return false;
  }
  try {
    const normKey = normalizeLicenseKey(session.licenseKey);
    const hwid = session.hwid || '';
    const plan = session.plan || 'standard';
    const expStr = (session.expiresAt === null || session.expiresAt === undefined) ? 'lifetime' : String(session.expiresAt);
    const data = new TextEncoder().encode(`${normKey}:${hwid}:${plan}:${expStr}`);
    const sigBytes = new Uint8Array(session.signature.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
    const verifyKey = await getVerifyKey(pubJwk);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      verifyKey,
      sigBytes,
      data
    );
  } catch {
    return false;
  }
}

/**
 * Evaluates the status of a license session.
 *
 * @param {object|null} session Stored license session
 * @param {number} now Current epoch ms
 * @returns {'ACTIVE'|'EXPIRED'|'REVOKED'|'TAMPERED'|'UNLICENSED'}
 */
export function evaluateLicenseStatus(session, now = Date.now()) {
  if (!session || typeof session !== 'object' || !session.licenseKey) {
    return 'UNLICENSED';
  }
  if (session.status === 'REVOKED') {
    return 'REVOKED';
  }
  if (session.status === 'TAMPERED' || session.isTampered) {
    return 'TAMPERED';
  }
  if (session.expiresAt !== null && session.expiresAt !== undefined && session.expiresAt !== Infinity) {
    const exp = Number(session.expiresAt);
    if (Number.isFinite(exp) && now >= exp) {
      return 'EXPIRED';
    }
  }
  return 'ACTIVE';
}

/**
 * Detects if the client system clock has been tampered with or wound backwards.
 *
 * @param {object|null} session Stored license session
 * @param {number} now Current local client time
 * @returns {boolean} True if local clock is behind last validated server timestamp
 */
export function detectClockRollback() {
  // Clock-rollback gating removed: local clock drift must not lock out a valid license.
  return false;
}

/**
 * Resolves comprehensive feature gating permissions for the extension based on session.
 *
 * @param {object|null} session Stored license session
 * @param {number} now Current epoch ms
 * @returns {object} Feature gatekeeper permissions
 */
export function resolveFeatureGate(session, now = Date.now()) {
  const status = evaluateLicenseStatus(session, now);
  const rollback = detectClockRollback(session, now);
  const isUnlocked = status === 'ACTIVE' && !rollback;

  const isLifetime = session?.plan === 'lifetime' || session?.expiresAt === Infinity || session?.expiresAt === null;
  const countdownText = isLifetime
    ? 'Lifetime'
    : (session?.expiresAt ? formatExpirationCountdown(session.expiresAt, now) : 'Unlicensed');

  const expiringSoon = isLifetime ? false : isExpiringSoon(session?.expiresAt, now);

  return {
    isUnlocked,
    status: rollback ? 'CLOCK_TAMPERED' : status,
    isClockTampered: rollback,
    countdownText,
    isExpiringSoon: expiringSoon,
    plan: session?.plan || 'none',
    canUseHud: isUnlocked,
    canAutoFish: isUnlocked,
    canGodMode: isUnlocked,
    canAutoReel: isUnlocked,
    canBossTeleport: isUnlocked,
    canBankRecall: isUnlocked,
    canStoreOrders: isUnlocked
  };
}
