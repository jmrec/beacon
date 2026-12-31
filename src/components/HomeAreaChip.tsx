import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronDown, MapPin } from "lucide-react";
import { useState } from "react";
import HomeAreaDialog from "./HomeAreaDialog.tsx";
import {
  preferredUtilityForArea,
  saveHomeArea,
  showHomeArea,
  useHomeArea,
} from "./home-area.ts";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

const CHIP =
  "shrink min-w-0 max-w-32 cursor-pointer gap-1 rounded-none border-[var(--input)] bg-background text-xs shadow-none sm:max-w-44 lg:max-w-56";

export default function HomeAreaChip() {
  const home = useHomeArea();
  const { u } = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);

  const onMap = useLocation({ select: (l) => l.pathname === "/map" });

  const showOnMap = () => {
    showHomeArea();
    if (!onMap) {
      const preferred = home ? preferredUtilityForArea(home, u) : undefined;
      void navigate({
        to: "/map",
        search: (prev) => ({
          ...prev,
          ...(preferred !== undefined ? { u: preferred } : {}),
          v: home
            ? JSON.stringify([
                { kind: "area", pcode: home.pcode, labels: home.labels },
              ])
            : undefined,
        }),
      });
    }
  };

  return (
    <>
      {home ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={CHIP}
              aria-label={`Current area: ${home.labels.primary}`}
            >
              <MapPin aria-hidden="true" />
              <span className="truncate">{home.labels.primary}</span>
              <ChevronDown aria-hidden="true" className="size-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onSelect={showOnMap}>
              Show on map
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setChoosing(true)}>
              Change current area…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => saveHomeArea(null)}>
              Clear current area
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={CHIP}
          onClick={() => setChoosing(true)}
        >
          <MapPin aria-hidden="true" />
          <span className="truncate">Set current area</span>
        </Button>
      )}
      <HomeAreaDialog
        open={choosing}
        changing
        onChoose={(area) => {
          saveHomeArea(area);
          const preferred = preferredUtilityForArea(area, u);
          if (preferred && preferred !== u) {
            void navigate({
              to: ".",
              search: (prev) => ({ ...prev, u: preferred }),
            });
          }
          setChoosing(false);
          if (onMap) showHomeArea();
        }}
        onSkip={() => setChoosing(false)}
      />
    </>
  );
}
