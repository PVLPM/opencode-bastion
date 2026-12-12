const ROW_BYTES = 24;

export interface TcpOwner {
  readonly port: number;
  readonly pid: number;
}

/** `MIB_TCPTABLE_OWNER_PID`: a DWORD count, then 24-byte rows. */
export function parseTcpTable(bytes: Uint8Array): readonly TcpOwner[] {
  if (bytes.byteLength < 4) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  const available = Math.floor((view.byteLength - 4) / ROW_BYTES);
  const owners: TcpOwner[] = [];
  for (let index = 0; index < Math.min(count, available); index += 1) {
    const offset = 4 + index * ROW_BYTES;
    const port = view.getUint16(offset + 8, false);
    const pid = view.getUint32(offset + 20, true);
    if (port > 0 && pid > 0) owners.push({ port, pid });
  }
  return owners;
}
