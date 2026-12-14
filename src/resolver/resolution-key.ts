import { createHash } from "node:crypto";
import { normalizeFeederId } from "../outages/adms/feeder.ts";

/**
 * The key an AI answer is saved under: the area text and feeder, so twins and
 * repeated notices share one answer and an edited text gets a new one.
 * Case and spacing changes don't count as edits.
 */
export function resolutionKey(text: string, feeder?: string | null): string {
  const area = text.trim().replace(/\s+/g, " ").toLowerCase();
  const line = feeder ? (normalizeFeederId(feeder) ?? feeder.trim()) : "";
  return createHash("sha256").update(`${line}\n${area}`).digest("hex");
}
