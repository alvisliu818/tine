import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { copyGuideIntoGraph, guideRefreshRequest, setGuideRefreshRequest, type GuideRefreshRequest } from "../guide";
import { registerTransientLayer } from "../transientLayers";
import { t } from "../i18n";
import { DialogActions } from "./DialogActions";

/** Review dialog for replacing existing tine-guide/ copies that differ from
 * the bundled Guide. Only checked pages are replaced; missing pages are
 * copied by the same backend call. */
export function GuideRefreshDialog() {
  return <Show when={guideRefreshRequest()} keyed>
    {(request) => <GuideRefreshDialogBody request={request} />}
  </Show>;
}

function GuideRefreshDialogBody(props: { request: GuideRefreshRequest }) {
  const [selected, setSelected] = createSignal(new Set(props.request.preview.differing_pages));
  let root!: HTMLFormElement;
  const close = () => setGuideRefreshRequest(null);
  onMount(() => {
    root.querySelector<HTMLInputElement>("input")?.focus();
    const unregister = registerTransientLayer({
      id: "guide-refresh-dialog",
      root: () => root,
      dismiss: () => { close(); return true; },
    });
    onCleanup(unregister);
  });
  const selectedNames = () => props.request.preview.differing_pages.filter((name) => selected().has(name));
  const toggle = (name: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const replace = selectedNames();
    if (replace.length === 0) return;
    close();
    void copyGuideIntoGraph(props.request.pageName, replace);
  };
  return <div class="modal-overlay" onClick={close}>
    <form
      ref={root}
      class="export-modal guide-refresh-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t("page-guide-refresh-title")}
      onClick={(event) => event.stopPropagation()}
      onSubmit={submit}
    >
      <div class="export-head">{t("page-guide-refresh-title")}</div>
      <p class="guide-refresh-body">{t("page-guide-refresh-body")}</p>
      <Show when={props.request.preview.missing_pages.length > 0}>
        <p class="guide-refresh-missing">
          {t("page-guide-refresh-missing", { count: props.request.preview.missing_pages.length })}
        </p>
      </Show>
      <div class="guide-refresh-list" role="group" aria-label={t("page-guide-refresh-title")}>
        <For each={props.request.preview.differing_pages}>{(name) => <label class="guide-refresh-page">
          <input
            type="checkbox"
            checked={selected().has(name)}
            onChange={(event) => toggle(name, event.currentTarget.checked)}
          />
          <span>{name}</span>
        </label>}</For>
      </div>
      <DialogActions
        cancel={<button type="button" class="export-btn-secondary" onClick={close}>{t("confirm-cancel")}</button>}
        primary={<button type="submit" class="export-btn-primary" disabled={selectedNames().length === 0}>
          {t("page-guide-refresh-replace", { count: selectedNames().length })}
        </button>}
      />
    </form>
  </div>;
}
