import { createFileRoute, redirect } from "@tanstack/react-router";
import { readStartPage, startPath } from "#/components/start-page.ts";
import { validateMapSearch } from "./map";

// Older map links (/?v=…, /?f=…) keep going to the map.
export const Route = createFileRoute("/")({
  validateSearch: validateMapSearch,
  beforeLoad: ({ search }) => {
    if (search.v || search.f) {
      throw redirect({ to: "/map", search, replace: true });
    }
    throw redirect({
      to: startPath(readStartPage()),
      search: { period: search.period },
      replace: true,
    });
  },
});
