import { useSearch } from "@tanstack/react-router";
import { getUtility } from "../outages/utilities";

export default function Footer() {
  const utilityId = useSearch({ from: "__root__", select: (s) => s.u });
  const shortName = getUtility(utilityId)?.shortName ?? "BENECO";

  return (
    <footer className="border-t border-[var(--line)] px-4 py-1 text-[var(--sea-ink-soft)]">
      <div className="page-wrap flex flex-col items-center text-center">
        <p className="island-kicker">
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
        </p>
      </div>
    </footer>
  );

  // const year = new Date().getFullYear();
  // return (
  //   <footer className=" border-t border-[var(--line)] px-4 pb-3 pt-3 text-[var(--sea-ink-soft)]">
  //     <div className="page-wrap flex flex-col items-center justify-between gap-4 text-center sm:flex-row sm:text-left">
  //       <p className="m-0 text-sm">
  //         &copy; {year} Juan Miguel Recondo. All rights reserved.
  //       </p>
  //       <p className="island-kicker m-0">Built with TanStack Start</p>
  //     </div>
  //   </footer>
  // );
}
