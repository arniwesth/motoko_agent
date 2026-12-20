// src/tui/src/ui.ts
//
// Public entrypoint for Motoko's interactive UI and pure UI helpers.
// AgentUI is backed by @oh-my-pi/pi-tui (native TSP in Tern, synchronized
// ANSI terminal backend everywhere else).

export * from "./ui/helpers/legacy.js";
export type { MotokoUI, MotokoUIOptions, HistoryTextStyle } from "./ui/contract.js";
export { AgentUI } from "./ui/agent-ui.js";
