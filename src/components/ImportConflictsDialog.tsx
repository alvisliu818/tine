import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { registerTransientLayer } from "../transientLayers";
import { t } from "../i18n";
import { DialogActions } from "./DialogActions";
import { importMarkdownFolderEntryWithName, importNameFree } from "../importMarkdown";
import type { ImportMarkdownResult, MarkdownImportConflict } from "../backendTypes";

/** One skipped duplicate row: editable page name plus its own Import button.
 * The button is grey and disabled until the new name differs from the existing
 * page and is free in the page inventory; then it is blue and imports that file. */
function ConflictRow(props: { sourceRoot: string; conflict: MarkdownImportConflict }) {
  let alive = true;
  const [name, setName] = createSignal(props.conflict.page_name);
  const [available, setAvailable] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let checkSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const trimmed = () => name().trim();
  const changed = () => trimmed().length > 0 && trimmed() !== props.conflict.page_name;
  const canImport = () => !busy() && !done() && changed() && available() && !checking();

  const checkName = (value: string) => {
    if (timer) clearTimeout(timer);
    const seq = ++checkSeq;
    if (!value || value === props.conflict.page_name) {
      setChecking(false);
      setAvailable(false);
      setError(null);
      return;
    }
    setChecking(true);
    timer = setTimeout(() => {
      if (!alive || seq !== checkSeq) return;
      const free = importNameFree(value);
      setChecking(false);
      setAvailable(free);
      setError(free ? null : t("import-rename-name-exists"));
    }, 120);
  };

  onCleanup(() => {
    alive = false;
    if (timer) clearTimeout(timer);
  });

  const importRow = async () => {
    if (!canImport()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importMarkdownFolderEntryWithName(
        props.sourceRoot,
        props.conflict.relative,
        trimmed(),
      );
      if (!alive) return;
      if (result && result.pages_imported > 0) {
        setDone(true);
        setAvailable(false);
        return;
      }
      setAvailable(false);
      if (result && result.pages_failed > 0) {
        setError(t("import-markdown-failed", { detail: result.warnings[0] ?? String(result.pages_failed) }));
      } else {
        setError(t("import-rename-name-exists"));
      }
    } catch (failure) {
      if (alive) setError(t("import-markdown-failed", { detail: String(failure) }));
    } finally {
      if (alive) setBusy(false);
    }
  };

  return (
    <div class="import-conflict-row" classList={{ "import-conflict-done": done() }}>
      <div class="import-conflict-source" title={props.conflict.relative}>{props.conflict.relative}</div>
      <div class="import-conflict-original">
        {t("import-conflicts-original", { name: props.conflict.page_name })}
      </div>
      <div class="import-conflict-controls">
        <input
          class="settings-input"
          type="text"
          value={name()}
          disabled={busy() || done()}
          aria-label={t("import-rename-label")}
          onInput={(event) => {
            const value = event.currentTarget.value;
            setName(value);
            checkName(value.trim());
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void importRow();
            }
          }}
        />
        <button
          type="button"
          class="export-btn-primary import-rename-import"
          disabled={!canImport()}
          onClick={() => void importRow()}
        >
          {done()
            ? t("import-conflicts-imported")
            : busy()
              ? t("import-rename-importing")
              : t("import-markdown-import")}
        </button>
      </div>
      <Show when={changed() && checking()}>
        <p class="import-rename-hint" role="status">{t("import-rename-checking")}</p>
      </Show>
      <Show when={error()}>
        {message => <p class="import-rename-error" role="alert">{message()}</p>}
      </Show>
      <Show when={done()}>
        <p class="import-rename-hint" role="status">{t("import-conflicts-imported")}</p>
      </Show>
    </div>
  );
}

const IMPORT_CONFLICTS_PAGE_SIZE = 100;
const IMPORT_CONFLICTS_PAGE_STEP = 200;

/** Result dialog for a folder import that skipped duplicate page names: each
 * skipped file can be renamed and imported individually. */
export function ImportConflictsDialog(props: {
  sourceRoot: string;
  result: ImportMarkdownResult;
  onClose: () => void;
}) {
  let alive = true;
  let root!: HTMLDivElement;
  const [visibleLimit, setVisibleLimit] = createSignal(IMPORT_CONFLICTS_PAGE_SIZE);
  const visibleConflicts = createMemo(() => props.result.conflicts.slice(0, visibleLimit()));
  const hiddenConflicts = () => Math.max(0, props.result.conflicts.length - visibleConflicts().length);
  const close = () => { if (alive) props.onClose(); };
  onMount(() => {
    const unregister = registerTransientLayer({
      id: "import-conflicts-dialog",
      root: () => root,
      dismiss: () => { close(); return true; },
    });
    onCleanup(() => {
      alive = false;
      unregister();
    });
  });

  return <div class="modal-overlay" onClick={close}>
    <div ref={root} class="export-modal import-conflicts-modal" role="dialog" aria-modal="true"
      aria-label={t("import-conflicts-title")} onClick={e => e.stopPropagation()}>
      <div class="export-head">{t("import-conflicts-title")}</div>
      <p class="import-rename-message">
        {t("import-conflicts-summary", {
          imported: props.result.pages_imported,
          conflicts: props.result.conflicts.length,
        })}
      </p>
      <div class="import-conflicts-list">
        <For each={visibleConflicts()}>
          {(conflict) => <ConflictRow sourceRoot={props.sourceRoot} conflict={conflict} />}
        </For>
        <Show when={hiddenConflicts() > 0}>
          <button
            type="button"
            class="settings-btn import-conflicts-show-more"
            data-import-conflicts-show-more
            onClick={() => setVisibleLimit((current) => current + IMPORT_CONFLICTS_PAGE_STEP)}
          >
            {t("import-conflicts-show-more", { count: String(Math.min(IMPORT_CONFLICTS_PAGE_STEP, hiddenConflicts())) })}
          </button>
        </Show>
      </div>
      <DialogActions
        primary={<button type="button" class="export-btn-secondary" onClick={close}>{t("import-conflicts-close")}</button>}
      />
    </div>
  </div>;
}
