import { createFileRoute, redirect } from "@tanstack/react-router";
import { validateMapSearch } from "./map";

// Older map links (/?v=…, /?f=…) keep going to the map.
export const Route = createFileRoute("/")({
  validateSearch: validateMapSearch,
  beforeLoad: ({ search }) => {
    if (search.v || search.f) {
      throw redirect({ to: "/map", search, replace: true });
    }
    throw redirect({
      to: "/summary",
      search: { period: search.period },
      replace: true,
    });
  },
});
