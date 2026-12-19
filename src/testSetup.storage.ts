// Node 22+ predefines `localStorage` on the global; without --localstorage-file
// it reads as undefined, and vitest leaves a key that is already in the global
// alone (populateGlobal: `if (k in global) return false`), so a DOM-environment
// file no longer gets jsdom's storage. Hand it back: the document's own window
// (read past vitest's `defaultView` override, which points at the test global)
// holds the storage those files always had, `Storage.prototype` spies included.
// Node-environment files have no document and keep what Node gives them.
if (typeof document !== "undefined") {
  const view = Object.getOwnPropertyDescriptor(Document.prototype, "defaultView")?.get?.call(document) as Window | null;
  let override: Storage | undefined;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => override ?? view?.localStorage,
    set: (storage: Storage) => { override = storage; },
  });
}
