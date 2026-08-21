/**
 * Extract the server's plain-language reason from an API error.
 * DESIGN.md law 7: errors carry the server's WHY, never "Something went wrong".
 */
export function apiErrorMessage(err: unknown): string {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      data?: unknown;
      message?: unknown;
    };
    if (anyErr.data && typeof anyErr.data === 'object') {
      const data = anyErr.data as { error?: unknown };
      if (typeof data.error === 'string' && data.error.length > 0) {
        return data.error;
      }
    }
    if (typeof anyErr.message === 'string' && anyErr.message.length > 0) {
      return anyErr.message;
    }
  }
  return 'The engine did not respond. Check the connection and retry.';
}
