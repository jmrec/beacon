import type { OutagePeriod } from "../types.ts";

export type AdvisoryKind = "unscheduled" | "scheduled";
export type AdvisoryState =
  | "ongoing"
  | "restored"
  | "scheduled"
  | "cancelled"
  | "withdrawn";

export interface Advisory {
  id: number;
  kind: AdvisoryKind;
  state: AdvisoryState;
  feederRaw: string;
  feeder: string | null;
  area: string;
  reason: string;
  consumers: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timesConsistent: boolean;
  twinIds?: number[];
}

export interface AdvisorySource {
  fetchAdvisories(
    period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<Advisory[]>;
}
