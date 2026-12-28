import { createFileRoute } from "@tanstack/react-router";
import {
  handleOptionsRequest,
  handleUtilitiesRequest,
} from "../../../server/open-data-api.ts";

export const Route = createFileRoute("/api/v1/utilities")({
  server: {
    handlers: {
      GET: ({ request }) => handleUtilitiesRequest(request),
      OPTIONS: () => handleOptionsRequest(),
    },
  },
});
