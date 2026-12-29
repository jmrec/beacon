import { createFileRoute } from "@tanstack/react-router";
import OutageList from "../components/OutageList";

export const Route = createFileRoute("/outages")({
  component: Outages,
});

function Outages() {
  return (
    <main id="main-content">
      <OutageList />
    </main>
  );
}
