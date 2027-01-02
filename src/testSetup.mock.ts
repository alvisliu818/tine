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
// suites that exercise the debounced save keep working unchanged. Seeded
// through the mock module, not the setting's setter: that persists through
// `backend()`, which would choose the backend (the browser mock) before a test
// that installs the Tauri runtime in its own body asks for it. A test that
// mounts the app loads the choices back at startup, so the mock's device store
// holds the same defaults.
beforeEach(async () => {
  const [{ resetBackgroundAutoSaveForTests, resetExitEditAutoSaveForTests, resetManualSaveForTests }, { loadBrowserMock }] =
    await Promise.all([import("./manualSave"), import("./browserMock")]);
  const mock = await loadBrowserMock();
  resetManualSaveForTests(false, mock.seedMockAppBool);
  resetExitEditAutoSaveForTests(false, mock.seedMockAppBool);
  resetBackgroundAutoSaveForTests(false, mock.seedMockAppBool);
});
