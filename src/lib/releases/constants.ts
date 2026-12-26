import { Constants, type Database } from "@/lib/supabase/database.types";

export type ReleaseStatus = Database["public"]["Enums"]["release_status"];

export const RELEASE_STATUSES: readonly ReleaseStatus[] = Constants.public.Enums.release_status;

export const RELEASE_STATUS_LABEL: Record<ReleaseStatus, string> = {
  kandidaat: "Kandidaat",
  wacht_op_gate: "Wacht op gate",
  gepromoveerd: "Gepromoveerd",
  geverifieerd: "Geverifieerd",
  vervangen: "Vervangen",
};

/** De naam van een repo waarvoor een release bestaat; dezelfde vorm als de check-constraint in de database. */
export const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
export type ReleaseRepo = string;

export const SHA_PATTERN = /^[0-9a-f]{40}$/;

/** De korte vorm zoals git hem toont. */
export const shortSha = (sha: string) => sha.slice(0, 7);
