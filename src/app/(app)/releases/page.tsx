import Link from "next/link";
import { ConfirmButton } from "@/components/ConfirmButton";
import { InlineSelect } from "@/components/InlineSelect";
import { StatusIcon } from "@/components/icons";
import { requireMember } from "@/lib/auth/session";
import { formatIssueId } from "@/lib/issue-id";
import { FINISHED_STATUSES, STATUS_LABEL } from "@/lib/issues/constants";
import { formatDateTime } from "@/lib/issues/format";
import { FORM_ERRORS, isFormError } from "@/lib/issues/validation";
import { closeReleaseIssues, updateReleaseStatus } from "@/lib/releases/actions";
import { RELEASE_STATUS_LABEL, RELEASE_STATUSES, shortSha } from "@/lib/releases/constants";
import { listReleases } from "@/lib/releases/queries";

export const metadata = { title: "Releases · ticket-system" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ReleasesPage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase } = await requireMember();
  const [releases, { fout }] = await Promise.all([listReleases(supabase), searchParams]);
  const error = isFormError(fout) ? fout : undefined;

  return (
    <>
      <div className="page-head">
        <h1>Releases</h1>
        <p className="muted" aria-live="polite">
          {releases.length} {releases.length === 1 ? "release" : "releases"}
        </p>
      </div>
      <p className="muted">
        Gemerged is niet live. Een kandidaat-release bundelt de tickets die op main staan; pas bij status Geverifieerd zijn ze
        live en kunnen de tickets op Done. Een release leg je vast via de MCP-tool <code>save_release</code>.
      </p>

      {error && (
        <p className="error" role="alert">
          {FORM_ERRORS[error]}
        </p>
      )}

      {releases.length === 0 ? (
        <section className="empty">
          <h2>Nog geen releases</h2>
          <p className="muted">Leg een kandidaat vast met <code>save_release</code>; hij verschijnt hier met zijn tickets en de gate.</p>
        </section>
      ) : (
        <div className="releases">
          {releases.map((release) => {
            const open = release.issues.filter((issue) => !FINISHED_STATUSES.includes(issue.status));
            return (
              <article key={release.id} id={`release-${release.id}`} className="release" aria-labelledby={`titel-${release.id}`}>
                <header className="release-head">
                  <h2 id={`titel-${release.id}`}>
                    <span translate="no">{release.repo}</span>{" "}
                    <code className="release-sha" title={release.candidateSha}>{shortSha(release.candidateSha)}</code>
                  </h2>
                  <span className="release-badge" data-status={release.status}>
                    {RELEASE_STATUS_LABEL[release.status]}
                  </span>
                  <InlineSelect
                    action={updateReleaseStatus}
                    idField={{ name: "release", value: release.id }}
                    name="status"
                    value={release.status}
                    label={`Status van ${release.repo} ${shortSha(release.candidateSha)}`}
                    options={RELEASE_STATUSES.map((status) => ({ value: status, label: RELEASE_STATUS_LABEL[status] }))}
                  />
                </header>

                {release.gate.trim() !== "" && (
                  <p className="release-gate">
                    <strong>Gate:</strong> {release.gate}
                  </p>
                )}

                <dl className="release-meta">
                  <div>
                    <dt>Kandidaat</dt>
                    <dd><code className="release-sha">{release.candidateSha}</code></dd>
                  </div>
                  {release.liveSha && (
                    <div>
                      <dt>Live</dt>
                      <dd><code className="release-sha">{release.liveSha}</code></dd>
                    </div>
                  )}
                  <div>
                    <dt>Vastgelegd</dt>
                    <dd>
                      <time dateTime={release.createdAt}>{formatDateTime(release.createdAt)}</time>
                      {release.createdByName && <> door {release.createdByName}</>}
                    </dd>
                  </div>
                  {release.promotedAt && (
                    <div>
                      <dt>Gepromoveerd</dt>
                      <dd><time dateTime={release.promotedAt}>{formatDateTime(release.promotedAt)}</time></dd>
                    </div>
                  )}
                  {release.verifiedAt && (
                    <div>
                      <dt>Geverifieerd</dt>
                      <dd><time dateTime={release.verifiedAt}>{formatDateTime(release.verifiedAt)}</time></dd>
                    </div>
                  )}
                </dl>

                {release.issues.length === 0 ? (
                  <p className="muted">Geen tickets gekoppeld.</p>
                ) : (
                  <ul className="subtickets" aria-label="Tickets in deze release">
                    {release.issues.map((issue) => (
                      <li key={issue.number}>
                        <Link href={`/issues/${issue.number}`} className="subticket">
                          <span className="num r-id" translate="no">{formatIssueId(issue.number)}</span>
                          <StatusIcon status={issue.status} />
                          <span className="r-title">{issue.title}</span>
                          <span className="muted">{STATUS_LABEL[issue.status]}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}

                {release.status === "geverifieerd" && open.length > 0 && (
                  <div className="release-propose">
                    <p>
                      Deze release is geverifieerd, maar {open.length} {open.length === 1 ? "ticket staat" : "tickets staan"} nog niet op
                      Done ({open.map((issue) => formatIssueId(issue.number)).join(", ")}). Zet {open.length === 1 ? "het" : "ze"} op Done?
                    </p>
                    <form action={closeReleaseIssues}>
                      <input type="hidden" name="release" value={release.id} />
                      <ConfirmButton
                        className="btn btn-primary"
                        ariaLabel={`${open.length} tickets van ${shortSha(release.candidateSha)} op Done zetten`}
                        message={`${open.length} ${open.length === 1 ? "ticket" : "tickets"} op Done zetten: ${open.map((issue) => formatIssueId(issue.number)).join(", ")}?`}
                      >
                        Zet {open.length} op Done
                      </ConfirmButton>
                    </form>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
