import { definePlugin } from "nitro";
import { createOutageRuntime } from "../outages/composition.ts";

export default definePlugin((nitroApp) => {
  const runtime = createOutageRuntime();
  if (!runtime) return;
  runtime.poller.start();
  nitroApp.hooks.hook("close", () => runtime.close());
});
