import type { OutageFeed } from "../outages/types.ts";

export interface MapLegendSummary {
  active: number;
  resolved: number;
  scheduled: number;
  unconfirmed: number;
}

export function summarizeMapLegend(outages?: OutageFeed): MapLegendSummary {
  let active = 0;
  let resolved = 0;
  let scheduled = 0;
  let unconfirmed = 0;

  for (const outage of outages?.unscheduled ?? []) {
    if (outage.status.state === "ongoing") active += 1;
    else if (outage.status.state === "restored") resolved += 1;
    else if (outage.status.state === "unconfirmed") unconfirmed += 1;
  }

  for (const outage of outages?.scheduled ?? []) {
    if (outage.status.state === "ongoing") active += 1;
    else if (outage.status.state === "completed") resolved += 1;
    else if (outage.status.state === "scheduled") scheduled += 1;
    else if (outage.status.state === "unconfirmed") unconfirmed += 1;
  }

  return { active, resolved, scheduled, unconfirmed };
}
