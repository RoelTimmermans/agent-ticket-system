/**
 * Wie mag waar komen. Puur en zonder Next of Supabase, zodat de regels die MFA
 * afdwingen volledig te testen zijn.
 *
 * De proxy gebruikt dit voor een snelle, optimistische afweging (redirect naar de
 * juiste stap). Het is NIET de beveiliging: elke pagina en elke Server Action
 * controleert opnieuw (`requireMember`), en RLS in de database weigert alles zonder
 * allowlist en aal2. Next zegt het zelf: een Server Function is een POST naar de
 * route waar hij staat en een matcher die dat pad uitsluit slaat hem over.
 */

export type AuthState = { signedIn: false } | { signedIn: true; aal: "aal1" | "aal2" };

export type AccessDecision = { action: "allow" } | { action: "redirect"; to: string };

export const LOGIN_PATH = "/login";
export const MFA_PATH = "/mfa";
export const SIGNOUT_PATH = "/auth/signout";

/**
 * Paden zonder sessie-cookie, met een eigen controle: de MCP-server (bearer-token van
 * de connector) en de openbare OAuth-metadata. De proxy laat ze ongemoeid; een
 * doorverwijzing naar /login zou de connector juist breken. Daarom ook het pad van
 * RFC 8414: deze host is geen autorisatieserver en antwoordt daar met een 404,
 * niet met een 307 naar /login.
 */
const PUBLIC_PREFIXES = ["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"];

export function isPublicPath(rawPathname: string): boolean {
  const pathname = normalize(rawPathname);
  return PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Paden die nooit een terugkeerplek (`next`) kunnen zijn: dat geeft lussen. */
const NEVER_NEXT = [LOGIN_PATH, MFA_PATH, "/auth", "/geen-toegang"];

/**
 * Een `next`-parameter komt van de gebruiker. Alleen een pad binnen deze site is
 * toegestaan; alles anders (een volledige URL, `//host`, een backslash, een
 * stuurteken) wordt `/`. Dat sluit een open redirect uit.
 */
export function safeNext(raw: string | null | undefined): string {
  if (typeof raw !== "string" || raw === "") return "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (raw.includes("\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "/";
  const path = raw.split(/[?#]/)[0] ?? "/";
  if (NEVER_NEXT.some((p) => path === p || path.startsWith(`${p}/`))) return "/";
  return raw;
}

function withNext(target: string, pathname: string, search: string): string {
  const back = pathname === "/" && search === "" ? null : safeNext(`${pathname}${search}`);
  return back && back !== "/" ? `${target}?next=${encodeURIComponent(back)}` : target;
}

const normalize = (pathname: string) =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

export function decideAccess(rawPathname: string, search: string, state: AuthState): AccessDecision {
  if (isPublicPath(rawPathname)) return { action: "allow" };
  const pathname = normalize(rawPathname);
  const isLogin = pathname === LOGIN_PATH;
  const isMfa = pathname === MFA_PATH;
  const isSignout = pathname === SIGNOUT_PATH;

  if (!state.signedIn) {
    if (isLogin || isSignout) return { action: "allow" };
    return { action: "redirect", to: withNext(LOGIN_PATH, pathname, search) };
  }

  if (state.aal !== "aal2") {
    // Wachtwoord alleen is niet genoeg: de MFA-stap en uitloggen blijven bereikbaar, de rest niet.
    if (isMfa || isSignout) return { action: "allow" };
    const next = isLogin ? new URLSearchParams(search).get("next") : `${pathname}${search}`;
    const safe = safeNext(next);
    return { action: "redirect", to: safe === "/" ? MFA_PATH : `${MFA_PATH}?next=${encodeURIComponent(safe)}` };
  }

  // Volledig ingelogd: de inlog- en MFA-pagina's hebben geen nut meer.
  if (isLogin || isMfa) {
    return { action: "redirect", to: safeNext(new URLSearchParams(search).get("next")) };
  }
  return { action: "allow" };
}
