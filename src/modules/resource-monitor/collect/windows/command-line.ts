/** `UNICODE_STRING` at the start of a ProcessCommandLineInformation buffer. */
const LENGTH = 0;
const BUFFER_POINTER = 8;

/**
 * Decodes `UNICODE_STRING { Length, MaximumLength, Buffer }` plus its UTF-16
 * characters. `base` is `ptr(buffer)`; the string pointer is absolute.
 */
export function decodeCommandLine(bytes: Uint8Array, base: number): string | undefined {
  if (bytes.byteLength < BUFFER_POINTER + 8) return undefined;
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.readUInt16LE(LENGTH);
  if (length === 0 || length > view.byteLength) return undefined;
  const start = Number(view.readBigUInt64LE(BUFFER_POINTER)) - base;
  if (start < 0 || start + length > view.byteLength) return undefined;
  return view.toString("utf16le", start, start + length).replace(/\0+$/u, "");
}
