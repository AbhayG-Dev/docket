import { sql } from "drizzle-orm";
import { rateLimitHits } from "@/db/schema";
import { db } from "@/lib/db";

// The one place a client IP is derived lives in lib/client-ip.ts; re-exported
// so route handlers keep importing it alongside `checkRateLimit`.
export { getClientIp } from "@/lib/client-ip";

/** Fixed-window rate limiter backed by Postgres rather than memory, so limits
 * survive restarts and hold across processes. Rounds `now` to the window
 * boundary, upserts a per-(action, key, window) counter, reports if within.
 * `resetInSeconds` is the time left until the window rolls over. */
export async function checkRateLimit(opts: {
  action: string;
  key: string;
  limit: number;
  windowMinutes: number;
  count?: number;
}): Promise<{ allowed: boolean; remaining: number; resetInSeconds: number }> {
  const bucketKey = `${opts.action}:${opts.key}`;
  const windowMs = opts.windowMinutes * 60 * 1000;
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const increment = Math.max(1, Math.trunc(opts.count ?? 1));

  const [row] = await db
    .insert(rateLimitHits)
    .values({ bucketKey, windowStart, count: increment })
    .onConflictDoUpdate({
      target: [rateLimitHits.bucketKey, rateLimitHits.windowStart],
      set: { count: sql`${rateLimitHits.count} + ${increment}` },
    })
    .returning({ count: rateLimitHits.count });

  const count = row?.count ?? increment;
  return {
    allowed: count <= opts.limit,
    remaining: Math.max(0, opts.limit - count),
    resetInSeconds: Math.ceil((windowStart.getTime() + windowMs - now) / 1000),
  };
}
