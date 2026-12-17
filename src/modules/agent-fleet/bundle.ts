// The single CommonJS surface the Psychoscript view requires (`gui/lib/model.bundle.js`).
// Not imported by `src`: the TUI imports these modules directly, so this file is a build entry
// only, and the barrel has one consumer to keep in step rather than a second copy of the model.
export * from "./model/status";
