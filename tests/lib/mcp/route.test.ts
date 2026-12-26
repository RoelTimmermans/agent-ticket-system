import { createLocalJWKSet } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "@/lib/mcp/rate-limit";
import { createMcpRoute, type McpRouteDeps } from "@/lib/mcp/route";
import { createFakePostgrest } from "../../helpers/fake-postgrest";
import {
  CLIENT_ID,
  ISSUER,
  USER_ID,
  oauthClaims,
  sessionClaims,
  sign,
  testKeys,
  type TestKeys,
} from "../../helpers/supabase-jwt";

// /mcp als geheel: echte JWT's (ES256, de claims van Supabase), de echte MCP-server en
// de echte supabase-js-client, tegen een nagemaakte PostgREST in de echte vorm
// (tests/helpers/fake-postgrest.ts). Per tool: werkt met het token van een lid, 401
// zonder token, geweigerd voor een ingelogd niet-lid; en de patch is atomair.

const ORIGIN = "https://tracker.example.com";
const SUPABASE_URL = "https://exampleref.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_test";
const OTHER_USER = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const OTHER_CLIENT = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const LABEL_BUG = "aaaaaaaa-0000-4000-8000-000000000001";
const LABEL_FEATURE = "aaaaaaaa-0000-4000-8000-000000000002";

const SECRET_TITLE = "Geheime titel die nooit in een log mag";
const SECRET_BODY = "Geheime opmerking die nooit in een log mag";

let keys: TestKeys;
let fake: ReturnType<typeof createFakePostgrest>;
let logs: unknown[];
let consoleOutput: string[];

beforeAll(async () => {
  keys = await testKeys();
});

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLISHABLE_KEY);
  fake = createFakePostgrest({
    members: [
      { user_id: USER_ID, display_name: "Claude (connector)" },
      { user_id: OTHER_USER, display_name: "Alice" },
    ],
    grants: [[USER_ID, CLIENT_ID]],
    issues: [
      { number: 1, title: SECRET_TITLE, description: "# Doel\n\n- stap 1\n- stap 2\n", status: "todo", priority: 2, created_by: OTHER_USER },
      { number: 2, title: "Tweede", description: "zoekwoord staat hier", status: "done" },
      { number: 3, title: "Derde met Zoekwoord", status: "backlog", priority: 1 },
    ],
    labels: [
      { id: LABEL_BUG, name: "Bug", color: "#ff0000" },
      { id: LABEL_FEATURE, name: "Feature", color: "#00ff00", description: "Iets nieuws" },
    ],
    issue_labels: [{ issue_number: 1, label_id: LABEL_BUG }],
    relations: [{ from_issue: 1, to_issue: 2, type: "blocks" }],
    comments: [{ issue_number: 1, author_id: OTHER_USER, body: SECRET_BODY }],
  });
  logs = [];
  consoleOutput = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function route(overrides: Partial<McpRouteDeps> = {}) {
  return createMcpRoute({
    keys: () => createLocalJWKSet(keys.jwks),
    issuer: () => ISSUER,
    fetch: fake.fetch,
    limiter: createRateLimiter({ limit: 1000, windowMs: 60_000 }),
    log: (entry) => logs.push(entry),
    toolLog: (entry) => logs.push(entry),
    ...overrides,
  });
}

const connectorToken = (overrides: Record<string, unknown> = {}) => sign(keys, oauthClaims(overrides));

let nextId = 1;
async function rpc(
  handler: (r: Request) => Promise<Response>,
  token: string | null,
  method: string,
  params?: unknown,
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
    "x-forwarded-host": "tracker.example.com",
    "x-forwarded-proto": "https",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await handler(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, ...(params ? { params } : {}) }),
    }),
  );
  const text = await response.text();
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .join("");
  const body = data ? JSON.parse(data) : text ? JSON.parse(text) : null;
  return { response, body };
}

async function tool(handler: (r: Request) => Promise<Response>, token: string, name: string, args: unknown = {}) {
  const { response, body } = await rpc(handler, token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const result = body.result as { isError?: boolean; content: { type: string; text: string }[] };
  const text = result.content[0]!.text;
  return { isError: result.isError === true, text, json: result.isError ? null : JSON.parse(text) };
}

const TOOL_CALLS: [string, unknown][] = [
  ["get_issue", { id: "TKT-1" }],
  ["list_issues", {}],
  ["save_issue", { id: "TKT-1", status: "done" }],
  ["save_comment", { issue: "TKT-1", body: "hallo" }],
  ["list_labels", {}],
];

describe("/mcp: toegang", () => {
  it.each(TOOL_CALLS)("%s zonder token: 401 met WWW-Authenticate naar de metadata, geen databaseverzoek", async (name, args) => {
    const { response, body } = await rpc(route(), null, "tools/call", { name, arguments: args });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(body).toEqual({ error: "unauthorized", error_description: "Authorization required" });
    expect(fake.requests).toHaveLength(0);
  });

  it.each(TOOL_CALLS)("%s door een ingelogd niet-lid: 401 invalid_token, de tool draait niet", async (name, args) => {
    const token = await connectorToken({ sub: "6c5b4a39-2817-4f6e-9d8c-7b6a59483726" });
    const { response } = await rpc(route(), token, "tools/call", { name, arguments: args });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", error_description="Access revoked or account not allowed", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    // Alleen de toegangsvraag ging naar de database, met het token van de aanroeper.
    expect(fake.requests.map((r) => r.path)).toEqual(["/rest/v1/members"]);
  });

  it("alleen het wachtwoord (OAuth-token, maar geen grant): 401", async () => {
    fake.state.grants.clear();
    const { response } = await rpc(route(), await connectorToken(), "tools/call", { name: "list_labels", arguments: {} });
    expect(response.status).toBe(401);
  });

  it("een token van een andere client_id: 401", async () => {
    const { response } = await rpc(route(), await connectorToken({ client_id: OTHER_CLIENT }), "tools/call", {
      name: "list_labels",
      arguments: {},
    });
    expect(response.status).toBe(401);
  });

  it("een ingetrokken grant is meteen dicht, ook voor een token dat net nog werkte", async () => {
    const handler = route();
    const token = await connectorToken();
    expect((await tool(handler, token, "get_issue", { id: "TKT-1" })).isError).toBe(false);
    fake.state.grants.delete(`${USER_ID}:${CLIENT_ID}`);
    const { response } = await rpc(handler, token, "tools/call", { name: "get_issue", arguments: { id: "TKT-1" } });
    expect(response.status).toBe(401);
  });

  it("een browsersessie (aal2, geen client_id) is geen connectortoken: 401", async () => {
    const { response } = await rpc(route(), await sign(keys, sessionClaims()), "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error_description="Not a connector token (no client_id)"');
  });

  it("verlopen, verkeerd getekend of van een andere issuer: 401 invalid_token", async () => {
    const other = await testKeys("99999999-2222-4333-8444-555555555555");
    for (const token of [
      await connectorToken({ exp: Math.floor(Date.now() / 1000) - 60 }),
      await sign(other, oauthClaims()),
      await connectorToken({ iss: "https://evil.example/auth/v1" }),
      "geen.jwt.token",
    ]) {
      const { response } = await rpc(route(), token, "tools/list");
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    }
    expect(fake.requests).toHaveLength(0);
  });

  it("stuurt Supabase het token van de gebruiker en de publishable key, niets anders", async () => {
    const token = await connectorToken();
    const handler = route();
    await tool(handler, token, "get_issue", { id: "TKT-1" });
    await tool(handler, token, "save_issue", { id: "TKT-1", status: "in_progress" });
    expect(fake.requests.length).toBeGreaterThan(3);
    for (const request of fake.requests) {
      expect(request.authorization).toBe(`Bearer ${token}`);
      expect(request.apikey).toBe(PUBLISHABLE_KEY);
    }
  });

  it("limiet per token: daarna 429 met Retry-After, en een nieuwe sessie heeft een eigen teller", async () => {
    let t = 0;
    const handler = route({ limiter: createRateLimiter({ limit: 2, windowMs: 60_000, now: () => t }) });
    const token = await connectorToken();
    expect((await rpc(handler, token, "tools/list")).response.status).toBe(200);
    t += 1_000;
    expect((await rpc(handler, token, "tools/list")).response.status).toBe(200);
    const limited = await rpc(handler, token, "tools/list");
    expect(limited.response.status).toBe(429);
    expect(limited.response.headers.get("retry-after")).toBe("59"); // het oudste verzoek (t=0) valt over 59 s af
    // Een ververst token van dezelfde sessie telt mee; een andere sessie niet.
    expect((await rpc(handler, await connectorToken({ iat: Math.floor(Date.now() / 1000) + 1 }), "tools/list")).response.status).toBe(429);
    const otherSession = await connectorToken({ session_id: "7d6c5b4a-3928-4f17-8e6d-5c4b3a291807" });
    expect((await rpc(handler, otherSession, "tools/list")).response.status).toBe(200);
  });

  it("geeft 503 als de database de toegangsvraag niet kan beantwoorden (geen 401: dat zou de koppeling verbreken)", async () => {
    // Zo antwoordt PostgREST bij een interne fout; postgrest-js probeert dat niet opnieuw.
    const failing: typeof fetch = async () =>
      Response.json({ code: "XX000", details: null, hint: null, message: "internal error" }, { status: 500 });
    const { response, body } = await rpc(route({ fetch: failing }), await connectorToken(), "tools/list");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(body.error).toBe("temporarily_unavailable");
    expect(logs).toContainEqual({ http: 503, reason: "db_XX000" });
  });

  it("noemt alle acht tools: de vijf bestaande ongewijzigd, plus de drie voor releases", async () => {
    const { body } = await rpc(route(), await connectorToken(), "tools/list");
    expect(body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "get_issue",
      "get_release",
      "list_issues",
      "list_labels",
      "list_releases",
      "save_comment",
      "save_issue",
      "save_release",
    ]);
  });

  it("de bestaande tools houden hun verplichte velden: alleen optionele velden zijn erbij gekomen", async () => {
    const { body } = await rpc(route(), await connectorToken(), "tools/list");
    const byName = Object.fromEntries(
      body.result.tools.map((t: { name: string; inputSchema: { required?: string[]; properties: object } }) => [t.name, t.inputSchema]),
    );
    expect(byName.get_issue.required).toEqual(["id"]);
    expect(byName.save_comment.required).toEqual(["issue", "body"]);
    expect(byName.list_issues.required ?? []).toEqual([]);
    expect(byName.save_issue.required ?? []).toEqual([]);
    // De oude velden bestaan nog, met dezelfde namen.
    expect(Object.keys(byName.list_issues.properties)).toEqual(
      expect.arrayContaining(["status", "label", "priority", "query", "limit", "cursor"]),
    );
    expect(Object.keys(byName.save_issue.properties)).toEqual(
      expect.arrayContaining(["id", "title", "description", "description_patch", "status", "priority", "labels", "relations"]),
    );
  });
});

describe("/mcp: tools met het token van een lid", () => {
  it("get_issue: alle velden, labels, relaties en opmerkingen", async () => {
    const { json } = await tool(route(), await connectorToken(), "get_issue", { id: "tkt-1" });
    expect(json).toMatchObject({
      id: "TKT-1",
      url: `${ORIGIN}/issues/1`,
      title: SECRET_TITLE,
      status: "todo",
      priority: 2,
      priorityLabel: "Hoog",
      labels: ["Bug"],
      createdBy: "Alice",
      description: "# Doel\n\n- stap 1\n- stap 2\n",
      relations: [{ type: "blocks", issue: "TKT-2", title: "Tweede", status: "done" }],
      comments: [{ author: "Alice", body: SECRET_BODY }],
    });
  });

  it("get_issue: een onbekend nummer en een ongeldige id geven een duidelijke fout", async () => {
    const handler = route();
    const token = await connectorToken();
    expect(await tool(handler, token, "get_issue", { id: "TKT-999" })).toMatchObject({
      isError: true,
      text: "TKT-999 bestaat niet, of dit account mag het niet zien.",
    });
    expect(await tool(handler, token, "get_issue", { id: "PROJ-1" })).toMatchObject({
      isError: true,
      text: '"PROJ-1" is geen issuenummer; gebruik bijvoorbeeld TKT-12.',
    });
  });

  it("list_issues: filters, zoeken en de cursor", async () => {
    const handler = route();
    const token = await connectorToken();
    const all = await tool(handler, token, "list_issues", {});
    expect(all.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-3", "TKT-2", "TKT-1"]);
    expect(all.json.nextCursor).toBeNull();

    const open = await tool(handler, token, "list_issues", { status: "open" });
    expect(open.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-3", "TKT-1"]);

    const found = await tool(handler, token, "list_issues", { query: "ZOEKWOORD" });
    expect(found.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-3", "TKT-2"]);

    const bugs = await tool(handler, token, "list_issues", { label: "bug" });
    expect(bugs.json.issues).toEqual([
      {
        id: "TKT-1",
        title: SECRET_TITLE,
        status: "todo",
        priority: 2,
        labels: ["Bug"],
        assignee: null,
        parent: null,
        waitingOn: null,
        followUpOn: null,
        updatedAt: expect.any(String),
      },
    ]);

    const urgent = await tool(handler, token, "list_issues", { priority: 1 });
    expect(urgent.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-3"]);

    const page1 = await tool(handler, token, "list_issues", { limit: 2 });
    expect(page1.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-3", "TKT-2"]);
    const page2 = await tool(handler, token, "list_issues", { limit: 2, cursor: page1.json.nextCursor });
    expect(page2.json.issues.map((i: { id: string }) => i.id)).toEqual(["TKT-1"]);
    expect(page2.json.nextCursor).toBeNull();
  });

  it("list_issues: een onbekend label of een kapotte cursor is een fout, geen lege lijst", async () => {
    const handler = route();
    const token = await connectorToken();
    expect(await tool(handler, token, "list_issues", { label: "Bestaat niet" })).toMatchObject({
      isError: true,
      text: 'Onbekende labels: "Bestaat niet". Gebruik list_labels voor de bestaande namen.',
    });
    expect((await tool(handler, token, "list_issues", { cursor: "kapot" })).isError).toBe(true);
  });

  it("list_labels: op naam, met kleur en omschrijving", async () => {
    const { json } = await tool(route(), await connectorToken(), "list_labels");
    expect(json).toEqual({
      labels: [
        { name: "Bug", color: "#ff0000", description: null },
        { name: "Feature", color: "#00ff00", description: "Iets nieuws" },
      ],
    });
  });

  it("save_comment: op naam van het account, en een onbekend issue is een fout", async () => {
    const handler = route();
    const token = await connectorToken();
    const { json } = await tool(handler, token, "save_comment", { issue: "TKT-2", body: "Via de connector." });
    expect(json).toMatchObject({ issue: "TKT-2", id: expect.any(String), createdAt: expect.any(String) });
    expect(fake.state.comments.at(-1)).toMatchObject({ issue_number: 2, author_id: USER_ID, body: "Via de connector." });

    expect(await tool(handler, token, "save_comment", { issue: "TKT-999", body: "x" })).toMatchObject({
      isError: true,
      text: "TKT-999 bestaat niet, of dit account mag het niet zien.",
    });
    expect((await tool(handler, token, "save_comment", { issue: "TKT-2", body: "   " })).isError).toBe(true);
  });

  it("save_issue: een nieuw issue krijgt het volgende nummer, met labels en relaties", async () => {
    const { json } = await tool(route(), await connectorToken(), "save_issue", {
      title: "  Nieuw via Claude  ",
      description: "Tekst",
      status: "todo",
      priority: 3,
      labels: { add: ["feature"] },
      relations: { add: [{ type: "blocked_by", issue: "TKT-3" }] },
    });
    expect(json.notes).toEqual([]);
    expect(json.issue).toMatchObject({
      id: "TKT-4",
      title: "Nieuw via Claude",
      description: "Tekst",
      status: "todo",
      priority: 3,
      labels: ["Feature"],
      relations: [{ type: "blocked_by", issue: "TKT-3" }],
    });
    expect(fake.state.issues.at(-1)).toMatchObject({ number: 4, created_by: USER_ID });
  });

  it("save_issue: status op Done, labels en relaties wijzigen, met notes over wat al zo was", async () => {
    // Een naam die geen label is, is een fout (geen note), en dan wordt er niets opgeslagen.
    expect(
      await tool(route(), await connectorToken(), "save_issue", {
        id: "TKT-1",
        status: "done",
        labels: { remove: ["Bestaat-niet"] },
      }),
    ).toMatchObject({ isError: true });
    expect(fake.state.issues.find((i) => i.number === 1)!.status).toBe("todo");

    const result = await tool(route(), await connectorToken(), "save_issue", {
      id: "TKT-1",
      status: "done",
      labels: { add: ["Feature", "Bug"] },
      relations: { add: [{ type: "related", issue: "TKT-3" }], remove: [{ type: "blocks", issue: "TKT-2" }, { type: "duplicate_of", issue: "TKT-3" }] },
    });
    expect(result.json.issue).toMatchObject({
      id: "TKT-1",
      status: "done",
      completedAt: expect.any(String),
      labels: expect.arrayContaining(["Bug", "Feature"]),
      relations: [{ type: "related", issue: "TKT-3" }],
    });
    expect(result.json.notes).toEqual(['Label "Bug" stond er al op.', 'Relatie "duplicate_of TKT-3" bestond niet.']);
  });

  it("save_issue: een onbekend label of issue in een relatie weigert alles vooraf", async () => {
    const handler = route();
    const token = await connectorToken();
    const before = structuredClone(fake.state.issues);
    expect(
      await tool(handler, token, "save_issue", { id: "TKT-1", status: "done", labels: { add: ["Nope"] } }),
    ).toMatchObject({ isError: true, text: 'Onbekende labels: "Nope". Gebruik list_labels voor de bestaande namen.' });
    expect(
      await tool(handler, token, "save_issue", { id: "TKT-1", status: "done", relations: { add: [{ type: "blocks", issue: "TKT-77" }] } }),
    ).toMatchObject({ isError: true, text: "Bestaat niet (of niet zichtbaar): TKT-77. Er is niets opgeslagen." });
    expect(
      await tool(handler, token, "save_issue", { id: "TKT-1", relations: { add: [{ type: "blocks", issue: "TKT-1" }] } }),
    ).toMatchObject({ isError: true, text: "TKT-1 kan geen relatie met zichzelf hebben." });
    expect(fake.state.issues).toEqual(before);
    expect(fake.requests.some((r) => r.path === "/rest/v1/rpc/save_issue_v2")).toBe(false);
  });

  it("save_issue: description_patch past toe en stuurt de gelezen updated_at mee", async () => {
    const { json } = await tool(route(), await connectorToken(), "save_issue", {
      id: "TKT-1",
      description_patch: [
        { op: "replace", find: "# Doel", replace: "# Doel (bijgewerkt)" },
        { op: "insert_after", anchor: "- stap 2\n", text: "- stap 3\n" },
        { op: "append", text: "\nKlaar." },
      ],
    });
    expect(json.issue.description).toBe("# Doel (bijgewerkt)\n\n- stap 1\n- stap 2\n- stap 3\n\nKlaar.");
    const call = fake.requests.find((r) => r.path === "/rest/v1/rpc/save_issue_v2")!;
    expect(call.body).toMatchObject({ p_number: 1, p_expected_updated_at: expect.stringMatching(/\+00:00$/) });
  });

  it("save_issue: een patch met een niet-uniek anker slaat NIETS op, ook de andere velden niet", async () => {
    const handler = route();
    const token = await connectorToken();
    const before = structuredClone(fake.state);
    const result = await tool(handler, token, "save_issue", {
      id: "TKT-1",
      title: "Mag niet blijven",
      status: "done",
      labels: { add: ["Feature"] },
      description_patch: [
        { op: "replace", find: "# Doel", replace: "# Ander doel" },
        { op: "insert_after", anchor: "- stap", text: "!" },
      ],
    });
    expect(result).toMatchObject({
      isError: true,
      text: 'Operatie 2 (insert_after): anchor "- stap" komt 2 keer voor; maak het langer zodat het precies één keer voorkomt. Er is niets opgeslagen.',
    });
    expect(fake.requests.some((r) => r.path === "/rest/v1/rpc/save_issue_v2")).toBe(false);
    expect(fake.state.issues).toEqual(before.issues);
    expect(fake.state.issue_labels).toEqual(before.issue_labels);
  });

  it("save_issue: wijzigt iemand anders de beschrijving tussendoor, dan opnieuw lezen en patchen", async () => {
    const handler = route();
    const token = await connectorToken();
    let first = true;
    fake.onBeforeRpc((name) => {
      if (name === "save_issue_v2" && first) {
        first = false;
        fake.touch(1); // iemand anders slaat op tussen ons lezen en schrijven
      }
    });
    const { json } = await tool(handler, token, "save_issue", {
      id: "TKT-1",
      description_patch: [{ op: "append", text: "\nAanvulling." }],
    });
    // Beide wijzigingen staan erin: die van de ander is niet overschreven.
    expect(json.issue.description).toBe("# Doel\n\n- stap 1\n- stap 2\n (door iemand anders)\nAanvulling.");
    expect(fake.requests.filter((r) => r.path === "/rest/v1/rpc/save_issue_v2")).toHaveLength(2);
  });

  it("save_issue: invoerfouten zijn duidelijk", async () => {
    const handler = route();
    const token = await connectorToken();
    const cases: [unknown, string][] = [
      [{}, "Een nieuw issue heeft een titel nodig."],
      [{ id: "TKT-1" }, "Geen wijziging opgegeven voor TKT-1."],
      [{ id: "TKT-1", description: "x", description_patch: [{ op: "append", text: "y" }] }, "Gebruik description (vervangen) of description_patch, niet allebei."],
      [{ id: "TKT-1", labels: { set: ["Bug"], add: ["Feature"] } }, "Gebruik labels.set (vervangen) of labels.add/remove, niet allebei."],
      [{ title: "x", description_patch: [{ op: "append", text: "y" }] }, "description_patch werkt alleen op een bestaand issue; gebruik description."],
      [{ id: "TKT-999", status: "done" }, "TKT-999 bestaat niet, of dit account mag het niet zien."],
      [{ title: "   " }, "Een titel is verplicht en hooguit 500 tekens."],
    ];
    for (const [args, message] of cases) {
      expect(await tool(handler, token, "save_issue", args)).toMatchObject({ isError: true, text: message });
    }
  });
});

describe("/mcp: logging", () => {
  it("logt per tool alleen tool, nummer en uitkomst; nooit inhoud", async () => {
    const handler = route({ log: undefined, toolLog: undefined });
    const token = await connectorToken();
    await tool(handler, token, "get_issue", { id: "TKT-1" });
    await tool(handler, token, "save_comment", { issue: "TKT-1", body: SECRET_BODY });
    await tool(handler, token, "save_issue", { id: "TKT-1", description_patch: [{ op: "replace", find: SECRET_TITLE, replace: "x" }] });
    await tool(handler, token, "list_issues", { query: SECRET_TITLE });
    await rpc(handler, null, "tools/list");

    const lines = consoleOutput.filter((l) => l.startsWith("[mcp]"));
    expect(lines).toEqual([
      '[mcp] {"tool":"get_issue","issue":"TKT-1","outcome":"ok"}',
      '[mcp] {"tool":"save_comment","issue":"TKT-1","outcome":"ok"}',
      '[mcp] {"tool":"save_issue","issue":"TKT-1","outcome":"fout:patch"}',
      '[mcp] {"tool":"list_issues","issue":null,"outcome":"ok"}',
      '[mcp] {"http":401,"reason":"ontbreekt"}',
    ]);
    for (const line of consoleOutput) {
      expect(line).not.toContain(SECRET_TITLE);
      expect(line).not.toContain(SECRET_BODY);
      expect(line).not.toContain("stap 1");
    }
  });
});
