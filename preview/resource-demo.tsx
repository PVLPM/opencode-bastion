import { createSignal, onCleanup, onMount } from "solid-js";

import { ResourceHeader } from "../src/modules/resource-monitor/gui/header";
import type { ResourceSample } from "../src/modules/resource-monitor/model/types";
import { syntheticHistory } from "./resource";
import { ui } from "./ui";

/** The window opens deep and grows by one real tick a second while the demo runs. */
const VISIBLE_AT_START = 44;

interface ResourceDemoHandle {
  readonly ready: boolean;
  start(): void;
}

declare global {
  var __bastionRmDemo: ResourceDemoHandle | undefined;
}

function useReplay() {
  const fixture = globalThis.__RM_SNAPSHOT__;
  const history = fixture?.history ?? syntheticHistory();
  const final = fixture?.sample ?? history[history.length - 1];
  const [visible, setVisible] = createSignal(Math.min(VISIBLE_AT_START, history.length));
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };
  onCleanup(stop);
  const start = (): void => {
    if (timer !== undefined || history.length === 0) return;
    timer = setInterval(() => {
      const next = Math.min(history.length, visible() + 1);
      setVisible(next);
      if (next === history.length) stop();
    }, 1_000);
  };
  const window = (): readonly ResourceSample[] => history.slice(0, visible());
  const last = (): ResourceSample | undefined => window()[window().length - 1];
  return {
    source: {
      sample: () => {
        const sample = last();
        if (sample === undefined) return undefined;
        const rows = sample.rows ?? final?.rows;
        return rows === undefined ? sample : { ...sample, rows };
      },
      history: window,
      connected: () => true,
    },
    start,
  };
}

/**
 * The README's Resource Monitor surface: the session header's readout with the
 * popover, over the empty body of a fresh session. The recorder drives hover,
 * clicks and the clock; nothing here touches production code.
 */
export function ResourceDemoScene() {
  const { source, start } = useReplay();

  onMount(() => {
    globalThis.__bastionRmDemo = { ready: true, start };
    onCleanup(() => {
      globalThis.__bastionRmDemo = undefined;
    });
  });

  return (
    <div class="pv-demo" data-preview-demo="resource">
      <div class="pv-demo__surface pv-rm-demo">
        <div class="pv-header">
          <div class="pv-header__title">
            <span class="pv-header__name">Ship the pricing page</span>
            <span class="pv-header__meta">Build · Sable 3 Flash</span>
          </div>
          <ResourceHeader source={source} compact={false} ui={ui} />
        </div>
      </div>
    </div>
  );
}
