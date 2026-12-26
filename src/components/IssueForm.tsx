import { SubmitButton } from "./SubmitButton";
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, type IssueStatus } from "@/lib/issues/constants";
import type { LabelRef } from "@/lib/issues/queries";
import { DESCRIPTION_MAX, FORM_ERRORS, TITLE_MAX, type FormError } from "@/lib/issues/validation";

export interface IssueFormDefaults {
  title: string;
  description: string;
  status: IssueStatus;
  priority: number;
  /** Alleen als de status waiting is; het formulier bewaart ze, wijzigen doe je op de detailpagina. */
  waitingOn?: string | null;
  followUpOn?: string | null;
  labelIds: string[];
}

export const EMPTY_ISSUE: IssueFormDefaults = {
  title: "",
  description: "",
  status: "backlog",
  priority: 0,
  labelIds: [],
};

/** Het formulier voor aanmaken én bewerken; de Server Action komt van de pagina. */
export function IssueForm({
  action,
  defaults,
  labels,
  number,
  error,
  submitLabel,
  onCancel,
  autoFocusTitle = false,
  compact = false,
}: {
  action: (formData: FormData) => Promise<void>;
  defaults: IssueFormDefaults;
  labels: LabelRef[];
  number?: number;
  error?: FormError;
  submitLabel: string;
  /** Alleen in de modal: een knop die het formulier sluit zonder op te slaan. */
  onCancel?: () => void;
  autoFocusTitle?: boolean;
  compact?: boolean;
}) {
  return (
    <form action={action} className={compact ? "stack compact" : "stack"}>
      {error && (
        <p className="error" role="alert">
          {FORM_ERRORS[error]}
        </p>
      )}
      {number !== undefined && <input type="hidden" name="number" value={number} />}
      <label>
        <span>
          Titel <span className="hint">(verplicht)</span>
        </span>
        <input name="title" defaultValue={defaults.title} required maxLength={TITLE_MAX} autoComplete="off" autoFocus={autoFocusTitle} />
      </label>
      <label>
        <span>
          Beschrijving <span className="hint">(Markdown)</span>
        </span>
        <textarea name="description" defaultValue={defaults.description} maxLength={DESCRIPTION_MAX} autoComplete="off" rows={compact ? 6 : 14} />
      </label>
      <div className="row">
        <label>
          Status
          <select name="status" defaultValue={defaults.status}>
            {/* Wacht vraagt twee velden en stel je op de detailpagina in; hier alleen behouden. */}
            {STATUSES.filter((status) => status !== "waiting" || defaults.status === "waiting").map((status) => (
              <option key={status} value={status}>
                {STATUS_LABEL[status]}
              </option>
            ))}
          </select>
          {defaults.status === "waiting" && (
            <>
              <input type="hidden" name="waiting_on" value={defaults.waitingOn ?? ""} />
              <input type="hidden" name="follow_up_on" value={defaults.followUpOn ?? ""} />
            </>
          )}
        </label>
        <label>
          Prioriteit
          <select name="priority" defaultValue={String(defaults.priority)}>
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {priority} · {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {labels.length > 0 && (
        <fieldset>
          <legend>Labels</legend>
          {labels.map((label) => (
            <label key={label.id} className="choice">
              <input
                type="checkbox"
                name="label"
                value={label.id}
                defaultChecked={defaults.labelIds.includes(label.id)}
              />
              {label.name}
            </label>
          ))}
        </fieldset>
      )}
      <div className="row actions">
        <SubmitButton>{submitLabel}</SubmitButton>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Annuleren
          </button>
        )}
      </div>
    </form>
  );
}
