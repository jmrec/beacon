import { createFileRoute } from "@tanstack/react-router";
import {
  handleOptionsRequest,
  handleUptimeRequest,
} from "../../../server/open-data-api.ts";

export const Route = createFileRoute("/api/v1/uptime")({
  server: {
    handlers: {
      GET: ({ request }) => handleUptimeRequest(request),
      OPTIONS: () => handleOptionsRequest(),
    },
  },
});
