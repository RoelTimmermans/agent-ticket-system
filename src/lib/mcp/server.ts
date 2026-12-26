import type { AuthInfo, CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { formatIssueId } from "@/lib/issue-id";
import { todayInAmsterdam } from "@/lib/issues/dates";
import { RELATION_KINDS } from "@/lib/issues/relations";
import { COMMENT_MAX, DESCRIPTION_MAX, TITLE_MAX, WAITING_ON_MAX } from "@/lib/issues/validation";
import { REPO_PATTERN } from "@/lib/releases/constants";
import { Constants } from "@/lib/supabase/database.types";
import {
  ToolError,
  getIssueTool,
  getReleaseTool,
  listIssuesTool,
  listLabelsTool,
  listReleasesTool,
  saveCommentTool,
  saveIssueTool,
  saveReleaseTool,
  type ToolContext,
  type ToolOutcome,
  type TrackerClient,
} from "./tools";

// De tools van de MCP-server: schema's, beschrijvingen en één omhulsel dat de client met
// het token van de gebruiker maakt, het resultaat als JSON teruggeeft en één logregel
// schrijft. Die logregel bevat alleen de tool, het issuenummer en de uitkomst: nooit
// titels, beschrijvingen of opmerkingen, ook niet in een foutmelding.

export interface ToolDeps {
  /** Een Supabase-client met het token van de aanroeper. */
  connect: (auth: AuthInfo) => TrackerClient;
  /** De origin van de app (voor links), per verzoek. */
  origin: (auth: AuthInfo) => string;
  /** Vandaag in Amsterdam (YYYY-MM-DD); alleen te overschrijven in tests. */
  today?: () => string;
  log?: (entry: { tool: string; issue: string | null; outcome: string }) => void;
}

const defaultLog: NonNullable<ToolDeps["log"]> = (entry) => console.info("[mcp]", JSON.stringify(entry));

const issueRef = z.string().min(1).max(40).describe('Issue-id, bijvoorbeeld "TKT-512" (of alleen "512").');
const STATUSES = Constants.public.Enums.issue_status;
const status = z.enum(STATUSES);
const RELEASE_STATUSES = Constants.public.Enums.release_status;
const releaseStatus = z.enum(RELEASE_STATUSES);
const releaseRepo = z.string().regex(REPO_PATTERN, "Een repo-naam: 1 tot 100 tekens (letters, cijfers, punt, streepje, underscore).");
const uuid = z.string().uuid().describe("Het id (uuid) van een release, zoals list_releases het geeft.");
const sha = z.string().max(64).describe("Een commit-SHA of het begin ervan (minstens 7 hexadecimale tekens).");
const priority = z.number().int().min(0).max(4).describe("0 geen, 1 urgent, 2 hoog, 3 gemiddeld, 4 laag.");
const labelNames = z.array(z.string().min(1).max(80)).max(50);
const relation = z.object({
  type: z
    .enum(RELATION_KINDS)
    .describe(
      "Vanuit dit issue gezien: blocks (dit blokkeert het andere), blocked_by, related, duplicate_of (dit is een duplicaat van het andere), duplicated_by.",
    ),
  issue: issueRef,
});
const patchOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace"), find: z.string().min(1), replace: z.string() }),
  z.object({ op: z.literal("insert_before"), anchor: z.string().min(1), text: z.string() }),
  z.object({ op: z.literal("insert_after"), anchor: z.string().min(1), text: z.string() }),
  z.object({ op: z.literal("append"), text: z.string() }),
  z.object({ op: z.literal("prepend"), text: z.string() }),
]);

const json = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

export function registerTools(server: McpServer, deps: ToolDeps) {
  const log = deps.log ?? defaultLog;

  async function run<T>(
    tool: string,
    ctx: ServerContext,
    fn: (db: TrackerClient, toolCtx: ToolContext) => Promise<ToolOutcome<T>>,
    issueHint: number | null = null,
  ): Promise<CallToolResult> {
    const auth = ctx.http?.authInfo;
    if (!auth) {
      log({ tool, issue: null, outcome: "fout:geen_token" });
      return { isError: true, content: [{ type: "text", text: "Niet ingelogd." }] };
    }
    try {
      const outcome = await fn(deps.connect(auth), {
        origin: deps.origin(auth),
        userId: typeof auth.extra?.userId === "string" ? auth.extra.userId : "",
        today: deps.today?.() ?? todayInAmsterdam(),
      });
      log({ tool, issue: outcome.issue ? formatIssueId(outcome.issue) : null, outcome: "ok" });
      return json(outcome.result);
    } catch (error) {
      const issue = issueHint ? formatIssueId(issueHint) : null;
      if (error instanceof ToolError) {
        log({ tool, issue, outcome: `fout:${error.code}` });
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
      log({ tool, issue, outcome: `fout:intern:${error instanceof Error ? error.name : "onbekend"}` });
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Er ging iets mis bij het verwerken. Bij een wijziging: controleer met get_issue of die is opgeslagen.",
          },
        ],
      };
    }
  }

  // Het nummer voor het log als de tool faalt vóór hij het zelf teruggeeft.
  const hint = (ref: string | undefined) => {
    const match = ref ? /^(?:tkt-)?(\d{1,15})$/i.exec(ref.trim()) : null;
    return match ? Number(match[1]) : null;
  };

  server.registerTool(
    "get_issue",
    {
      title: "Issue ophalen",
      description:
        "Haalt één issue op met alle velden, labels, relaties (met titel en status van het andere issue) en alle opmerkingen.",
      inputSchema: z.object({ id: issueRef }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) => run("get_issue", ctx, (db, c) => getIssueTool(db, args, c), hint(args.id)),
  );

  server.registerTool(
    "list_issues",
    {
      title: "Issues zoeken",
      description:
        "Lijst van issues, laatst gewijzigd eerst. Filters: status (of 'open' voor alles wat nog niet done of canceled is: backlog, todo, in_progress, waiting en merged), label (naam), prioriteit, assignee ('me', 'none' of de naam of het e-mailadres van een lid), parent (de sub-tickets van een hoofdticket, bijvoorbeeld TKT-248), follow_up_due (true: wachtende issues waarvan de opvolgdatum vandaag of eerder is, dus 'wat moet vandaag opgevolgd worden'), en query: letterlijke tekst in titel of beschrijving, hoofdletterongevoelig. Geeft nextCursor terug als er meer is; geef die mee als cursor voor de volgende pagina.",
      inputSchema: z.object({
        status: z.enum([...STATUSES, "open"]).optional(),
        label: z.string().min(1).max(80).optional().describe("Labelnaam, zie list_labels."),
        priority: priority.optional(),
        assignee: z.string().min(1).max(320).optional().describe('"me", "none", of de naam of het e-mailadres van een lid.'),
        parent: issueRef.optional().describe("Hoofdticket: toont alleen zijn sub-tickets."),
        follow_up_due: z.boolean().optional().describe("true: alleen wachtende issues met opvolgdatum vandaag of eerder."),
        query: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        cursor: z.string().max(200).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) =>
      run("list_issues", ctx, (db, c) => listIssuesTool(db, args, c)),
  );

  server.registerTool(
    "save_issue",
    {
      title: "Issue aanmaken of wijzigen",
      description: [
        "Zonder id: maakt een nieuw issue (title verplicht; het nummer wordt toegekend). Met id: wijzigt dat issue; alleen de meegegeven velden veranderen.",
        "Alles in één aanroep wordt samen opgeslagen of helemaal niet (atomair).",
        "description vervangt de hele beschrijving. description_patch wijzigt een deel, met operaties in volgorde: replace (find -> replace), insert_before/insert_after (anchor + text), append en prepend (text, letterlijk, zonder witregel ertussen). Elke find en anchor moet precies één keer voorkomen in de tekst op dat moment; zo niet, dan wordt er niets opgeslagen en zegt de fout welke operatie faalde.",
        "labels: set vervangt alle labels, of add/remove. Labelnamen zoals in list_labels.",
        "relations: add/remove met type en issue.",
        "status waiting ('Wacht') vraagt waiting_on (waarop gewacht wordt) en follow_up_on (opvolgdatum, YYYY-MM-DD); zet je de status terug naar iets anders, dan worden beide leeg. Status merged betekent op main, nog niet live; done betekent live en geverifieerd.",
        "parent: het hoofdticket (TKT-12), of null om het weg te halen. assignee: de naam of het e-mailadres van een lid, 'me', of null om de eigenaar weg te halen.",
        "Geeft het issue na opslaan terug, plus notes (bijvoorbeeld een label dat er al op stond).",
      ].join("\n"),
      inputSchema: z.object({
        id: issueRef.optional().describe("Leeg voor een nieuw issue."),
        title: z.string().min(1).max(TITLE_MAX).optional(),
        description: z.string().max(DESCRIPTION_MAX).optional().describe("Markdown; vervangt de hele beschrijving."),
        description_patch: z.array(patchOp).min(1).max(50).optional(),
        status: status.optional(),
        priority: priority.optional(),
        waiting_on: z.string().min(1).max(WAITING_ON_MAX).optional().describe('Waarop gewacht wordt, bijvoorbeeld "Supabase support". Alleen bij status waiting.'),
        follow_up_on: z.string().max(10).optional().describe("Opvolgdatum, YYYY-MM-DD. Alleen bij status waiting."),
        parent: z.string().max(40).nullable().optional().describe("Hoofdticket, bijvoorbeeld TKT-12; null (of leeg) haalt het weg."),
        assignee: z.string().max(320).nullable().optional().describe("Eigenaar: naam of e-mailadres van een lid, of 'me'; null haalt hem weg."),
        labels: z
          .object({ set: labelNames.optional(), add: labelNames.optional(), remove: labelNames.optional() })
          .optional(),
        relations: z
          .object({ add: z.array(relation).max(50).optional(), remove: z.array(relation).max(50).optional() })
          .optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args, ctx) =>
      run("save_issue", ctx, (db, c) => saveIssueTool(db, args, c), hint(args.id)),
  );

  server.registerTool(
    "save_comment",
    {
      title: "Opmerking plaatsen",
      description: "Plaatst een opmerking (Markdown) bij een issue, op naam van het gekoppelde account.",
      inputSchema: z.object({ issue: issueRef, body: z.string().min(1).max(COMMENT_MAX) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args, ctx) => run("save_comment", ctx, (db) => saveCommentTool(db, args), hint(args.issue)),
  );

  server.registerTool(
    "list_releases",
    {
      title: "Releases zoeken",
      description:
        "Lijst van releases (kandidaten), nieuwste eerst, elk met repo, kandidaat-SHA, status (kandidaat, wacht_op_gate, gepromoveerd, geverifieerd, vervangen), gate, live-SHA en tickets. Filters: status, repo, en issue (alleen releases waar dat ticket in zit).",
      inputSchema: z.object({ status: releaseStatus.optional(), repo: releaseRepo.optional(), issue: issueRef.optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) => run("list_releases", ctx, (db, c) => listReleasesTool(db, args, c), hint(args.issue)),
  );

  server.registerTool(
    "get_release",
    {
      title: "Release ophalen",
      description:
        "Haalt één release op met al zijn velden en tickets. Geef id (uuid uit list_releases) of sha (de kandidaat-SHA of minstens 7 tekens ervan, eventueel met repo).",
      inputSchema: z.object({ id: uuid.optional(), sha: sha.optional(), repo: releaseRepo.optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, ctx) => run("get_release", ctx, (db, c) => getReleaseTool(db, args, c)),
  );

  server.registerTool(
    "save_release",
    {
      title: "Release vastleggen of wijzigen",
      description: [
        "Zonder id: legt een nieuwe release vast (repo en candidate_sha verplicht; de volledige 40-tekens commit-SHA). Bestaat die kandidaat al voor die repo, dan wordt hij gewijzigd in plaats van dubbel aangemaakt. Met id: wijzigt die release; alleen de meegegeven velden veranderen.",
        "status: kandidaat, wacht_op_gate (vraagt een gate), gepromoveerd, geverifieerd of vervangen. gate: vrije tekst, waarop de release wacht. live_sha: wat na promotie live bleek.",
        "issues: set vervangt alle gekoppelde tickets, of add/remove. Alles in één aanroep wordt samen opgeslagen of helemaal niet.",
        "Bij status geverifieerd geeft het antwoord een voorstel (proposal) om de gekoppelde tickets op done te zetten; dat gebeurt nooit vanzelf. Bevestig met close_issues: true (alleen bij status geverifieerd).",
        "Geeft de release na opslaan terug, plus notes.",
      ].join("\n"),
      inputSchema: z.object({
        id: uuid.optional().describe("Leeg voor een nieuwe release."),
        repo: releaseRepo.optional(),
        candidate_sha: z.string().max(64).optional().describe("De volledige commit-SHA van de kandidaat (40 hexadecimale tekens)."),
        status: releaseStatus.optional(),
        gate: z.string().max(2000).optional(),
        live_sha: z.string().max(64).optional().describe("De volledige commit-SHA die na promotie live bleek (40 hexadecimale tekens)."),
        notes: z.string().max(DESCRIPTION_MAX).optional().describe("Markdown."),
        issues: z
          .object({
            set: z.array(issueRef).max(200).optional(),
            add: z.array(issueRef).max(200).optional(),
            remove: z.array(issueRef).max(200).optional(),
          })
          .optional(),
        close_issues: z.boolean().optional().describe("Bevestiging: zet de nog niet afgeronde tickets van deze geverifieerde release op done."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args, ctx) => run("save_release", ctx, (db, c) => saveReleaseTool(db, args, c)),
  );

  server.registerTool(
    "list_labels",
    {
      title: "Labels",
      description: "Alle labels met kleur en omschrijving, op naam gesorteerd.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (ctx) => run("list_labels", ctx, (db) => listLabelsTool(db)),
  );
}
