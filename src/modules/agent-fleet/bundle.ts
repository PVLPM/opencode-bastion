// The one place the two modules meet: this bundle entry is the GUI's single model surface, so
// `AGENTS.md`'s no-cross-module-import rule has this exception and no other.
import * as monitor from "../resource-monitor/model/bundle";

// The single CommonJS surface the Psychoscript view requires (`gui/lib/model.bundle.js`).
// Not imported by `src`: the TUI imports these modules directly, so this file is a build entry
// only, and the barrel has one consumer to keep in step rather than a second copy of the model.
// `export *` over name-clash-free modules keeps the surface the modules' own, never a curated
// copy that can drift.
export * from "./model/activity";
export * from "./model/background";
export * from "./model/cost-copy";
export * from "./model/delegations";
export * from "./model/easing";
export * from "./model/fleet";
export * from "./model/format";
export * from "./model/lane-geometry";
export * from "./model/lanes";
export * from "./model/lines";
export * from "./model/memo";
export * from "./model/pill";
export * from "./model/pricing";
export * from "./model/prompt";
export * from "./model/provider-mark";
export * from "./model/status";
export * from "./model/status-words";
export * from "./model/tool-state";
export * from "./model/transcript";
export * from "./model/usage";
export * from "./data/read";

/** The Resource Monitor's derivation, under its own namespace so the two models never meet. */
export { monitor };
