import type { Advisory } from "./types.ts";

export type AdvisoryPhase =
  | "downtime"
  | "planned"
  | "completed"
  | "restored"
  | "cancelled"
  | "withdrawn"
  | "unconfirmed";

export function isDowntimeAt(advisory: Advisory, at: Date): boolean {
  if (
    advisory.state === "cancelled" ||
    advisory.state === "withdrawn" ||
    advisory.state === "unconfirmed"
  ) {
    return false;
  }
  if (!advisory.timesConsistent) return false;
  const { startsAt, endsAt } = advisory;
  if (advisory.kind === "scheduled") {
    if (!startsAt || !endsAt) return false;
    return at >= startsAt && at <= endsAt;
  }
  if (!startsAt || at < startsAt) return false;
  return endsAt === null || at < endsAt;
}

export function advisoryPhase(advisory: Advisory, now: Date): AdvisoryPhase {
  if (advisory.state === "cancelled") return "cancelled";
  if (advisory.state === "withdrawn") return "withdrawn";
  if (advisory.state === "unconfirmed") return "unconfirmed";
  if (isDowntimeAt(advisory, now)) return "downtime";
  if (advisory.kind === "unscheduled") return "restored";
  const { endsAt } = advisory;
  return endsAt && now > endsAt ? "completed" : "planned";
}

/**
 * The end time to show. An unconfirmed outage is cut off when updates stopped,
 * which is not when power came back.
 */
export function knownEnd(advisory: Advisory): Date | null {
  return advisory.state === "unconfirmed" && advisory.kind === "unscheduled"
    ? null
    : advisory.endsAt;
}
