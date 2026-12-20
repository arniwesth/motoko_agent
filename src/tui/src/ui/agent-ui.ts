// src/tui/src/ui/agent-ui.ts
//
// Live @oh-my-pi/pi-tui AgentUI implementation for Motoko.
// Renders one reactive TSP surface natively inside Tern and via @oh-my-pi/pi-tui's
// synchronized ANSI terminal backend everywhere else (including herdr).

import { effect, signal, startHost, type Host } from "@oh-my-pi/pi-tui";
import { installNativeStylesheet } from "@oh-my-pi/pi-tui/native/stylesheets";
import { reportRunState as reportRunStateToHerdr } from "../herdr-agent-state.js";
import { fetchDynamicModelsFromEnv } from "../models.js";
import { formatProcessMemory, MemorySampler } from "../process-memory.js";
import type { AgentEvent, RuntimeProcess, SuspendedChild } from "../runtime-process.js";
import type { MotokoUI, MotokoUIOptions } from "./contract.js";
import { collectGitSummary, type GitOverlayTab } from "./git-inspect.js";
import { handleGlobalKey } from "./keybindings.js";
import { MotokoUIStore } from "./store.js";
import { TernStatusReporter } from "./tern-status.js";
import { ensureTernAilangSyntaxInstalled } from "./tern-syntax.js";
import { MOTOKO_SURFACE_CSS, resolvePiTuiTheme } from "./theme.js";
import { createMotokoSurface, type MotokoSurfaceHandle } from "./views/AppSurface.js";

const POLL_INTERVAL_MS = 2000;

export class AgentUI implements MotokoUI {
  readonly store: MotokoUIStore;
  private readonly ternStatus: TernStatusReporter;
  private readonly surfaceHandle: MotokoSurfaceHandle;
  private readonly runtimeMemory = new MemorySampler();
  private readonly hasTray = signal(false);
  private readonly checkoutShown = signal(false);
  private host: Host | undefined;
  private hostStopped = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly sigintListener: () => void;

  constructor(options: MotokoUIOptions = {}) {
    const gitSummary = collectGitSummary();
    const branch = gitSummary?.branch ?? "";

    this.ternStatus = new TernStatusReporter();
    this.store = new MotokoUIStore(options, {
      branch,
      gitSummary,
      onRunState: (state) => {
        reportRunStateToHerdr(state);
        this.ternStatus.report(state);
        if (state === "done" || state === "error" || state === "suspended") {
          this.store.refreshGitSummary();
        }
      },
    });

    this.store.onRequestModelPicker = () => this.showModelPicker();
    this.store.onRequestProfilePicker = () => this.showProfilePicker();

    this.surfaceHandle = createMotokoSurface(this.store, {
      uiFacade: this,
      hasTray: this.hasTray,
      checkoutShown: this.checkoutShown,
    });

    installNativeStylesheet("motoko", MOTOKO_SURFACE_CSS);

    this.sigintListener = () => this.onAbort?.();
    process.on("SIGINT", this.sigintListener);

    const nativeEnabled =
      process.env.MOTOKO_TERN_UI !== "0" &&
      process.env.PI_TUI_NATIVE !== "0";

    void startHost({
      surface: this.surfaceHandle.surface,
      theme: resolvePiTuiTheme(),
      title: "motoko",
      surfaceTitle: "motoko",
      role: "omp.session",
      version: options.version,
      native: nativeEnabled,
      onKey: (key) => handleGlobalKey(key, this.store),
    })
      .then((host) => {
        if (this.hostStopped) {
          void host.stop();
          return;
        }
        this.host = host;
        let syntaxChecked = false;
        effect(() => {
          this.hasTray.set(host.feature("tray"));
          this.checkoutShown.set(host.checkoutShown());
          if (host.native && !syntaxChecked) {
            syntaxChecked = true;
            const res = ensureTernAilangSyntaxInstalled();
            if (res.status === "installed" || res.status === "updated") {
              this.store.showToast(
                `${res.status === "installed" ? "Installed" : "Updated"} AILANG syntax for Tern — run \`tern restart\` once to enable native AILANG colors.`,
                "info",
              );
            }
          }
        });
        this.surfaceHandle.focusEditor();
      })
      .catch((err) => {
        // Best-effort diagnostic if terminal initialization fails.
        process.stderr.write(`[motoko-ui] startHost failed: ${String(err)}\n`);
      });

    // Low-frequency telemetry poll (2s, not 150ms): Tern clocks spinners & elapsed natively.
    this.pollTimer = setInterval(() => {
      if (this.store.isWaiting()) {
        this.store.checkSlowHint();
      }
      const mem = this.runtimeMemory.poll(this.store.runtimeProcess?.pid);
      this.store.memoryLabel.set(mem ? formatProcessMemory(mem) : "");
    }, POLL_INTERVAL_MS);
    this.pollTimer.unref?.();
  }

  get runtimeProcess(): RuntimeProcess | undefined {
    return this.store.runtimeProcess;
  }
  set runtimeProcess(rp: RuntimeProcess | undefined) {
    this.store.runtimeProcess = rp;
  }

  get suspendedChild(): SuspendedChild | undefined {
    return this.store.suspendedChild;
  }
  set suspendedChild(sc: SuspendedChild | undefined) {
    this.store.suspendedChild = sc;
  }

  get onModelChange(): ((model: string) => void) | undefined {
    return this.store.onModelChange;
  }
  set onModelChange(fn: ((model: string) => void) | undefined) {
    this.store.onModelChange = fn;
  }

  get onAbort(): (() => void) | undefined {
    return this.store.onAbort;
  }
  set onAbort(fn: (() => void) | undefined) {
    this.store.onAbort = fn;
  }

  get onInterrupt(): (() => void) | undefined {
    return this.store.onInterrupt;
  }
  set onInterrupt(fn: (() => void) | undefined) {
    this.store.onInterrupt = fn;
  }

  get onRestart(): ((profile?: string) => void) | undefined {
    return this.store.onRestart;
  }
  set onRestart(fn: ((profile?: string) => void) | undefined) {
    this.store.onRestart = fn;
  }

  get onShowProfiles(): (() => void) | undefined {
    return this.store.onShowProfiles;
  }
  set onShowProfiles(fn: (() => void) | undefined) {
    this.store.onShowProfiles = fn;
  }

  get onUserMessage(): ((content: string) => void) | undefined {
    return this.store.onUserMessage;
  }
  set onUserMessage(fn: ((content: string) => void) | undefined) {
    this.store.onUserMessage = fn;
  }

  get onInitialTask(): ((task: string) => void) | undefined {
    return this.store.onInitialTask;
  }
  set onInitialTask(fn: ((task: string) => void) | undefined) {
    this.store.onInitialTask = fn;
  }

  handleEvent(event: AgentEvent): void {
    this.store.handleEvent(event);
  }

  setAwaitingTask(waiting: boolean): void {
    this.store.setAwaitingTask(waiting);
  }

  setProfile(profile: string): void {
    this.store.setProfile(profile);
  }

  addHistoryText(text: string, style?: string): void {
    this.store.addHistoryText(text, style);
  }

  showSuspendedChild(suspended: SuspendedChild): void {
    this.store.showSuspendedChild(suspended);
    this.surfaceHandle.focusEditor();
  }

  showResuming(): void {
    this.store.showResuming();
  }

  switchModel(model: string): void {
    this.store.switchModel(model);
  }

  restartSession(): void {
    this.store.restartSession();
  }

  restartWithProfile(profile: string): void {
    this.store.restartWithProfile(profile);
  }

  showModelPicker(): void {
    this.store.openModelPicker([], true);
    void fetchDynamicModelsFromEnv().then((models) => {
      // Only update if the user didn't close the picker while loading.
      if (this.store.picker()?.kind === "model") {
        this.store.openModelPicker(models, false);
      }
    });
  }

  showProfilePicker(): void {
    void import("../profiles.js").then(({ fetchAvailableProfiles, currentProfile }) => {
      const profiles = fetchAvailableProfiles();
      if (profiles.length === 0) {
        this.store.addHistoryText("No profiles found in .motoko/config/", "dim");
        return;
      }
      this.store.openProfilePicker(profiles, currentProfile());
    });
  }

  showContextOverlay(): void {
    this.store.openContextOverlay();
  }

  showGitOverlay(tab?: GitOverlayTab): void {
    this.store.openGitOverlay(tab);
  }

  stop(): void {
    if (this.hostStopped) return;
    this.hostStopped = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    process.off("SIGINT", this.sigintListener);
    this.ternStatus.release();
    if (this.host) {
      void this.host.stop();
      this.host = undefined;
    }
    this.surfaceHandle.surface.dispose();
  }
}
