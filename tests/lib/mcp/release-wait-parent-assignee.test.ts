import { createLocalJWKSet } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "@/lib/mcp/rate-limit";
import { createMcpRoute, type McpRouteDeps } from "@/lib/mcp/route";
import { createFakePostgrest } from "../../helpers/fake-postgrest";
import { CLIENT_ID, ISSUER, USER_ID, oauthClaims, sign, testKeys, type TestKeys } from "../../helpers/supabase-jwt";

// De MCP-tools voor TKT-536 (releases), 537 (wachten), 538 (parent) en 539 (eigenaar), langs
// dezelfde route als route.test.ts: echte JWT's, de echte MCP-server en supabase-js, tegen de
// nagemaakte PostgREST. De bestaande tools zelf staan in route.test.ts.

const ORIGIN = "https://tracker.example.com";
const SUPABASE_URL = "https://exampleref.supabase.co";
const ALICE = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const BOB = "8d7c6b5a-4f3e-4d2c-9b1a-0f9e8d7c6b5a";
const SHA = "cdbb6305ec8f197a7520929109bf193d17d44c30";
const OTHER_SHA = "b".repeat(40);
const TODAY = "2026-10-13";

let keys: TestKeys;
let fake: ReturnType<typeof createFakePostgrest>;
let logs: unknown[];

beforeAll(async () => {
  keys = await testKeys();
});

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  fake = createFakePostgrest({
    members: [
      { user_id: USER_ID, display_name: "Claude (connector)", email: "bob@example.test" },
      { user_id: ALICE, display_name: "Alice", email: "alice@example.test" },
      { user_id: BOB, display_name: "Bob", email: "bob@example.test" },
    ],
    grants: [[USER_ID, CLIENT_ID]],
    issues: [
      { number: 248, title: "Epic", status: "in_progress" },
      { number: 511, title: "Eerste", status: "merged", parent_number: 248 },
      { number: 514, title: "Tweede", status: "merged", parent_number: 248, assignee_id: ALICE },
      { number: 455, title: "Derde", status: "in_progress", parent_number: 248 },
      { number: 528, title: "Vierde", status: "done", parent_number: 248 },
      { number: 600, title: "Wacht op support", status: "waiting", waiting_on: "Supabase support", follow_up_on: "2026-10-10" },
      { number: 601, title: "Wacht later", status: "waiting", waiting_on: "Bob", follow_up_on: "2026-10-20" },
      { number: 602, title: "Wacht vandaag", status: "waiting", waiting_on: "Alice", follow_up_on: TODAY },
    ],
  });
  logs = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const route = (overrides: Partial<McpRouteDeps> = {}) =>
  createMcpRoute({
    keys: () => createLocalJWKSet(keys.jwks),
    issuer: () => ISSUER,
    fetch: fake.fetch,
    limiter: createRateLimiter({ limit: 1000, windowMs: 60_000 }),
    log: (entry) => logs.push(entry),
    toolLog: (entry) => logs.push(entry),
    today: () => TODAY,
    ...overrides,
  });

let nextId = 1;
async function tool(name: string, args: unknown = {}, handler = route()) {
  const token = await sign(keys, oauthClaims());
  const response = await handler(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        "x-forwarded-host": "tracker.example.com",
        "x-forwarded-proto": "https",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .join("");
  const result = (data ? JSON.parse(data) : JSON.parse(text)).result as { isError?: boolean; content: { text: string }[] };
  const body = result.content[0]!.text;
  return { isError: result.isError === true, text: body, json: result.isError ? null : JSON.parse(body) };
}

const issue = (n: number) => fake.state.issues.find((i) => i.number === n)!;
const ids = (list: { id: string }[]) => list.map((i) => i.id);

describe("get_issue: wachten, hoofdticket, eigenaar en release", () => {
  it("toont de sub-tickets van een epic met zijn voortgang (done en canceled tellen mee)", async () => {
    const { json } = await tool("get_issue", { id: "TKT-248" });
    expect(json.children).toEqual([
      { id: "TKT-455", title: "Derde", status: "in_progress" },
      { id: "TKT-511", title: "Eerste", status: "merged" },
      { id: "TKT-514", title: "Tweede", status: "merged" },
      { id: "TKT-528", title: "Vierde", status: "done" },
    ]);
    expect(json.progress).toEqual({ finished: 1, total: 4 });
    expect(json.parent).toBeNull();
  });

  it("toont op een sub-ticket zijn parent en eigenaar, en op een wachtend issue waarop en wanneer", async () => {
    const sub = (await tool("get_issue", { id: "TKT-514" })).json;
    expect(sub).toMatchObject({ parent: { id: "TKT-248", title: "Epic", status: "in_progress" }, assignee: "Alice", children: [], progress: null });

    const waiting = (await tool("get_issue", { id: "TKT-600" })).json;
    expect(waiting).toMatchObject({ status: "waiting", waitingOn: "Supabase support", followUpOn: "2026-10-10", assignee: null });
  });

  it("toont de releases waar het ticket in zit", async () => {
    await tool("save_release", { repo: "app-repo", candidate_sha: SHA, status: "wacht_op_gate", gate: "Bob", issues: { set: ["TKT-511"] } });
    const { json } = await tool("get_issue", { id: "TKT-511" });
    expect(json.releases).toEqual([
      { id: expect.any(String), repo: "app-repo", candidateSha: SHA, status: "wacht_op_gate", url: expect.stringContaining(`${ORIGIN}/releases#release-`) },
    ]);
    expect((await tool("get_issue", { id: "TKT-455" })).json.releases).toEqual([]);
  });
});

describe("list_issues: eigenaar, parent en opvolgen", () => {
  it("assignee: me, none, naam en e-mailadres", async () => {
    fake.state.issues.find((i) => i.number === 455)!.assignee_id = USER_ID;
    expect(ids((await tool("list_issues", { assignee: "me" })).json.issues)).toEqual(["TKT-455"]);
    expect(ids((await tool("list_issues", { assignee: "Alice" })).json.issues)).toEqual(["TKT-514"]);
    expect(ids((await tool("list_issues", { assignee: "ALICE@example.test" })).json.issues)).toEqual(["TKT-514"]);
    const none = ids((await tool("list_issues", { assignee: "none", limit: 100 })).json.issues);
    expect(none).toContain("TKT-511");
    expect(none).not.toContain("TKT-514");
    expect(none).not.toContain("TKT-455");
  });

  it("een onbekend lid is een fout met de namen die wel bestaan, geen lege lijst", async () => {
    const result = await tool("list_issues", { assignee: "Iemand" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Onbekend lid "Iemand"');
    expect(result.text).toContain('"Alice"');
  });

  it("parent: alle sub-tickets van een epic, met de parent erbij", async () => {
    const { json } = await tool("list_issues", { parent: "248" });
    expect(ids(json.issues).sort()).toEqual(["TKT-455", "TKT-511", "TKT-514", "TKT-528"]);
    expect(json.issues.every((i: { parent: string }) => i.parent === "TKT-248")).toBe(true);
  });

  it("follow_up_due: wachtende issues met een opvolgdatum van vandaag of eerder, verlopen en vandaag", async () => {
    const { json } = await tool("list_issues", { follow_up_due: true });
    expect(ids(json.issues).sort()).toEqual(["TKT-600", "TKT-602"]);
    expect(json.issues.find((i: { id: string }) => i.id === "TKT-600")).toMatchObject({
      waitingOn: "Supabase support",
      followUpOn: "2026-10-10",
    });
    // Morgen is er één meer.
    const tomorrow = await tool("list_issues", { follow_up_due: true }, route({ today: () => "2026-10-20" }));
    expect(ids(tomorrow.json.issues).sort()).toEqual(["TKT-600", "TKT-601", "TKT-602"]);
  });

  it("status open telt wachtend en gemerged mee; waiting en merged zijn ook los te filteren", async () => {
    const open = ids((await tool("list_issues", { status: "open", limit: 100 })).json.issues);
    expect(open).toEqual(expect.arrayContaining(["TKT-511", "TKT-600", "TKT-455"]));
    expect(open).not.toContain("TKT-528");
    expect(ids((await tool("list_issues", { status: "merged" })).json.issues).sort()).toEqual(["TKT-511", "TKT-514"]);
    expect(ids((await tool("list_issues", { status: "waiting" })).json.issues).sort()).toEqual(["TKT-600", "TKT-601", "TKT-602"]);
  });
});

describe("save_issue: wachten (TKT-537)", () => {
  it("status waiting vraagt waiting_on én follow_up_on, en slaat dan niets half op", async () => {
    const before = structuredClone(fake.state.issues);
    for (const args of [
      { id: "TKT-455", status: "waiting" },
      { id: "TKT-455", status: "waiting", waiting_on: "Supabase support" },
      { id: "TKT-455", status: "waiting", follow_up_on: "2026-10-20" },
    ]) {
      const result = await tool("save_issue", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.text).toContain("waiting_on");
      expect(result.text).toContain("follow_up_on");
    }
    expect(fake.state.issues).toEqual(before);
    expect(fake.requests.some((r) => r.path.endsWith("/save_issue_v2"))).toBe(false);
  });

  it("zet een issue op waiting met reden en datum, en maakt een nieuw wachtend issue aan", async () => {
    const { json } = await tool("save_issue", { id: "TKT-455", status: "waiting", waiting_on: " Supabase support ", follow_up_on: "2026-10-20" });
    expect(json.issue).toMatchObject({ status: "waiting", waitingOn: "Supabase support", followUpOn: "2026-10-20" });

    const created = await tool("save_issue", { title: "Nieuw", status: "waiting", waiting_on: "Bob", follow_up_on: "2026-11-01" });
    expect(created.json.issue).toMatchObject({ status: "waiting", waitingOn: "Bob" });
  });

  it("op een wachtend issue kan alleen de datum of de reden veranderen zonder de status mee te sturen", async () => {
    const { json } = await tool("save_issue", { id: "TKT-601", follow_up_on: "2026-10-27" });
    expect(json.issue).toMatchObject({ status: "waiting", waitingOn: "Bob", followUpOn: "2026-10-27" });
    expect((await tool("save_issue", { id: "TKT-601", waiting_on: "Alice" })).json.issue).toMatchObject({
      waitingOn: "Alice",
      followUpOn: "2026-10-27",
    });
  });

  it("een andere status maakt beide velden leeg en meldt dat; meesturen bij een andere status is een fout", async () => {
    const { json } = await tool("save_issue", { id: "TKT-600", status: "in_progress" });
    expect(json.issue).toMatchObject({ status: "in_progress", waitingOn: null, followUpOn: null });
    expect(json.notes).toEqual(["waiting_on en follow_up_on zijn geleegd: ze horen alleen bij status waiting."]);

    const wrong = await tool("save_issue", { id: "TKT-455", status: "merged", waiting_on: "x" });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("horen bij status waiting");
    expect((await tool("save_issue", { id: "TKT-455", follow_up_on: "2026-10-20" })).isError).toBe(true);
  });

  it("weigert een datum die geen kalenderdag is en een lege reden", async () => {
    for (const follow_up_on of ["20-10-2026", "2026-02-30", "volgende week"]) {
      const result = await tool("save_issue", { id: "TKT-601", follow_up_on: follow_up_on.padEnd(10, "x").slice(0, 10) });
      expect(result.isError, follow_up_on).toBe(true);
    }
    expect((await tool("save_issue", { id: "TKT-601", waiting_on: "   " })).text).toContain("waiting_on is verplicht");
  });

  it("status merged is een gewone status zonder velden", async () => {
    expect((await tool("save_issue", { id: "TKT-455", status: "merged" })).json.issue).toMatchObject({ status: "merged", completedAt: null });
  });
});

describe("save_issue: parent en eigenaar (TKT-538, 539)", () => {
  it("zet en haalt een parent weg (null of leeg)", async () => {
    expect((await tool("save_issue", { id: "TKT-600", parent: "TKT-248" })).json.issue.parent).toMatchObject({ id: "TKT-248" });
    expect(issue(600).parent_number).toBe(248);
    expect((await tool("save_issue", { id: "TKT-600", parent: null })).json.issue.parent).toBeNull();
    expect(issue(600).parent_number).toBeNull();
    await tool("save_issue", { id: "TKT-600", parent: "248" });
    await tool("save_issue", { id: "TKT-600", parent: "" });
    expect(issue(600).parent_number).toBeNull();
  });

  it("weigert een parent die niet bestaat, het issue zelf en een cyclus, en slaat dan niets op", async () => {
    const before = structuredClone(fake.state.issues);
    expect((await tool("save_issue", { id: "TKT-600", parent: "TKT-9999" })).text).toBe("TKT-9999 bestaat niet, of dit account mag het niet zien.");
    expect((await tool("save_issue", { id: "TKT-600", parent: "TKT-600" })).text).toBe("TKT-600 kan niet zijn eigen hoofdticket zijn.");
    const cycle = await tool("save_issue", { id: "TKT-248", parent: "TKT-511" });
    expect(cycle.isError).toBe(true);
    expect(cycle.text).toContain("kan niet onder zichzelf of onder een eigen sub-ticket hangen");
    expect(fake.state.issues).toEqual(before);
  });

  it("wijst een eigenaar toe op naam, e-mailadres en 'me', en haalt hem weg", async () => {
    expect((await tool("save_issue", { id: "TKT-455", assignee: "Bob" })).json.issue.assignee).toBe("Bob");
    expect((await tool("save_issue", { id: "TKT-455", assignee: "ALICE@example.test" })).json.issue.assignee).toBe("Alice");
    expect((await tool("save_issue", { id: "TKT-455", assignee: "me" })).json.issue.assignee).toBe("Claude (connector)");
    expect((await tool("save_issue", { id: "TKT-455", assignee: null })).json.issue.assignee).toBeNull();
    expect(issue(455).assignee_id).toBeNull();
    await tool("save_issue", { id: "TKT-455", assignee: "bob" });
    await tool("save_issue", { id: "TKT-455", assignee: "" });
    expect(issue(455).assignee_id).toBeNull();
  });

  it("een onbekend lid is een fout met de bestaande namen; er verandert niets", async () => {
    const before = structuredClone(fake.state.issues);
    const result = await tool("save_issue", { id: "TKT-455", assignee: "Code" });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain('Onbekend lid "Code"');
    expect(result.text).toContain('"Bob"');
    expect(fake.state.issues).toEqual(before);
  });

  it("maakt een nieuw issue met parent, eigenaar en wachtstatus in één aanroep", async () => {
    const { json } = await tool("save_issue", {
      title: "Sub",
      parent: "TKT-248",
      assignee: "Alice",
      status: "waiting",
      waiting_on: "Supabase support",
      follow_up_on: "2026-10-20",
    });
    expect(json.issue).toMatchObject({ parent: { id: "TKT-248" }, assignee: "Alice", status: "waiting" });
  });
});

describe("releases: save_release, list_releases, get_release (TKT-536)", () => {
  const gate = "Supabase-bevestiging GOTRUE_SECURITY_DB_ENCRYPTION_ENCRYPT + pre-promotion-check Bob";
  const candidate = {
    repo: "app-repo",
    candidate_sha: SHA,
    status: "wacht_op_gate",
    gate,
    issues: { set: ["TKT-511", "TKT-514", "TKT-455", "TKT-528"] },
  };

  it("legt kandidaat cdbb630 vast met de vier tickets en de gate", async () => {
    const { json } = await tool("save_release", candidate);
    expect(json.release).toMatchObject({
      repo: "app-repo",
      candidateSha: SHA,
      shortSha: "cdbb630",
      status: "wacht_op_gate",
      gate,
      liveSha: null,
      createdBy: "Claude (connector)",
      issues: [
        { id: "TKT-455", status: "in_progress" },
        { id: "TKT-511", status: "merged" },
        { id: "TKT-514", status: "merged" },
        { id: "TKT-528", status: "done" },
      ],
    });
    expect(json.release.url).toBe(`${ORIGIN}/releases#release-${json.release.id}`);
    expect(json.proposal).toBeUndefined();
  });

  it("dezelfde kandidaat nog eens vastleggen wijzigt hem in plaats van een dubbele of een fout", async () => {
    await tool("save_release", candidate);
    const again = await tool("save_release", { repo: "app-repo", candidate_sha: SHA.toUpperCase(), notes: "tweede keer", issues: { add: ["TKT-600"] } });
    expect(again.json.notes).toEqual(["Deze kandidaat bestond al; de release is gewijzigd in plaats van opnieuw aangemaakt."]);
    expect(fake.state.releases).toHaveLength(1);
    expect(again.json.release).toMatchObject({ notes: "tweede keer" });
    expect(again.json.release.issues).toHaveLength(5);
  });

  it("dezelfde SHA in een andere repo is een andere release", async () => {
    await tool("save_release", candidate);
    await tool("save_release", { repo: "ticket-system", candidate_sha: SHA });
    expect(fake.state.releases.map((r) => r.repo).sort()).toEqual(["app-repo", "ticket-system"]);
  });

  it("wijzigt een release op id: status, gate, live-SHA, en tickets set/add/remove", async () => {
    const id = (await tool("save_release", candidate)).json.release.id;
    const { json } = await tool("save_release", {
      id,
      status: "gepromoveerd",
      live_sha: SHA,
      issues: { remove: ["TKT-528"], add: ["TKT-600"] },
    });
    expect(json.release).toMatchObject({ status: "gepromoveerd", liveSha: SHA, gate });
    expect(ids(json.release.issues)).toEqual(["TKT-455", "TKT-511", "TKT-514", "TKT-600"]);
    expect(json.release.promotedAt).not.toBeNull();
    expect((await tool("save_release", { id, issues: { set: ["TKT-511"] } })).json.release.issues).toHaveLength(1);
  });

  it("weigert wat niet kan en slaat dan niets op", async () => {
    const id = (await tool("save_release", candidate)).json.release.id;
    const before = structuredClone(fake.state);
    const cases: [unknown, string][] = [
      [{}, "Een nieuwe release heeft repo en candidate_sha nodig (of geef het id van een bestaande)."],
      [{ repo: "app-repo", candidate_sha: "cdbb630" }, "candidate_sha is de volledige commit-SHA: 40 hexadecimale tekens."],
      [{ repo: "app-repo", candidate_sha: OTHER_SHA, status: "wacht_op_gate" }, "Status wacht_op_gate vraagt een gate: waarop wacht de release? Er is niets opgeslagen."],
      [{ repo: "app-repo", candidate_sha: OTHER_SHA, issues: { add: ["TKT-9999"] } }, "Bestaat niet (of niet zichtbaar): TKT-9999. Er is niets opgeslagen."],
      [{ id, live_sha: "kort" }, "live_sha is de volledige commit-SHA die live bleek: 40 hexadecimale tekens."],
      [{ id, candidate_sha: OTHER_SHA }, "repo en candidate_sha van een bestaande release zijn niet te wijzigen. Er is niets opgeslagen."],
      [{ id, issues: { set: ["TKT-1"], add: ["TKT-2"] } }, "Gebruik issues.set (vervangen) of issues.add/remove, niet allebei."],
      [{ id, close_issues: true }, "close_issues kan alleen bij status geverifieerd: pas dan zijn de tickets live. Er is niets opgeslagen."],
      [{ id: "00000000-0000-4000-8000-0000000000ee", notes: "x" }, "Die release bestaat niet, of dit account mag hem niet zien."],
    ];
    for (const [args, message] of cases) {
      expect(await tool("save_release", args), JSON.stringify(args)).toMatchObject({ isError: true, text: message });
    }
    expect(fake.state.releases).toEqual(before.releases);
    expect(fake.state.release_issues).toEqual(before.release_issues);
  });

  it("list_releases: nieuwste eerst, met filters op status, repo en ticket", async () => {
    await tool("save_release", candidate);
    await tool("save_release", { repo: "ticket-system", candidate_sha: OTHER_SHA, status: "vervangen", issues: { set: ["TKT-600"] } });
    const all = (await tool("list_releases")).json.releases;
    expect(all.map((r: { shortSha: string }) => r.shortSha)).toEqual(["bbbbbbb", "cdbb630"]);
    expect((await tool("list_releases", { status: "wacht_op_gate" })).json.releases).toHaveLength(1);
    expect((await tool("list_releases", { repo: "ticket-system" })).json.releases[0].candidateSha).toBe(OTHER_SHA);
    expect((await tool("list_releases", { issue: "TKT-511" })).json.releases.map((r: { shortSha: string }) => r.shortSha)).toEqual(["cdbb630"]);
    expect((await tool("list_releases", { issue: "TKT-455", status: "vervangen" })).json.releases).toEqual([]);
  });

  it("get_release: op id of op een begin van de SHA, en een duidelijke fout als het niet past", async () => {
    const id = (await tool("save_release", candidate)).json.release.id;
    expect((await tool("get_release", { id })).json).toMatchObject({ candidateSha: SHA });
    expect((await tool("get_release", { sha: "cdbb630" })).json).toMatchObject({ id });
    expect((await tool("get_release", { sha: "CDBB630", repo: "app-repo" })).json).toMatchObject({ id });
    expect((await tool("get_release", { sha: "cdbb630", repo: "ticket-system" })).text).toBe("Die release bestaat niet, of dit account mag hem niet zien.");
    expect((await tool("get_release", { sha: "cdbb63" })).text).toContain("minstens 7");
    expect((await tool("get_release", {})).text).toContain("id of met sha");
    // Dezelfde begin-SHA in twee repo's is dubbelzinnig zonder repo.
    await tool("save_release", { repo: "ticket-system", candidate_sha: SHA });
    expect((await tool("get_release", { sha: "cdbb630" })).text).toContain("past op 2 releases");
  });

  it("bij geverifieerd stelt save_release voor de tickets op done te zetten, zonder het te doen", async () => {
    const id = (await tool("save_release", candidate)).json.release.id;
    const { json } = await tool("save_release", { id, status: "geverifieerd", live_sha: SHA });
    expect(json.release).toMatchObject({ status: "geverifieerd", verifiedAt: expect.any(String) });
    expect(json.proposal).toEqual({
      message: expect.stringContaining("TKT-455, TKT-511, TKT-514"),
      issues: ["TKT-455", "TKT-511", "TKT-514"],
    });
    expect(json.proposal.message).toContain(`"close_issues": true`);
    expect(json.closed).toBeUndefined();
    expect(issue(511).status).toBe("merged");
    expect(issue(455).status).toBe("in_progress");
  });

  it("close_issues zet ze op uitdrukkelijk verzoek op done, en laat done en canceled staan", async () => {
    const id = (await tool("save_release", { ...candidate, issues: { set: ["TKT-511", "TKT-514", "TKT-455", "TKT-528"] } })).json.release.id;
    await tool("save_release", { id, status: "geverifieerd", live_sha: SHA });
    const { json } = await tool("save_release", { id, close_issues: true });
    expect(json.closed).toEqual(["TKT-455", "TKT-511", "TKT-514"]);
    expect(json.proposal).toBeUndefined();
    expect([455, 511, 514, 528].map((n) => issue(n).status)).toEqual(["done", "done", "done", "done"]);
    expect(issue(511).completed_at).not.toBeNull();
    // Nog eens: er is niets meer te sluiten.
    expect((await tool("save_release", { id, close_issues: true })).json.closed).toEqual([]);
  });

  it("close_issues en status geverifieerd tegelijk kan in één aanroep", async () => {
    const id = (await tool("save_release", candidate)).json.release.id;
    const { json } = await tool("save_release", { id, status: "geverifieerd", live_sha: SHA, close_issues: true });
    expect(json.closed).toEqual(["TKT-455", "TKT-511", "TKT-514"]);
  });

  it("de tools zijn alleen voor een lid met grant: zonder grant 401, en er verandert niets", async () => {
    fake.state.grants.clear();
    const token = await sign(keys, oauthClaims());
    const response = await route()(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_release", arguments: candidate } }),
      }),
    );
    expect(response.status).toBe(401);
    expect(fake.state.releases).toEqual([]);
  });

  it("logt tool, uitkomst en geen release-inhoud (ook geen gate of SHA)", async () => {
    await tool("save_release", candidate);
    await tool("save_release", { repo: "app-repo", candidate_sha: "kort" });
    const lines = logs.filter((l): l is { tool: string; outcome: string } => typeof l === "object" && l !== null && "tool" in l);
    expect(lines).toEqual([
      { tool: "save_release", issue: null, outcome: "ok" },
      { tool: "save_release", issue: null, outcome: "fout:invoer" },
    ]);
    expect(JSON.stringify(logs)).not.toContain(SHA);
    expect(JSON.stringify(logs)).not.toContain("pre-promotion");
  });
});
