import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type { OutageFeed } from "#/outages/types";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import HomeAreaDialog from "../components/HomeAreaDialog.tsx";
import {
  type HomeArea,
  readHomeArea,
  SHOW_HOME_AREA,
  saveHomeArea,
  shouldAskForHomeArea,
  skipHomeArea,
} from "../components/home-area.ts";
import OutageMap, { type FitArea } from "../components/OutageMap";
import type { SheetNode } from "../components/sheet.ts";
import { getOutageFeed, getOutageOverlay } from "../outages/outage.functions";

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
}

export function validateMapSearch(search: Record<string, unknown>): MapSearch {
  return {
    v: typeof search.v === "string" ? search.v : undefined,
    f: typeof search.f === "string" ? search.f : undefined,
  };
}

export const Route = createFileRoute("/map")({
  validateSearch: validateMapSearch,
  component: MapPage,
});

function MapPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { period } = search;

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
  const fitTo = (pcode: string) =>
    setFitArea((prev) => ({ pcode, key: (prev?.key ?? 0) + 1 }));
  const [asking, setAsking] = useState(false);

  const openArea = (area: HomeArea) => {
    fitTo(area.pcode);
    void navigate({
      search: (prev) => ({
        ...prev,
        v: JSON.stringify([
          { kind: "area", pcode: area.pcode, labels: area.labels },
        ]),
      }),
      replace: true,
    });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on load
  useEffect(() => {
    const linked = nodes.find((n) => n.kind === "area");
    if (linked?.kind === "area") return fitTo(linked.pcode);
    if (nodes.length > 0 || search.f) return;
    const home = readHomeArea();
    if (home) openArea(home);
    else if (shouldAskForHomeArea()) setAsking(true);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: openArea only navigates
  useEffect(() => {
    const show = () => {
      const home = readHomeArea();
      if (home) openArea(home);
    };
    window.addEventListener(SHOW_HOME_AREA, show);
    return () => window.removeEventListener(SHOW_HOME_AREA, show);
  }, []);

  const { data } = useQuery<MapData>({
    queryKey: ["beneco-map", period],
    queryFn: async () => {
      const [resolvedAreas, outages] = await Promise.all([
        getOutageOverlay({ data: { period } }),
        getOutageFeed({ data: { period } }).catch(() => EMPTY_FEED),
      ]);
      return { resolvedAreas, outages };
    },
    // Keep the previous period's map visible while the new period loads.
    placeholderData: (previous) => previous,
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("map-layout");
    return () => {
      root.classList.remove("map-layout");
    };
  }, []);

  return (
    <main className="relative min-h-0 overflow-hidden">
      <section className="h-full w-full overflow-hidden">
        <OutageMap
          resolvedAreas={data?.resolvedAreas ?? []}
          period={period}
          outages={data?.outages ?? EMPTY_FEED}
          nodes={nodes}
          onNodesChange={setNodes}
          fitArea={fitArea}
          loading={!data}
          feeder={search.f ?? null}
          onFeederChange={(f) =>
            void navigate({
              search: (prev) => ({ ...prev, f: f ?? undefined }),
            })
          }
        />
      </section>
      <HomeAreaDialog
        open={asking}
        onChoose={(area) => {
          saveHomeArea(area);
          setAsking(false);
          openArea(area);
        }}
        onSkip={() => {
          skipHomeArea();
          setAsking(false);
        }}
      />
    </main>
  );
}
