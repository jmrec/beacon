import { createFileRoute, redirect } from "@tanstack/react-router";
import { validateMapSearch } from "./map";

// "/" has no page of its own. Older map links (/?v=…, /?f=…) keep working.
export const Route = createFileRoute("/")({
  validateSearch: validateMapSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/map", search, replace: true });
  },
});
