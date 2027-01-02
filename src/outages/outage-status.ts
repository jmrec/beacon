import type { OutageStatus } from "./types.ts";

export type StatusKey = OutageStatus["state"];

export const STATUS_ORDER: StatusKey[] = [
  "ongoing",
  "scheduled",
  "completed",
  "cancelled",
  "restored",
  "unconfirmed",
];

export const STATUS_LABEL: Record<StatusKey, string> = {
  ongoing: "Ongoing",
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
  restored: "Restored",
  unconfirmed: "Not confirmed",
};

export const STATUS_TONE: Record<StatusKey, string> = {
  ongoing: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  scheduled: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  completed: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
  cancelled: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  restored: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  unconfirmed: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
};

export function statusKey(status: OutageStatus): StatusKey {
  return status.state;
}
