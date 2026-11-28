import { definePlugin } from "nitro";
import { startOutagePoller } from "../outages/composition.ts";

export default definePlugin((nitroApp) => {
  const poller = startOutagePoller();
  nitroApp.hooks.hook("close", () => poller.close());
});
