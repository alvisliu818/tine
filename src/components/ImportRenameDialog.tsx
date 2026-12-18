import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { backend } from "../backend";
import { bindingOwner, readOwned } from "../owned";
import { registerTransientLayer } from "../transientLayers";
import { t } from "../i18n";
import { DialogActions } from "./DialogActions";

/** Duplicate-name import dialog: the source file's default page name already
 * exists, so the user picks another name. The Import button stays grey and
 * disabled until the typed name differs from the original and resolves to an
 * absent page; then it turns blue and submits the import under that name. */
export function ImportRenameDialog(props: {
  path: string;
  originalName: string;
  onClose: () => void;
  onImport: (name: string) => Promise<boolean>;
}) {
  let alive = true;
  const owner = bindingOwner(() => alive);
  const [name, setName] = createSignal(props.originalName);
  const [available, setAvailable] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let checkSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let root!: HTMLFormElement;
  let input!: HTMLInputElement;

  const trimmed = () => name().trim();
  const changed = () => trimmed().length > 0 && trimmed() !== props.originalName;
  const canImport = () => !busy() && changed() && available() && !checking();

  const checkName = (value: string) => {
    if (timer) clearTimeout(timer);
    const seq = ++checkSeq;
    if (!value || value === props.originalName) {
      setChecking(false);
      setAvailable(false);
      setError(null);
      return;
    }
    setChecking(true);
    timer = setTimeout(async () => {
      try {
        const result = await readOwned(owner, backend().resolvePage(value, "page"));
        if (!alive || seq !== checkSeq) return;
        setChecking(false);
        if (result.kind === "stale") return;
        const free = result.value.kind === "absent";
        setAvailable(free);
        setError(free ? null : t("import-rename-name-exists"));
      } catch (failure) {
        if (!alive || seq !== checkSeq) return;
        setChecking(false);
        setAvailable(false);
        setError(t("import-markdown-failed", { detail: String(failure) }));
      }
    }, 120);
  };

  const close = () => { if (!busy()) props.onClose(); };
  onMount(() => {
    input.focus();
    input.select();
    const unregister = registerTransientLayer({
      id: "import-rename-dialog",
      root: () => root,
      dismiss: () => { close(); return true; },
    });
    onCleanup(() => {
      alive = false;
      if (timer) clearTimeout(timer);
      unregister();
    });
  });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!canImport()) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await props.onImport(trimmed());
      if (ok && alive) props.onClose();
    } catch (failure) {
      if (alive) setError(t("import-markdown-failed", { detail: String(failure) }));
    } finally {
      if (alive) setBusy(false);
    }
  };

  return <div class="modal-overlay" onClick={close}>
    <form ref={root} class="export-modal import-rename-modal" role="dialog" aria-modal="true"
      aria-label={t("import-rename-title")} onClick={e => e.stopPropagation()} onSubmit={submit}>
      <div class="export-head">{t("import-rename-title")}</div>
      <p class="import-rename-message">{t("import-rename-message", { name: props.originalName })}</p>
      <label class="import-rename-field">
        <span>{t("import-rename-label")}</span>
        <input
          ref={input}
          class="settings-input"
          type="text"
          value={name()}
          disabled={busy()}
          aria-label={t("import-rename-label")}
          onInput={(event) => {
            const value = event.currentTarget.value;
            setName(value);
            checkName(value.trim());
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
        />
      </label>
      <Show when={changed() && checking()}>
        <p class="import-rename-hint" role="status">{t("import-rename-checking")}</p>
      </Show>
      <Show when={error()}>
        {message => <p class="import-rename-error" role="alert">{message()}</p>}
      </Show>
      <DialogActions
        cancel={<button type="button" class="export-btn-secondary" disabled={busy()} onClick={close}>{t("import-markdown-cancel")}</button>}
        primary={
          <button type="submit" class="export-btn-primary import-rename-import" disabled={!canImport()}>
            {busy() ? t("import-rename-importing") : t("import-markdown-import")}
          </button>
        }
      />
    </form>
  </div>;
}
