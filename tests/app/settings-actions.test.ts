import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, form, redirectMock, redirectOf } from "../helpers/next-mocks";

const GRANT_ID = "e0000000-0000-4000-8000-000000000001";

let supabase = fakeSupabase();
const requireMember = vi.fn();
const revalidatePath = vi.fn();

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ requireMember }));

const { revokeGrant } = await import("@/app/(app)/instellingen/actions");

beforeEach(() => {
  supabase = fakeSupabase();
  requireMember.mockReset().mockImplementation(async () => ({ supabase: supabase.client, userId: "u1" }));
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("revokeGrant", () => {
  it("begint met requireMember en raakt de database niet aan zonder lid", async () => {
    requireMember.mockRejectedValue(new Error("redirect /mfa"));
    await expect(revokeGrant(form({ id: GRANT_ID }))).rejects.toThrow("redirect /mfa");
    expect(supabase.calls).toEqual([]);
  });

  it("verwijdert precies die ene rij op id en meldt het", async () => {
    supabase = fakeSupabase({ "oauth_grants:delete": [{ data: [{ id: GRANT_ID }] }] });
    const url = await redirectOf(() => revokeGrant(form({ id: GRANT_ID })));

    expect(url).toBe("/instellingen?melding=ingetrokken");
    expect(supabase.calls).toHaveLength(1);
    expect(supabase.calls[0]).toMatchObject({ table: "oauth_grants", op: "delete" });
    expect(supabase.calls[0]?.filters).toEqual([["id", "eq", GRANT_ID]]);
    expect(revalidatePath).toHaveBeenCalledWith("/instellingen");
  });

  it("weigert een id dat geen uuid is vóór de database", async () => {
    for (const id of ["", "alles", "1 or 1=1", GRANT_ID + "x"]) {
      expect(await redirectOf(() => revokeGrant(form({ id })))).toBe("/instellingen?melding=onbekend");
    }
    expect(await redirectOf(() => revokeGrant(form({})))).toBe("/instellingen?melding=onbekend");
    expect(supabase.calls).toEqual([]);
  });

  it("zegt niet 'ingetrokken' als er niets is verwijderd (rij bestond niet, of RLS liet haar niet toe)", async () => {
    supabase = fakeSupabase({ "oauth_grants:delete": [{ data: [] }] });
    expect(await redirectOf(() => revokeGrant(form({ id: GRANT_ID })))).toBe("/instellingen?melding=onbekend");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("meldt een databasefout als korte code, nooit als databasetekst", async () => {
    supabase = fakeSupabase({
      "oauth_grants:delete": [{ error: { code: "42501", message: 'permission denied for table "oauth_grants"' } }],
    });
    const url = await redirectOf(() => revokeGrant(form({ id: GRANT_ID })));
    expect(url).toBe("/instellingen?melding=opslaan");
    expect(url).not.toMatch(/permission|denied/);
  });
});
