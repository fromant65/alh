export interface VerbatimItem {
  id: string;
  text: string;
}

export function normalizeForVerbatim(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

export function missingVerbatim(
  items: readonly VerbatimItem[],
  specText: string,
): string[] {
  const normalizedSpec = normalizeForVerbatim(specText);
  const missing: string[] = [];
  for (const item of items) {
    const normalizedItem = normalizeForVerbatim(item.text);
    if (normalizedItem.length === 0 || !normalizedSpec.includes(normalizedItem)) {
      missing.push(item.id);
    }
  }
  return missing;
}
