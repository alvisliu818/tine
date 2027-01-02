/** Auto-save when the native window moves to the background.
 *
 *  On desktop, switching to another application fires Tauri's native window
 *  focus change without reliably changing document.visibilityState (the window
 *  is still visible, just unfocused). Listen for that focus loss and save the
 *  dirty snapshot silently when the user enabled the background auto-save
 *  switch. Saves do not consult the exit-app confirmation switch: going to the
 *  background is not quitting. */
export interface BackgroundAutosaveDeps {
  enabled(): boolean;
  save(): void | Promise<void>;
  subscribe(hooks: { focusLost(): void }): Promise<() => void> | (() => void);
}

export function installBackgroundAutosave(options: BackgroundAutosaveDeps): () => void {
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let inFlight = false;

  const save = async () => {
    if (disposed || inFlight || !options.enabled()) return;
    inFlight = true;
    try {
      await options.save();
    } catch {
      console.error("Background auto-save failed");
    } finally {
      inFlight = false;
    }
  };

  const hooks = {
    focusLost: () => {
      if (disposed) return;
      void save();
    },
  };

  try {
    const result = options.subscribe(hooks);
    if (typeof (result as Promise<() => void>)?.then === "function") {
      void (result as Promise<() => void>)
        .then((cleanup) => { if (disposed) cleanup(); else unsubscribe = cleanup; })
        .catch(() => console.error("Background auto-save listener failed"));
    } else {
      unsubscribe = result as () => void;
    }
  } catch {
    console.error("Background auto-save listener failed");
  }

  return () => {
    disposed = true;
    try { unsubscribe?.(); } catch { /* cleanup */ }
    unsubscribe = undefined;
  };
}
