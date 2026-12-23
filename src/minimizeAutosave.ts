/** Auto-save when the native window is minimized.
 *
 *  A Tauri window minimized from the taskbar does not reliably fire the
 *  document visibility events that backgroundFlush relies on, so listen to the
 *  native resize/focus signals and ask the window whether it is minimized.
 *  Windows/Linux report a resize on minimize; macOS miniaturizes without one,
 *  so losing focus schedules one settled check there. Saves are silent and do
 *  not consult the exit-app confirmation switch: minimizing is not quitting. */
export interface MinimizeAutosaveDeps {
  enabled(): boolean;
  isMinimized(): Promise<boolean>;
  save(): void | Promise<void>;
  subscribe(hooks: { minimized(): void; focusLost(): void }): Promise<() => void> | (() => void);
  /** Delay before checking a focus loss (macOS miniaturize settles after the
   *  focus event); overridable for tests. */
  focusSettleMs?: number;
}

export function installMinimizeAutosave(options: MinimizeAutosaveDeps): () => void {
  const focusSettleMs = options.focusSettleMs ?? 500;
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;

  const check = async () => {
    if (disposed || inFlight || !options.enabled()) return;
    let minimized = false;
    try {
      minimized = await options.isMinimized();
    } catch {
      return; // window closing or native window unavailable
    }
    if (disposed || inFlight || !minimized || !options.enabled()) return;
    inFlight = true;
    try {
      await options.save();
    } catch {
      console.error("Minimize auto-save failed");
    } finally {
      inFlight = false;
    }
  };

  const hooks = {
    minimized: () => { void check(); },
    focusLost: () => {
      if (disposed) return;
      if (focusTimer !== undefined) clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        focusTimer = undefined;
        void check();
      }, focusSettleMs);
    },
  };

  try {
    const result = options.subscribe(hooks);
    if (typeof (result as Promise<() => void>)?.then === "function") {
      void (result as Promise<() => void>)
        .then((cleanup) => { if (disposed) cleanup(); else unsubscribe = cleanup; })
        .catch(() => console.error("Minimize auto-save listener failed"));
    } else {
      unsubscribe = result as () => void;
    }
  } catch {
    console.error("Minimize auto-save listener failed");
  }

  return () => {
    disposed = true;
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    focusTimer = undefined;
    try { unsubscribe?.(); } catch { /* cleanup */ }
    unsubscribe = undefined;
  };
}
