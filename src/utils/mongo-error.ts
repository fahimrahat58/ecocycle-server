export const isDuplicateKeyError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  return (error as { code?: unknown }).code === 11000;
};

export const getDuplicateKeyValue = (error: unknown): string | null => {
  if (typeof error !== "object" || error === null) return null;
  const keyValue = (error as { keyValue?: unknown }).keyValue;
  if (typeof keyValue !== "object" || keyValue === null) return null;
  const entries = Object.values(keyValue as Record<string, unknown>);
  const first = entries[0];
  return typeof first === "string" ? first : null;
};
