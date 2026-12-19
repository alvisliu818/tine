import { beforeAll, beforeEach } from "vitest";

// The browser mock is a lazy chunk of the app (ADR 0081). Load its module (not
// the browser core) before each file's tests, so a test that reads a backend
// answer after a tick sees it, as when the mock was imported statically.
beforeAll(async () => {
  // Import after test modules register their own mocks.
  const { loadBrowserMock } = await import("./browserMock");
  await loadBrowserMock();
});

// Tests are written against Tine's legacy autosave defaults. The app's
// manual-save preference now defaults to ON; restore the autosave defaults so
// suites that exercise the debounced save keep working unchanged.
beforeEach(async () => {
  const { setManualSave, setExitEditAutoSave } = await import("./manualSave");
  setManualSave(false);
  setExitEditAutoSave(false);
});
