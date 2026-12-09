/**
 * Enough to trace a failure: the error's name, its database code when it has one, and its
 * message cut to one short line. Never the request or the database error's detail, which can
 * hold room content.
 */
export function describeError(error: unknown) {
  if (!(error instanceof Error)) return { name: typeof error, message: String(error).slice(0, 300) };
  const { code } = error as Error & { code?: unknown };
  return {
    name: error.name,
    ...(typeof code === "string" && { code }),
    message: error.message.replace(/\s+/g, " ").slice(0, 300),
  };
}
