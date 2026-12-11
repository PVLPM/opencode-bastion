const PRIVATE_FIELDS: readonly string[] = ["Private_Clean", "Private_Dirty", "Private_Hugetlb"];

/** Private bytes from `smaps_rollup`; fields with no page are absent, so 0 is correct. */
export function parseSmapsRollup(text: string): number {
  let bytes = 0;
  for (const line of text.split("\n")) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const field = line.slice(0, separator);
    if (!PRIVATE_FIELDS.includes(field)) continue;
    const kilobytes = Number.parseInt(line.slice(separator + 1).trim(), 10);
    if (Number.isFinite(kilobytes)) bytes += kilobytes * 1024;
  }
  return bytes;
}
