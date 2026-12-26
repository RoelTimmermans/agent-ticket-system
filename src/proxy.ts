import { NextResponse, type NextRequest } from "next/server";
import { decideAccess, isPublicPath } from "@/lib/auth/access";
import { updateSession } from "@/lib/supabase/proxy";

/**
 * Optimistische poort: stuurt wie niet (volledig) is ingelogd naar de juiste stap.
 * De echte controle zit in elke pagina en Server Action (`requireMember`) en in RLS.
 */
export async function proxy(request: NextRequest) {
  // De MCP-server en de OAuth-metadata gebruiken geen sessie-cookie maar een eigen
  // controle (bearer-token, of niets omdat het openbaar is): geen sessie verversen,
  // geen doorverwijzing naar /login.
  if (isPublicPath(request.nextUrl.pathname)) return NextResponse.next();

  const { response, state } = await updateSession(request);
  const decision = decideAccess(request.nextUrl.pathname, request.nextUrl.search, state);

  if (decision.action === "allow") return response;

  const redirect = NextResponse.redirect(new URL(decision.to, request.url));
  // Een ververste sessie en de bijbehorende no-store-headers moeten mee, ook bij een redirect.
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  for (const header of ["cache-control", "expires", "pragma"]) {
    const value = response.headers.get(header);
    if (value) redirect.headers.set(header, value);
  }
  return redirect;
}

export const config = {
  matcher: [
    // Alles behalve statische bestanden. Pagina's, Server Actions en route handlers vallen eronder.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
