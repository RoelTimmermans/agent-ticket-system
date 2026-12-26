import Link from "next/link";
import { EMPTY_ISSUE, IssueForm } from "@/components/IssueForm";
import { requireMember } from "@/lib/auth/session";
import { createIssue } from "@/lib/issues/actions";
import { listLabels } from "@/lib/issues/queries";
import { isFormError } from "@/lib/issues/validation";

export const metadata = { title: "Nieuw issue · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function NewIssuePage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase } = await requireMember();
  const { fout } = await searchParams;
  const labels = await listLabels(supabase);

  return (
    <>
      <nav className="crumbs" aria-label="Kruimelpad">
        <Link href="/">Issues</Link>
      </nav>
      <h1>Nieuw issue</h1>
      <IssueForm
        action={createIssue}
        defaults={EMPTY_ISSUE}
        labels={labels}
        error={isFormError(fout) ? fout : undefined}
        submitLabel="Issue aanmaken"
      />
    </>
  );
}
