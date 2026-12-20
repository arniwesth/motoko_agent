// src/tui/src/ui/contract.ts
//
// Narrow boundary between index.ts / commands.ts and Motoko's interactive UI.
// Keeping this contract explicit lets the pure store, the @oh-my-pi/pi-tui
// surface, and test doubles satisfy the same interface cleanly.

import type { AgentEvent, RuntimeProcess, SuspendedChild } from "../runtime-process.js";
import type { GitOverlayTab } from "./git-inspect.js";

export type HistoryTextStyle = "dim" | "red" | "green" | "cyan";

export interface MotokoUIOptions {
  version?: string;
  model?: string;
  profile?: string;
  ailangVersion?: string;
  extensions?: string[];
}

export interface MotokoUI {
  runtimeProcess: RuntimeProcess | undefined;
  suspendedChild: SuspendedChild | undefined;

  onModelChange?: (model: string) => void;
  onAbort?: () => void;
  onInterrupt?: () => void;
  onRestart?: (profile?: string) => void;
  onShowProfiles?: () => void;
  onUserMessage?: (content: string) => void;
  onInitialTask?: (task: string) => void;

  handleEvent(event: AgentEvent): void;
  setAwaitingTask(waiting: boolean): void;
  setProfile(profile: string): void;
  addHistoryText(text: string, style?: string): void;
  showSuspendedChild(suspended: SuspendedChild): void;
  showResuming(): void;

  switchModel(model: string): void;
  restartSession(): void;
  restartWithProfile(profile: string): void;
  showModelPicker(): void;
  showProfilePicker(): void;
  showContextOverlay(): void;
  showGitOverlay(tab?: GitOverlayTab): void;

  stop(): void;
}
