import { up } from "up-fetch";
import { z } from "zod";
import { env } from "../../env.ts";
import type { OutagePeriod } from "../../outages/types.ts";
import type { BenecoRawFeed } from "./types.ts";

const beneco = up(fetch, () => ({
  timeout: 15_000,
  retry: {
    attempts: 2,
    delay: (ctx) => ctx.attempt * 1000,
    when: ({ error, response }) =>
      error !== undefined ||
      response?.status === 429 ||
      (response?.status ?? 0) >= 500,
  },
}));

const feedSchema = z.array(z.unknown());

async function fetchFeed(
  url: string | undefined,
  period: OutagePeriod,
): Promise<unknown[]> {
  if (!url) return [];
  return beneco(url, { params: { period }, schema: feedSchema });
}

export async function fetchBenecoRaw(
  period: OutagePeriod,
): Promise<BenecoRawFeed> {
  const [unscheduled, scheduled] = await Promise.all([
    fetchFeed(env.BENECO_UNSCHEDULED_OUTAGE_URL, period),
    fetchFeed(env.BENECO_SCHEDULED_OUTAGE_URL, period),
  ]);
  return { unscheduled, scheduled };
}
