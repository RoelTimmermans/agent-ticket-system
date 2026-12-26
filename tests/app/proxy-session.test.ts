import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// `updateSession` is wat de proxy over de gebruiker weet. Fout of onduidelijk = zo min
// mogelijk rechten: een poortwachter die niets kan vaststellen laat niemand door.
const getClaims = vi.fn();
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims } }) }));

const { updateSession } = await import("@/lib/supabase/proxy");

const request = () => new NextRequest("http://localhost/issues/5");

beforeEach(() => {
  getClaims.mockReset();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
});

describe("updateSession", () => {
  it("aal2 is aal2", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", aal: "aal2" } }, error: null });
    expect((await updateSession(request())).state).toEqual({ signedIn: true, aal: "aal2" });
  });

  it("aal1 en een ontbrekende of onbekende aal-claim zijn aal1, nooit aal2", async () => {
    for (const aal of ["aal1", undefined, "aal3", "AAL2", 2, null]) {
      getClaims.mockResolvedValue({ data: { claims: { sub: "u1", aal } }, error: null });
      expect((await updateSession(request())).state).toEqual({ signedIn: true, aal: "aal1" });
    }
  });

  it("een Auth-server die niet antwoordt telt als niet ingelogd (valt dicht)", async () => {
    getClaims.mockResolvedValue({ data: null, error: new AuthRetryableFetchError("fetch failed", 0) });
    expect((await updateSession(request())).state).toEqual({ signedIn: false });
  });

  it("geen claims en geen fout is ook niet ingelogd", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    expect((await updateSession(request())).state).toEqual({ signedIn: false });
  });
});
