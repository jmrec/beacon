import { describe, expect, it, vi } from "vitest";
import { dispatchPollWorkflow } from "./server.ts";

describe("dispatchPollWorkflow", () => {
  it("dispatches the poll workflow with the expected GitHub API request", async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 204 }),
    ) as unknown as typeof fetch;

    const result = await dispatchPollWorkflow(
      { GITHUB_DISPATCH_TOKEN: "secret-token" },
      fetchMock,
    );

    expect(result).toEqual({ ok: true, status: 204 });
    expect(vi.mocked(fetchMock)).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetchMock).mock.calls[0];
    expect(url).toBe(
      "https://api.github.com/repos/jmrec/beacon/actions/workflows/poll.yml/dispatches",
    );
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer secret-token");
    expect(headers.get("Accept")).toBe("application/vnd.github+json");
    expect(headers.get("User-Agent")).toBe("beacon-worker");
    expect(init?.body).toBe('{"ref":"main"}');
  });

  it("returns missing_token without calling fetch when the token is absent", async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const result = await dispatchPollWorkflow({}, fetchMock);

      expect(result).toEqual({ ok: false, reason: "missing_token" });
      expect(vi.mocked(fetchMock)).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("returns the GitHub status on API failure without throwing or leaking the token", async () => {
    const token = "ghp_super_secret_token_123";
    const fetchMock = vi.fn(
      async () => new Response("server error", { status: 500 }),
    ) as unknown as typeof fetch;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const result = await dispatchPollWorkflow(
        { GITHUB_DISPATCH_TOKEN: token },
        fetchMock,
      );

      expect(result).toEqual({ ok: false, status: 500 });
      const logged = [errorSpy, warnSpy, logSpy]
        .flatMap((spy) => spy.mock.calls)
        .flat()
        .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
        .join("\n");
      expect(logged).not.toContain(token);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
