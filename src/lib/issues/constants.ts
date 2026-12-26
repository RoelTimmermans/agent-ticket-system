import { Constants, type Database } from "@/lib/supabase/database.types";

export type IssueStatus = Database["public"]["Enums"]["issue_status"];
export type RelationType = Database["public"]["Enums"]["relation_type"];

export const STATUSES: readonly IssueStatus[] = Constants.public.Enums.issue_status;
export const RELATION_TYPES: readonly RelationType[] = Constants.public.Enums.relation_type;

export const STATUS_LABEL: Record<IssueStatus, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  waiting: "Wacht",
  // Op main, nog niet live. Done betekent vanaf nu live en geverifieerd (PROMOTED_AND_VERIFIED).
  merged: "Gemerged",
  done: "Done",
  canceled: "Canceled",
};

/** "Open" in de lijst: alles wat nog niet af of geannuleerd is, dus ook wachtend en gemerged. */
export const OPEN_STATUSES: readonly IssueStatus[] = ["backlog", "todo", "in_progress", "waiting", "merged"];

/** Afgerond voor de voortgang van een epic: done en canceled tellen mee. */
export const FINISHED_STATUSES: readonly IssueStatus[] = ["done", "canceled"];

export const PRIORITIES = [0, 1, 2, 3, 4] as const;

/** 0 geen, 1 urgent, 2 hoog, 3 gemiddeld, 4 laag. */
export const PRIORITY_LABEL: Record<number, string> = {
  0: "Geen",
  1: "Urgent",
  2: "Hoog",
  3: "Gemiddeld",
  4: "Laag",
};
