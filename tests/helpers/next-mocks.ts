/** Hulpmiddelen om Server Actions buiten Next te draaien. */

export class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}

/** Zoals `redirect()` van Next: gooit, en geeft nooit terug. */
export function redirectMock(url: string): never {
  throw new Redirect(url);
}

/** Draait een actie en geeft de URL terug waarheen hij redirect (of null als hij terugkeert). */
export async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof Redirect) return error.url;
    throw error;
  }
}

export function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(key, v);
  }
  return data;
}

type DbError = { code?: string; message: string };
export interface Call {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
}

/**
 * Een nepversie van de querybuilder van Supabase: legt elke aanroep vast en geeft per
 * `tabel:operatie` het volgende voorbereide antwoord terug. De vorm van het antwoord is die
 * van PostgREST (`{ data, error }`), niet iets handigers.
 */
export function fakeSupabase(responses: Record<string, Array<{ data?: unknown; error?: DbError }>> = {}) {
  const calls: Call[] = [];
  const queues = new Map(Object.entries(responses).map(([key, list]) => [key, [...list]]));

  function builder(table: string) {
    const call: Call = { table, op: "select", filters: [] };
    const chain = {
      select: () => chain,
      insert: (payload: unknown) => ((call.op = "insert"), (call.payload = payload), chain),
      update: (payload: unknown) => ((call.op = "update"), (call.payload = payload), chain),
      delete: () => ((call.op = "delete"), chain),
      eq: (column: string, value: unknown) => (call.filters.push([column, "eq", value]), chain),
      in: (column: string, value: unknown) => (call.filters.push([column, "in", value]), chain),
      single: () => chain,
      maybeSingle: () => chain,
      then: (resolve: (value: { data: unknown; error: DbError | null }) => unknown) => {
        calls.push(call);
        const next = queues.get(`${table}:${call.op}`)?.shift();
        return Promise.resolve({ data: next?.data ?? null, error: next?.error ?? null }).then(resolve);
      },
    };
    return chain;
  }

  return { client: { from: builder }, calls };
}
