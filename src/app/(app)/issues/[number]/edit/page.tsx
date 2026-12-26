import Link from "next/link";
import { notFound } from "next/navigation";
import { IssueForm } from "@/components/IssueForm";
import { requireMember } from "@/lib/auth/session";
import { updateIssue } from "@/lib/issues/actions";
import { formatIssueId } from "@/lib/issue-id";
import { getIssue, listLabels } from "@/lib/issues/queries";
import { isFormError, parseIssueParam } from "@/lib/issues/validation";

export const metadata = { title: "Bewerken · ticket-system" };

type Props = {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function EditIssuePage({ params, searchParams }: Props) {
  const { supabase } = await requireMember();
  const number = parseIssueParam((await params).number);
  if (number === null) notFound();

  const [issue, labels, { fout }] = await Promise.all([getIssue(supabase, number), listLabels(supabase), searchParams]);
  if (!issue) notFound();

  return (
    <>
      <nav className="crumbs" aria-label="Kruimelpad">
        <Link href="/">Issues</Link>
        <span aria-hidden="true">/</span>
        <Link href={`/issues/${number}`}>{formatIssueId(number)}</Link>
      </nav>
      <h1>{formatIssueId(number)} bewerken</h1>
      <IssueForm
        action={updateIssue}
        number={number}
        defaults={{
          title: issue.title,
          description: issue.description,
          status: issue.status,
          priority: issue.priority,
          waitingOn: issue.waitingOn,
          followUpOn: issue.followUpOn,
          labelIds: issue.labels.map((label) => label.id),
        }}
        labels={labels}
        error={isFormError(fout) ? fout : undefined}
        submitLabel="Wijzigingen opslaan"
      />
    </>
  );
}
