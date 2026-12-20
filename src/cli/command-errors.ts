export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown, fallback: string): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
  }
  return fallback;
}

/**
 * Builds the failure printer of one command group: the daemon's error code when
 * there is one, `fallbackCode` otherwise, as a JSON envelope or a labelled line,
 * with exit code 1.
 */
export function createErrorReporter(label: string, fallbackCode: string): (error: unknown, json: boolean) => void {
  return (error, json) => {
    const code = errorCode(error, fallbackCode);
    const message = errorMessage(error);
    if (json) {
      console.error(JSON.stringify({ error: { code, message } }));
    } else {
      console.error(`${label} error [${code}]: ${message}`);
    }
    process.exitCode = 1;
  };
}
