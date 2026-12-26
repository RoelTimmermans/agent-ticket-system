import { describe, expect, it } from "vitest";
import { createRateLimiter } from "@/lib/mcp/rate-limit";

describe("createRateLimiter", () => {
  it("laat er limit door per venster en zegt daarna hoe lang te wachten", () => {
    let t = 1_000_000;
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => t });
    expect(limiter.check("a")).toEqual({ ok: true });
    t += 10_000;
    expect(limiter.check("a")).toEqual({ ok: true });
    t += 5_000;
    expect(limiter.check("a")).toEqual({ ok: false, retryAfterSeconds: 45 });
    // Een andere sleutel heeft zijn eigen teller.
    expect(limiter.check("b")).toEqual({ ok: true });
    // Na het venster van het oudste verzoek mag er weer één bij.
    t += 45_000;
    expect(limiter.check("a")).toEqual({ ok: true });
    expect(limiter.check("a")).toMatchObject({ ok: false });
  });

  it("telt geweigerde verzoeken niet mee", () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000, now: () => t });
    expect(limiter.check("a").ok).toBe(true);
    for (let i = 0; i < 10; i++) expect(limiter.check("a").ok).toBe(false);
    t = 1_001;
    expect(limiter.check("a").ok).toBe(true);
  });

  it("houdt het aantal sleutels begrensd", () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000, now: () => t, maxKeys: 3 });
    for (const k of ["a", "b", "c"]) limiter.check(k);
    t = 2_000; // alle drie verlopen: ze worden opgeruimd als er een vierde bij komt
    for (const k of ["d", "e", "f", "g"]) expect(limiter.check(k).ok).toBe(true);
    // a is opgeruimd en begint opnieuw
    expect(limiter.check("a").ok).toBe(true);
  });
});
