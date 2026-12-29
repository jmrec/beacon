import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { getUtility } from "../outages/utilities";

const GITHUB_URL = "https://github.com/jmrec/beacon";
const BADGE =
  "inline-flex items-center border border-white/30 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tracking-[0.14em] text-white/85 uppercase";
const FOOTER_LINK =
  "font-mono text-[10px] font-medium tracking-[0.14em] text-white/85 uppercase underline-offset-4 transition hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80";

export default function Footer() {
  const utilityId = useSearch({ from: "__root__", select: (s) => s.u });
  const scope = useSearch({ from: "__root__", select: (s) => s.scope });
  const pathname = useLocation({ select: (l) => l.pathname });
  const isMap = pathname === "/map";
  const isNational = scope === "national" || pathname === "/utilities";
  const shortName = getUtility(utilityId)?.shortName ?? "BENECO";

  const utilityLabel =
    utilityId === "beneco" ? (
      <a
        href="https://www.beneco.com.ph"
        target="_blank"
        rel="noopener noreferrer"
        className="text-white underline decoration-white/60 underline-offset-2 transition hover:text-[#ffe08a] hover:decoration-[#ffe08a]"
      >
        {shortName}
      </a>
    ) : (
      shortName
    );

  const disclaimer = isNational ? (
    <>
      <span className="sm:hidden">Unofficial · Data may not be real-time.</span>
      <span className="hidden sm:inline">
        Not affiliated with BetterGov.ph, any utility, or government agency.
        Outage data may not be real-time or accurate.
      </span>
    </>
  ) : (
    <>
      <span className="sm:hidden">
        Not affiliated with {utilityLabel} · Data may not be real-time.
      </span>
      <span className="hidden sm:inline">
        Not affiliated with BetterGov.ph or {utilityLabel}. Outage data may not
        be real-time or accurate.
      </span>
    </>
  );

  if (isMap) {
    return (
      <footer className="flex-none border-t border-white/10 bg-[var(--ed-navy-ink)] px-4 py-1.5 text-white">
        <p className="font-mono text-[9px] leading-4 font-medium tracking-[0.14em] text-white/85 uppercase sm:text-[10px]">
          {disclaimer}
        </p>
      </footer>
    );
  }

  return (
    <footer className="border-t border-white/10 bg-[var(--ed-navy-ink)] text-white">
      <div className="page-wrap flex flex-col gap-5 px-4 py-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <p className="font-display text-2xl font-bold tracking-tight text-white">
              Beacon
            </p>
            <p className="font-mono text-[10px] font-medium tracking-[0.16em] text-white/70 uppercase">
              PH outage tracker
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <span className={BADGE}>Open source</span>
            <span className={BADGE}>PSGC via BetterGov</span>
            <span className={BADGE}>Independent</span>
          </div>
        </div>

        <div className="flex flex-col gap-4 border-t border-white/10 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-[70ch] text-xs leading-relaxed text-white/80">
            {disclaimer}
          </p>
          <nav
            aria-label="Footer"
            className="flex flex-wrap items-center gap-x-4 gap-y-2"
          >
            <Link to="/map" className={FOOTER_LINK}>
              Map
            </Link>
            <Link to="/about" className={FOOTER_LINK}>
              About
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={FOOTER_LINK}
            >
              GitHub
            </a>
          </nav>
        </div>
      </div>
    </footer>
  );
}
