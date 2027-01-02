import { getUtility } from "#/outages/utilities.ts";
import { lateFeedFacebookUrl } from "./source-attribution.ts";

/** Points to a utility's Facebook page when its feed lists outages late. */
export default function LateFeedNote({
  utilityIds,
  className = "",
}: {
  utilityIds: readonly string[];
  className?: string;
}) {
  return utilityIds.map((id) => {
    const utility = getUtility(id);
    const url = lateFeedFacebookUrl(utility);
    if (!utility || !url) return null;
    return (
      <p key={id} className={className}>
        {utility.shortName}'s feed often lists an outage only after power is
        back. For current outages, check{" "}
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          {utility.shortName} on Facebook
        </a>
        .
      </p>
    );
  });
}
