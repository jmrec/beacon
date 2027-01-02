/** A refusal the caller can act on. The HTTP layer (and later MCP) turns it into an error body. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
