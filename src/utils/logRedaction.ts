const SENSITIVE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Labeled credentials first so the entire value (including "Bearer ...") is scrubbed.
  [
    /\b(authorization|cookie|set-cookie|x-api-key|api[_-]?key|password|passwd|token|secret)\s*[:=]\s*[^\r\n;,}"']+/gi,
    "$1=[redacted]",
  ],
  [/\b(mongodb(?:\+srv)?:\/\/)[^\s"'<>]+/gi, "$1[redacted]"],
  [/\b((?:sk|rk)_(?:live|test)_|whsec_)[A-Za-z0-9_-]+/g, "$1[redacted]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]"],
];

/** Remove credentials, tokens, connection strings and PII from log text. */
export const redactSensitiveText = (value: string): string =>
  SENSITIVE_PATTERNS.reduce(
    (sanitized, [pattern, replacement]) =>
      sanitized.replace(pattern, replacement),
    value,
  );

/** Keep full diagnostics in development; emit redacted text in production. */
export const redactLogValue = (value: unknown, isProduction: boolean): unknown => {
  if (!isProduction) return value;

  if (value instanceof Error) {
    return `${value.name}: ${redactSensitiveText(value.message)}`;
  }

  if (typeof value === "string") {
    return redactSensitiveText(value);
  }

  return "[redacted]";
};
