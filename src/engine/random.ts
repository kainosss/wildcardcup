// Unbiased randomness.

const UINT32_RANGE = 0x1_0000_0000;

/**
 * Uniform integer in [0, maxExclusive) from a source of uniform 32-bit words.
 * Rejection sampling removes modulo bias: words at or above the largest
 * multiple of maxExclusive are discarded and redrawn.
 */
export function uniformInt(maxExclusive: number, nextUint32: () => number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > UINT32_RANGE) {
    throw new RangeError(`maxExclusive out of range: ${maxExclusive}`);
  }
  const limit = UINT32_RANGE - (UINT32_RANGE % maxExclusive);
  for (;;) {
    const x = nextUint32();
    if (x < limit) return x % maxExclusive;
  }
}

/** Cryptographically secure uniform integer (Workers and browsers both provide crypto). */
export function cryptoRandomInt(maxExclusive: number): number {
  const buf = new Uint32Array(1);
  return uniformInt(maxExclusive, () => {
    crypto.getRandomValues(buf);
    return buf[0]!;
  });
}

/** Fisher–Yates shuffle (returns a new array). */
export function shuffle<T>(items: readonly T[], randomInt: (maxExclusive: number) => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/** Small deterministic PRNG (mulberry32) for tests and demo simulation only. */
export function seededRandomInt(seed: number): (maxExclusive: number) => number {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return (maxExclusive) => uniformInt(maxExclusive, next);
}
