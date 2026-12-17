import { DEFAULT_DETAIL_ZOOM, DETAIL_ZOOMS } from "../model/lane-geometry";

/**
 * Presentation-only state: the last Detail zoom the user picked. The GUI host's
 * stores decode with an effect schema, which this part may not import, and a
 * window's localStorage already persists across panel mounts and app restarts.
 */
const ZOOM_KEY = "bn.agent-fleet.lanes.zoom";

export function readZoom(storage: Pick<Storage, "getItem">): number {
  const stored = Number(storage.getItem(ZOOM_KEY));
  return DETAIL_ZOOMS.includes(stored) ? stored : DEFAULT_DETAIL_ZOOM;
}

export function writeZoom(storage: Pick<Storage, "setItem">, zoom: number): void {
  if (!DETAIL_ZOOMS.includes(zoom)) return;
  storage.setItem(ZOOM_KEY, String(zoom));
}
