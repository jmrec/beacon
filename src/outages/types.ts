export type OutagePeriod = "today" | "this_week" | "last_week";

export type OutageKind = "unscheduled" | "scheduled";

export type OutageStatus =
  | { kind: "unscheduled"; state: "ongoing" | "restored" | "unconfirmed" }
  | {
      kind: "scheduled";
      state:
        | "scheduled"
        | "ongoing"
        | "completed"
        | "cancelled"
        | "unconfirmed";
    };

export interface Outage {
  id: number;
  kind: OutageKind;
  /** Present on advisories loaded from a utility-scoped store. */
  utilityId?: string;
  feeder: string;
  area: string;
  status: OutageStatus;
  consumers: number | null;
  purpose: string;
  /** ISO 8601, e.g. `2026-12-14T08:00:00+08:00`; format with outage-time.ts. */
  startsAt: string | null;
  endsAt: string | null;
  /** The feed marks it restored at this (still future) time; shown as ongoing. */
  restoredAheadAt?: string;
}

export interface OutageFeed {
  unscheduled: Outage[];
  scheduled: Outage[];
}
