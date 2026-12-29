import serverEntry from "@tanstack/react-start/server-entry";

export interface DispatchPollWorkflowEnv {
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_WORKFLOW_ID?: string;
  GITHUB_REF?: string;
}

export interface DispatchPollWorkflowResult {
  ok: boolean;
  status?: number;
  reason?: string;
}

function log(entry: Record<string, unknown>, level: "info" | "error") {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (level === "error") console.error(line);
  else console.log(line);
}

export async function dispatchPollWorkflow(
  env: DispatchPollWorkflowEnv,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DispatchPollWorkflowResult> {
  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    log(
      { event: "poll_dispatch", ok: false, reason: "missing_token" },
      "error",
    );
    return { ok: false, reason: "missing_token" };
  }

  const repo = env.GITHUB_REPO?.trim() || "jmrec/beacon";
  const workflow = env.GITHUB_WORKFLOW_ID?.trim() || "poll.yml";
  const ref = env.GITHUB_REF?.trim() || "main";

  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "beacon-worker",
        },
        body: JSON.stringify({ ref }),
      },
    );
    if (!response.ok) {
      log(
        { event: "poll_dispatch", ok: false, status: response.status },
        "error",
      );
      return { ok: false, status: response.status };
    }
    log({ event: "poll_dispatch", ok: true, status: response.status }, "info");
    return { ok: true, status: response.status };
  } catch (error) {
    log(
      {
        event: "poll_dispatch",
        ok: false,
        reason: "fetch_failed",
        error: error instanceof Error ? error.name : "unknown",
      },
      "error",
    );
    return { ok: false, reason: "fetch_failed" };
  }
}

export default {
  fetch(request: Request): Promise<Response> | Response {
    return serverEntry.fetch(request);
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const started = Date.now();
    const result = await dispatchPollWorkflow(env);
    log(
      {
        event: "poll_cron",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
        ok: result.ok,
        ...(result.status !== undefined ? { status: result.status } : {}),
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
        durationMs: Date.now() - started,
      },
      result.ok ? "info" : "error",
    );
  },
};
