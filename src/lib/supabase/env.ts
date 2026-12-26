/**
 * De twee publieke variabelen, gelezen op het moment dat ze nodig zijn (niet bij het
 * importeren), zodat `next build` en de tests niet van een ingevulde omgeving afhangen.
 * Het is de publishable key: bedoeld om in de browser te staan, RLS bepaalt wat hij mag.
 * Een sleutel met meer rechten dan deze hoort in deze app nergens (zie tests/app/geheimen.test.ts).
 */
export function supabaseEnv(): { url: string; publishableKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL en NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ontbreken (zie .env.example).",
    );
  }
  return { url, publishableKey };
}
