import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import {
  hydrateUtilityPreference,
  useUtilityPreference,
  utilityGateState,
} from "./utility-preference.ts";

const CENTERED =
  "page-wrap flex min-h-dvh items-center justify-center px-4 py-12 text-center";

export default function UtilityGate({ children }: { children: ReactNode }) {
  const { u } = useSearch({ from: "__root__" });
  const preference = useUtilityPreference();
  const navigate = useNavigate();
  // Docs do not depend on a utility, so they render on the server too.
  const isDocs = useLocation({ select: (l) => l.pathname.startsWith("/docs") });
  const gate = isDocs ? "all" : utilityGateState(u, preference);

  useEffect(() => {
    hydrateUtilityPreference();
  }, []);

  useEffect(() => {
    const saved = preference.utilityId;
    if (gate !== "saved" || !saved) return;
    void navigate({
      to: ".",
      search: (prev) => ({
        ...(prev as Record<string, unknown>),
        u: saved,
      }),
      replace: true,
    });
  }, [gate, navigate, preference.utilityId]);

  if (gate === "ready" || gate === "all") return <>{children}</>;

  return (
    <main
      id="main-content"
      className={CENTERED}
      aria-busy={gate === "loading" || undefined}
    />
  );
}
