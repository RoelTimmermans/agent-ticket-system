import { Shell } from "@/components/Shell";
import { requireMember } from "@/lib/auth/session";
import { countFollowUpDue, listLabels } from "@/lib/issues/queries";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Een layout wordt bij navigatie niet opnieuw gerenderd, dus dit is geen poort: elke
  // pagina hieronder roept requireMember() zelf aan.
  const { displayName, supabase } = await requireMember();
  // Voor de modal "Nieuw issue", die op elke pagina kan openen.
  const [labels, followUpCount] = await Promise.all([listLabels(supabase), countFollowUpDue(supabase)]);

  return (
    <Shell displayName={displayName} labels={labels} followUpCount={followUpCount}>
      {children}
    </Shell>
  );
}
