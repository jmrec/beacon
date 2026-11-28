import type { Advisory } from "./types.ts";

export type AdvisoryPhase =
  | "downtime"
  | "planned"
  | "completed"
  | "restored"
  | "cancelled"
  | "withdrawn";

export function isDowntimeAt(advisory: Advisory, at: Date): boolean {
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return false;
  }
  if (!advisory.timesConsistent) return false;
  const { startsAt, endsAt } = advisory;
  if (advisory.kind === "scheduled") {
    if (!startsAt || !endsAt) return false;
    return at >= startsAt && at <= endsAt;
  }
  if (!startsAt || at < startsAt) return false;
  return endsAt === null || at <= endsAt;
}

export function advisoryPhase(advisory: Advisory, now: Date): AdvisoryPhase {
  if (advisory.state === "cancelled") return "cancelled";
  if (advisory.state === "withdrawn") return "withdrawn";
  if (isDowntimeAt(advisory, now)) return "downtime";
  if (advisory.kind === "unscheduled") return "restored";
  const { endsAt } = advisory;
  return endsAt && now > endsAt ? "completed" : "planned";
}
