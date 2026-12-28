import { createFileRoute } from "@tanstack/react-router";
import {
  handleOptionsRequest,
  handleOutagesRequest,
} from "../../../server/open-data-api.ts";

export const Route = createFileRoute("/api/v1/outages")({
  server: {
    handlers: {
      GET: ({ request }) => handleOutagesRequest(request),
      OPTIONS: () => handleOptionsRequest(),
    },
  },
});
