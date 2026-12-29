import { useLocation, useSearch } from "@tanstack/react-router";
import { getUtility } from "../outages/utilities";

export default function Footer() {
  const utilityId = useSearch({ from: "__root__", select: (s) => s.u });
  const scope = useSearch({ from: "__root__", select: (s) => s.scope });
  const pathname = useLocation({ select: (l) => l.pathname });
  const isNational = scope === "national" || pathname === "/utilities";
  const shortName = getUtility(utilityId)?.shortName ?? "BENECO";

  return (
    <footer className="border-t border-[var(--line)] px-4 py-1 text-[var(--sea-ink-soft)]">
      <div className="page-wrap flex flex-col items-center text-center">
        <p className="island-kicker">
          {isNational ? (
            "Not affiliated with any electric cooperative or utility."
          ) : (
            <>
              Not affiliated with{" "}
              {utilityId === "beneco" ? (
                <a
                  href="https://www.beneco.com.ph"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-beneco-yellow underline underline-offset-2"
                >
                  {shortName}
                </a>
              ) : (
                shortName
              )}
              {". Outage data may not be real-time or accurate."}
            </>
          )}
        </p>
      </div>
    </footer>
  );
}
