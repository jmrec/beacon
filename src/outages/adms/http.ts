import { up } from "up-fetch";

export const createJsonFetcher = (fetchImpl: typeof fetch = fetch) =>
  up(fetchImpl, () => ({
    timeout: 15_000,
    retry: {
      attempts: 2,
      delay: (ctx) => ctx.attempt * 1000,
      when: ({ error, response }) =>
        error !== undefined ||
        response?.status === 429 ||
        (response?.status ?? 0) >= 500,
    },
  }));
