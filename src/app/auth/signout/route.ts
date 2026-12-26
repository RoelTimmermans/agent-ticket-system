import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Alleen POST (een GET kan door een plaatje of link worden aangeroepen). De sessie-cookies
// zijn SameSite=Lax, dus een POST vanaf een andere site draagt ze niet mee.
export async function POST() {
  const supabase = await createClient();
  // 'local': alleen dit apparaat. Een telefoon waarop je ook bent ingelogd blijft ingelogd.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) console.error("[uitloggen] mislukt", { status: error.status, code: error.code });

  // Bij een Auth-server die niet antwoordt laat signOut() de cookies staan, en dan zou
  // "uitloggen" stil niets doen. De sessie-cookies (ook de opgeknipte .0/.1-stukken) gaan
  // er daarom altijd af; het token dat blijft hangen bij Supabase verloopt vanzelf.
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (name.startsWith("sb-")) store.delete(name);
  }

  // 303: de browser volgt met een GET, niet met een herhaalde POST. Relatief, zodat de
  // host nooit uit een intern adres wordt afgeleid.
  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
