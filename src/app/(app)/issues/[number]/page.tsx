import Link from "next/link";
import { notFound } from "next/navigation";
import { ConfirmButton } from "@/components/ConfirmButton";
import { InlineSelect } from "@/components/InlineSelect";
import { StatusControl } from "@/components/StatusControl";
import { SubmitButton } from "@/components/SubmitButton";
import { LabelChip } from "@/components/LabelChip";
import { Markdown } from "@/components/Markdown";
import { PriorityIcon, StatusIcon } from "@/components/icons";
import { requireMember } from "@/lib/auth/session";
import {
  addComment,
  addRelation,
  deleteComment,
  removeRelation,
  updateAssignee,
  updateLabels,
  updateParent,
  updatePriority,
  updateStatus,
} from "@/lib/issues/actions";
import { PRIORITIES, PRIORITY_LABEL, STATUS_LABEL, STATUSES } from "@/lib/issues/constants";
import { isOverdue, todayInAmsterdam } from "@/lib/issues/dates";
import { formatDateTime } from "@/lib/issues/format";
import { formatIssueId } from "@/lib/issue-id";
import { epicProgress, getIssue, listLabels, listMembers } from "@/lib/issues/queries";
import { RELEASE_STATUS_LABEL, shortSha } from "@/lib/releases/constants";
import { RELATION_KIND_LABEL, RELATION_KINDS } from "@/lib/issues/relations";
import { FORM_ERRORS, isFormError, parseIssueParam } from "@/lib/issues/validation";

type Props = {
  params: Promise<{ number: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Pick<Props, "params">) {
  const number = parseIssueParam((await params).number);
  return { title: `${number === null ? "Issue" : formatIssueId(number)} · ticket-system` };
}

const initial = (name: string) => (name.trim().charAt(0) || "?").toUpperCase();

export default async function IssuePage({ params, searchParams }: Props) {
  const { supabase, userId } = await requireMember();
  const number = parseIssueParam((await params).number);
  if (number === null) notFound();

  const [issue, allLabels, members, { fout }] = await Promise.all([
    getIssue(supabase, number),
    listLabels(supabase),
    listMembers(supabase),
    searchParams,
  ]);
  if (!issue) notFound();
  const today = todayInAmsterdam();
  const progress = epicProgress(issue.children);
  const error = isFormError(fout) ? fout : undefined;
  // Een fout hoort bij het formulier waar hij vandaan komt, niet bovenaan de pagina.
  const relationError = error === "relatie" || error === "zelf" || error === "dubbel" ? error : undefined;
  const commentError = error === "opmerking" ? error : undefined;
  const parentError = error === "parent" || error === "cyclus" ? error : undefined;
  const statusError = error === "wacht" || error === "datum" ? error : undefined;
  const otherError = error && !relationError && !commentError && !parentError && !statusError ? error : undefined;
  const chosen = new Set(issue.labels.map((label) => label.id));

  return (
    <>
      <nav className="crumbs" aria-label="Kruimelpad">
        <Link href="/">Issues</Link>
        <span aria-hidden="true">/</span>
        <span translate="no">{formatIssueId(issue.number)}</span>
      </nav>
      <header className="issue-head">
        <p className="issue-id num" translate="no">{formatIssueId(issue.number)}</p>
        <h1>{issue.title}</h1>
      </header>
      {otherError && (
        <p className="error" role="alert">
          {FORM_ERRORS[otherError]}
        </p>
      )}

      <div className="detail">
        <div className="detail-main">
          <section aria-labelledby="beschrijving">
            <div className="section-head">
              <h2 id="beschrijving">Beschrijving</h2>
              <Link href={`/issues/${issue.number}/edit`} className="btn btn-quiet">
                Titel en beschrijving bewerken
              </Link>
            </div>
            {issue.description.trim() === "" ? (
              <p className="muted">Geen beschrijving.</p>
            ) : (
              <Markdown>{issue.description}</Markdown>
            )}
          </section>

          {issue.children.length > 0 && (
            <section aria-labelledby="subtickets">
              <div className="section-head">
                <h2 id="subtickets">
                  Sub-tickets ({progress.finished}/{progress.total})
                </h2>
                <Link href={`/?parent=${issue.number}&status=all`} className="btn btn-quiet">
                  Open in de lijst
                </Link>
              </div>
              <div
                className="progress"
                role="progressbar"
                aria-label="Voortgang van de sub-tickets"
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.finished}
                aria-valuetext={`${progress.finished} van ${progress.total} afgerond`}
              >
                <div className="progress-bar">
                  <span style={{ width: `${Math.round((progress.finished / progress.total) * 100)}%` }} />
                </div>
                <span className="muted">
                  {progress.finished} van {progress.total} afgerond (done of canceled)
                </span>
              </div>
              <ul className="subtickets">
                {issue.children.map((child) => (
                  <li key={child.number}>
                    <Link href={`/issues/${child.number}`} className="subticket">
                      <span className="num r-id" translate="no">{formatIssueId(child.number)}</span>
                      <StatusIcon status={child.status} />
                      <span className="r-title">{child.title}</span>
                      <span className="muted">{STATUS_LABEL[child.status]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="opmerkingen">
            <div className="section-head">
              <h2 id="opmerkingen">Opmerkingen ({issue.comments.length})</h2>
            </div>
            {issue.comments.length > 0 && (
              <ol className="timeline">
                {issue.comments.map((comment) => (
                  <li key={comment.id}>
                    <span className="avatar" aria-hidden="true">
                      {initial(comment.authorName)}
                    </span>
                    <article className="comment">
                      <header>
                        <span>
                          <strong>{comment.authorName}</strong>{" "}
                          <time dateTime={comment.createdAt} className="muted">
                            {formatDateTime(comment.createdAt)}
                          </time>
                        </span>
                        {comment.authorId === userId && (
                          <form action={deleteComment}>
                            <input type="hidden" name="number" value={issue.number} />
                            <input type="hidden" name="id" value={comment.id} />
                            <ConfirmButton
                              className="btn btn-quiet btn-small"
                              ariaLabel={`Opmerking van ${comment.authorName} verwijderen`}
                              message="Deze opmerking verwijderen? Dit kan niet ongedaan worden gemaakt."
                            >
                              Verwijderen
                            </ConfirmButton>
                          </form>
                        )}
                      </header>
                      <Markdown>{comment.body}</Markdown>
                    </article>
                  </li>
                ))}
              </ol>
            )}

            <form action={addComment} className="stack comment-form" id="nieuwe-opmerking">
              {commentError && (
                <p className="error" role="alert">
                  {FORM_ERRORS[commentError]}
                </p>
              )}
              <input type="hidden" name="number" value={issue.number} />
              <label>
                <span>
                  Nieuwe opmerking <span className="hint">(Markdown)</span>
                </span>
                <textarea name="body" rows={4} required autoComplete="off" />
              </label>
              <div className="actions">
                <SubmitButton>Opmerking plaatsen</SubmitButton>
              </div>
            </form>
          </section>
        </div>

        <aside className="detail-panel" aria-label="Eigenschappen">
          <dl className="props">
            <div className="prop">
              <dt>Status</dt>
              <dd>
                <StatusIcon status={issue.status} />
                <StatusControl
                  action={updateStatus}
                  number={issue.number}
                  value={issue.status}
                  waitingOn={issue.waitingOn}
                  followUpOn={issue.followUpOn}
                  options={STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] }))}
                />
                {statusError && (
                  <p className="error" role="alert">
                    {FORM_ERRORS[statusError]}
                  </p>
                )}
                {issue.status === "waiting" && isOverdue(issue.followUpOn, today) && (
                  <p className="wait-note overdue">de opvolgdatum is voorbij</p>
                )}
              </dd>
            </div>
            <div className="prop">
              <dt>Eigenaar</dt>
              <dd>
                <InlineSelect
                  action={updateAssignee}
                  number={issue.number}
                  name="assignee"
                  value={issue.assigneeId ?? ""}
                  label="Eigenaar"
                  options={[
                    { value: "", label: "Niemand" },
                    ...members.map((member) => ({ value: member.user_id, label: member.display_name })),
                  ]}
                />
              </dd>
            </div>
            <div className="prop">
              <dt>Prioriteit</dt>
              <dd>
                <PriorityIcon priority={issue.priority} />
                <InlineSelect
                  action={updatePriority}
                  number={issue.number}
                  name="priority"
                  value={String(issue.priority)}
                  label="Prioriteit"
                  options={PRIORITIES.map((priority) => ({ value: String(priority), label: PRIORITY_LABEL[priority] ?? String(priority) }))}
                />
              </dd>
            </div>
            <div className="prop prop-block">
              <dt>Labels</dt>
              <dd>
                {issue.labels.length === 0 ? (
                  <span className="muted">Geen labels</span>
                ) : (
                  <span className="chips">
                    {issue.labels.map((label) => (
                      <LabelChip key={label.id} label={label} />
                    ))}
                  </span>
                )}
                {allLabels.length > 0 && (
                  <details className="popover">
                    <summary className="btn btn-quiet btn-small">Labels wijzigen</summary>
                    <form action={updateLabels} className="popover-body">
                      <input type="hidden" name="number" value={issue.number} />
                      <fieldset>
                        <legend className="sr-only">Labels</legend>
                        {allLabels.map((label) => (
                          <label key={label.id} className="choice">
                            <input type="checkbox" name="label" value={label.id} defaultChecked={chosen.has(label.id)} />
                            {label.name}
                          </label>
                        ))}
                      </fieldset>
                      <SubmitButton className="btn btn-primary btn-small">Labels opslaan</SubmitButton>
                    </form>
                  </details>
                )}
              </dd>
            </div>
            <div className="prop prop-block" id="hoofdticket">
              <dt>Hoofdticket</dt>
              <dd>
                {parentError && (
                  <p className="error" role="alert">
                    {FORM_ERRORS[parentError]}
                  </p>
                )}
                {issue.parent ? (
                  <Link href={`/issues/${issue.parent.number}`} className="rel-link">
                    <StatusIcon status={issue.parent.status} size={14} />
                    <span className="num" translate="no">{formatIssueId(issue.parent.number)}</span>
                    <span className="rel-title">{issue.parent.title}</span>
                  </Link>
                ) : (
                  <span className="muted">Geen hoofdticket</span>
                )}
                <details className="popover" open={parentError ? true : undefined}>
                  <summary className="btn btn-quiet btn-small">{issue.parent ? "Hoofdticket wijzigen" : "Hoofdticket kiezen"}</summary>
                  <form action={updateParent} className="popover-body stack">
                    <input type="hidden" name="number" value={issue.number} />
                    <label>
                      Hoofdticket (leeg om te wissen)
                      <input
                        name="parent"
                        defaultValue={issue.parent ? formatIssueId(issue.parent.number) : ""}
                        placeholder="TKT-12…"
                        maxLength={20}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    <SubmitButton className="btn btn-primary btn-small">Opslaan</SubmitButton>
                  </form>
                </details>
              </dd>
            </div>
            <div className="prop prop-block" id="relaties">
              <dt>Relaties</dt>
              <dd>
                {relationError && (
                  <p className="error" role="alert">
                    {FORM_ERRORS[relationError]}
                  </p>
                )}
                {issue.relations.length === 0 ? (
                  <span className="muted">Geen relaties</span>
                ) : (
                  <ul className="relations">
                    {issue.relations.map((relation) => (
                      <li key={relation.id}>
                        <span className="rel-kind">{RELATION_KIND_LABEL[relation.kind]}</span>
                        <Link href={`/issues/${relation.other}`} className="rel-link">
                          {relation.otherStatus && <StatusIcon status={relation.otherStatus} size={14} />}
                          <span className="num" translate="no">{formatIssueId(relation.other)}</span>
                          {relation.otherTitle && <span className="rel-title">{relation.otherTitle}</span>}
                        </Link>
                        <form action={removeRelation}>
                          <input type="hidden" name="number" value={issue.number} />
                          <input type="hidden" name="id" value={relation.id} />
                          <ConfirmButton
                            className="btn btn-quiet btn-small"
                            ariaLabel={`Relatie met ${formatIssueId(relation.other)} verwijderen`}
                            message={`De relatie met ${formatIssueId(relation.other)} verwijderen?`}
                          >
                            Relatie verwijderen
                          </ConfirmButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}
                <details className="popover" open={relationError ? true : undefined}>
                  <summary className="btn btn-quiet btn-small">Relatie toevoegen</summary>
                  <form action={addRelation} className="popover-body stack">
                    <input type="hidden" name="number" value={issue.number} />
                    <label>
                      Dit issue…
                      <select name="kind" defaultValue="blocks">
                        {RELATION_KINDS.map((kind) => (
                          <option key={kind} value={kind}>
                            {RELATION_KIND_LABEL[kind]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Issue
                      <input name="other" placeholder="TKT-12…" required maxLength={20} autoComplete="off" spellCheck={false} />
                    </label>
                    <SubmitButton className="btn btn-primary btn-small">Relatie koppelen</SubmitButton>
                  </form>
                </details>
              </dd>
            </div>
            <div className="prop prop-block">
              <dt>Release</dt>
              <dd>
                {issue.releases.length === 0 ? (
                  <span className="muted">In geen release</span>
                ) : (
                  <ul className="relations">
                    {issue.releases.map((release) => (
                      <li key={release.id}>
                        <Link href={`/releases#release-${release.id}`} className="release-chip">
                          <code title={release.candidateSha}>{shortSha(release.candidateSha)}</code>
                          <span className="muted">
                            {release.repo} · {RELEASE_STATUS_LABEL[release.status]}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
            <div className="prop">
              <dt>Gemaakt door</dt>
              <dd>{issue.creatorName ?? <span className="muted">–</span>}</dd>
            </div>
            <div className="prop">
              <dt>Aangemaakt</dt>
              <dd>
                <time dateTime={issue.createdAt}>{formatDateTime(issue.createdAt)}</time>
              </dd>
            </div>
            <div className="prop">
              <dt>Bijgewerkt</dt>
              <dd>
                <time dateTime={issue.updatedAt}>{formatDateTime(issue.updatedAt)}</time>
              </dd>
            </div>
            {issue.completedAt && (
              <div className="prop">
                <dt>Afgerond</dt>
                <dd>
                  <time dateTime={issue.completedAt}>{formatDateTime(issue.completedAt)}</time>
                </dd>
              </div>
            )}
            {issue.canceledAt && (
              <div className="prop">
                <dt>Geannuleerd</dt>
                <dd>
                  <time dateTime={issue.canceledAt}>{formatDateTime(issue.canceledAt)}</time>
                </dd>
              </div>
            )}
          </dl>
        </aside>
      </div>
    </>
  );
}
