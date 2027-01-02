import type { OutagePeriod } from "../types.ts";

export type AdvisoryKind = "unscheduled" | "scheduled";
export type AdvisoryState =
  | "ongoing"
  | "restored"
  | "scheduled"
  | "cancelled"
  | "withdrawn"
  // Read side only: updates stopped before its end was known. Never stored.
  | "unconfirmed";

export interface Advisory {
  id: number;
  kind: AdvisoryKind;
  utilityId?: string;
  state: AdvisoryState;
  feederRaw: string;
  feeder: string | null;
  area: string;
  reason: string;
  consumers: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timesConsistent: boolean;
  // Feed marked it restored at this time, which was still ahead when read.
  restoredAheadAt?: Date;
  twinIds?: number[];
}

export interface AdvisorySource {
  fetchAdvisories(
    period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<Advisory[]>;
}
