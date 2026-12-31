function describeCause(cause: unknown, seen: Set<unknown>): string | undefined {
  if (cause instanceof Error) {
    const text = format(cause, seen);
    const code = (cause as Error & { code?: unknown }).code;
    if (typeof code === "string" && code && !text.includes(code)) {
      return text ? `${code} ${text}` : code;
    }
    return text;
  }
  if (typeof cause === "object" && cause !== null) {
    const record = cause as { code?: unknown; message?: unknown };
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : "";
    const parts = [
      code && !message.includes(code) ? code : undefined,
      message || undefined,
    ].filter((part): part is string => Boolean(part));
    if (parts.length > 0) return parts.join(" ");
  }
  const text = String(cause);
  return text ? text : undefined;
}

function format(error: Error, seen: Set<unknown>): string {
  if (seen.has(error)) return error.message;
  seen.add(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause === undefined || cause === null) return error.message;
  const detail = describeCause(cause, seen);
  if (!detail || error.message.includes(detail)) return error.message;
  return `${error.message} (${detail})`;
}

export function formatError(error: unknown): string {
  return error instanceof Error ? format(error, new Set()) : String(error);
}
