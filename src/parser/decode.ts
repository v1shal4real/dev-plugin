/**
 * Decodes file bytes as UTF-8, falling back to Windows-1252 (what Excel on
 * Windows often saves CSVs as) so accented names like "José" survive either way.
 */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
