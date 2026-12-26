/**
 * Een eenvoudige limiet per sleutel (een glijdend venster van tijdstempels). De sleutel is
 * de OAuth-sessie van een token, zodat een ververst token dezelfde teller houdt.
 *
 * De teller leeft in het geheugen van één serverinstantie. Op Vercel kunnen er meerdere
 * tegelijk draaien, dus dit is een rem op een op hol geslagen lus, geen harde quotum.
 */
export interface RateLimiter {
  check(key: string): { ok: true } | { ok: false; retryAfterSeconds: number };
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
  maxKeys?: number;
}): RateLimiter {
  const { limit, windowMs, now = Date.now, maxKeys = 10_000 } = options;
  const hits = new Map<string, number[]>();

  const prune = (t: number) => {
    for (const [key, stamps] of hits) {
      if (stamps.length === 0 || stamps[stamps.length - 1]! <= t - windowMs) hits.delete(key);
    }
    // Nog steeds te veel sleutels: de oudste eerst (een Map houdt de invoegvolgorde aan).
    for (const key of hits.keys()) {
      if (hits.size <= maxKeys) break;
      hits.delete(key);
    }
  };

  return {
    check(key) {
      const t = now();
      if (!hits.has(key) && hits.size >= maxKeys) prune(t);

      const stamps = (hits.get(key) ?? []).filter((s) => s > t - windowMs);
      if (stamps.length >= limit) {
        hits.set(key, stamps);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((stamps[0]! + windowMs - t) / 1000)) };
      }
      stamps.push(t);
      hits.set(key, stamps);
      return { ok: true };
    },
  };
}
