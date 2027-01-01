import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { OutageFeed } from "#/outages/types";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import HomeAreaDialog from "../components/HomeAreaDialog.tsx";
import {
  isAreaForUtility,
  preferredUtilityForArea,
  readHomeArea,
  SHOW_HOME_AREA,
  saveHomeArea,
  shouldAskForHomeArea,
  skipHomeArea,
  takeShowHomeArea,
  useCurrentArea,
} from "../components/home-area.ts";
import OutageMap, { type FitArea } from "../components/OutageMap";
import { settings } from "../components/settings.ts";
import type { SheetNode } from "../components/sheet.ts";
import { rememberUtility } from "../components/utility-preference.ts";
import {
  getOutageFeed,
  getOutageOverlay,
  getUtilitiesOverview,
} from "../outages/outage.functions";
import type { UtilitiesOverview } from "../outages/utilities-overview.ts";

const EMPTY_FEED: OutageFeed = { unscheduled: [], scheduled: [] };

interface MapData {
  resolvedAreas: AreaOverlayOutage[];
  outages: OutageFeed;
}

function parseNodes(raw: string | undefined): SheetNode[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as SheetNode[];
  } catch {
    return [];
  }
}

export interface MapSearch {
  v?: string;
  f?: string;
  scope?: "national";
}

export function validateMapSearch(search: Record<string, unknown>): MapSearch {
  const v = typeof search.v === "string" ? search.v : undefined;
  const f = typeof search.f === "string" ? search.f : undefined;
  return {
    v,
    f,
    scope: !v && !f && search.scope === "national" ? "national" : undefined,
  };
}

export const Route = createFileRoute("/map")({
  validateSearch: validateMapSearch,
  component: MapPage,
});

function MapPage() {
  const search = Route.useSearch();
  const { from, to, range, u } = useSearch({ from: "__root__" });
  const navigate = useNavigate({ from: Route.fullPath });
  const isNational = search.scope === "national" || !u;

  const nodes = useMemo<SheetNode[]>(() => parseNodes(search.v), [search.v]);

  const setNodes = (next: SheetNode[]) => {
    void navigate({
      search: (prev) => ({
        ...prev,
        v: next.length > 0 ? JSON.stringify(next) : undefined,
      }),
    });
  };

  const [fitArea, setFitArea] = useState<FitArea | null>(null);
  const fitTo = useCallback(
    (pcode: string) =>
      setFitArea((prev) => ({ pcode, key: (prev?.key ?? 0) + 1 })),
    [],
  );
  const [asking, setAsking] = useState(false);
  const currentArea = useCurrentArea();

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on load
  useEffect(() => {
    if (search.scope === "national") return;
    const asked = takeShowHomeArea();
    const linked = nodes.find((n) => n.kind === "area");
    if (linked?.kind === "area") return fitTo(linked.pcode);
    if (nodes.length > 0 || search.f) return;
    const home = readHomeArea();
    if (home) {
      if (isAreaForUtility(home, u) && (asked || settings.state.fitOnMapOpen))
        fitTo(home.pcode);
    } else if (shouldAskForHomeArea()) setAsking(true);
  }, []);

  useEffect(() => {
    const show = () => {
      takeShowHomeArea();
      const home = readHomeArea();
      if (!home) return;
      fitTo(home.pcode);
      void navigate({
        search: (prev) => {
          const preferred = preferredUtilityForArea(home, prev.u);
          return {
            ...prev,
            ...(preferred ? { u: preferred } : {}),
            scope: undefined,
            v: JSON.stringify([
              { kind: "area", pcode: home.pcode, labels: home.labels },
            ]),
          };
        },
      });
    };
    window.addEventListener(SHOW_HOME_AREA, show);
    return () => window.removeEventListener(SHOW_HOME_AREA, show);
  }, [navigate, fitTo]);

  const { data } = useQuery<MapData>({
    queryKey: ["beneco-map", from, to, range, u],
    queryFn: async () => {
      const [resolvedAreas, outages] = await Promise.all([
        getOutageOverlay({ data: { from, to, range, utilityId: u } }),
        getOutageFeed({ data: { from, to, range, utilityId: u } }).catch(
          () => EMPTY_FEED,
        ),
      ]);
      return { resolvedAreas, outages };
    },
    // National mode has its own overview query; do not block on utility data.
    enabled: !isNational,
    // Keep the previous range's map visible while the new range loads.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[4] === u ? previous : undefined,
  });

  const nationalOverview = useQuery<UtilitiesOverview>({
    queryKey: ["utilities-overview", from, to, range],
    queryFn: () => getUtilitiesOverview({ data: { from, to, range } }),
    enabled: isNational,
    staleTime: 60_000,
  });

  const onScopeChange = useCallback(() => {
    void navigate({
      search: (prev) => {
        const entering = prev.scope !== "national";
        return entering
          ? {
              ...prev,
              scope: "national" as const,
              v: undefined,
              f: undefined,
            }
          : { ...prev, scope: undefined };
      },
    });
  }, [navigate]);

  const onClearSelection = useCallback(() => {
    void navigate({
      search: (prev) => ({ ...prev, v: undefined, f: undefined }),
    });
  }, [navigate]);

  const navigateToUtility = useCallback(
    (utilityId: string) => {
      void navigate({
        to: "/map",
        search: (prev) => ({
          ...prev,
          u: utilityId,
          scope: undefined,
          v: undefined,
          f: undefined,
        }),
      });
    },
    [navigate],
  );

  const onSelectUtility = useCallback(
    (utilityId: string) => {
      rememberUtility(utilityId);
      navigateToUtility(utilityId);
    },
    [navigateToUtility],
  );

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("map-layout");
    return () => {
      root.classList.remove("map-layout");
    };
  }, []);

  return (
    <main id="main-content" className="relative min-h-0 overflow-hidden">
      <section className="h-full w-full overflow-hidden">
        <OutageMap
          resolvedAreas={data?.resolvedAreas ?? []}
          utilityId={u}
          outages={data?.outages ?? EMPTY_FEED}
          nodes={nodes}
          myArea={currentArea?.pcode ?? null}
          onNodesChange={setNodes}
          fitArea={fitArea}
          loading={isNational ? nationalOverview.isPending : !data}
          feeder={search.f ?? null}
          scope={isNational ? "national" : undefined}
          nationalOverview={nationalOverview.data}
          nationalError={isNational && nationalOverview.isError}
          onRetryNational={() => void nationalOverview.refetch()}
          onScopeChange={onScopeChange}
          onSelectUtility={onSelectUtility}
          onLocatedUtility={navigateToUtility}
          onClearSelection={onClearSelection}
          onFeederChange={(f) =>
            void navigate({
              search: (prev) => ({ ...prev, f: f ?? undefined }),
            })
          }
        />
      </section>
      <HomeAreaDialog
        open={asking && !isNational}
        onChoose={(area) => {
          saveHomeArea(area);
          const preferred = preferredUtilityForArea(area, u);
          if (preferred && preferred !== u)
            void navigate({ search: (prev) => ({ ...prev, u: preferred }) });
          fitTo(area.pcode);
          setAsking(false);
        }}
        onSkip={() => {
          skipHomeArea();
          setAsking(false);
        }}
      />
    </main>
  );
}
