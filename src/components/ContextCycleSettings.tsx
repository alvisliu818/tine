import { For, type JSX } from "solid-js";
import { t } from "../i18n";
import { settings } from "./settingDefinitions";
import { Field } from "./settingsField";
import {
  CONTEXT_CYCLE_MAX_COUNT, CONTEXT_CYCLE_MAX_STEPS, contextCycle, setContextCycle,
  type ContextCycleDirection, type ContextCycleStep,
} from "../contextCycleSetting";

/** Settings → Appearance: edit the ordered click cycle behind both panels'
 *  Show context buttons (each row is one click: direction and node count). */
export function ContextCycleSettings(): JSX.Element {
  const steps = () => contextCycle();
  const update = (next: ContextCycleStep[]) => setContextCycle(next);
  const change = (index: number, patch: Partial<ContextCycleStep>) => {
    update(steps().map((step, at) => at === index ? { ...step, ...patch } : step));
  };
  return <Field setting={settings["settings-ui-context-cycle"]}>
    <div class="context-cycle-editor" role="group" aria-label={t("settings-ui-context-cycle-steps")}>
      <For each={steps()}>
        {(step, index) => {
          const number = () => index() + 1;
          return <div class="context-cycle-row">
            <span class="context-cycle-index">{t("settings-ui-context-cycle-click", { index: number() })}</span>
            <select class="settings-select" aria-label={t("settings-ui-context-cycle-direction", { index: number() })}
              value={step.direction}
              onChange={(event) => change(index(), { direction: event.currentTarget.value as ContextCycleDirection })}>
              <option value="below">{t("context-direction-below")}</option>
              <option value="above">{t("context-direction-above")}</option>
              <option value="both">{t("context-direction-both")}</option>
            </select>
            <input class="settings-input context-cycle-count" type="number" min="1" max={CONTEXT_CYCLE_MAX_COUNT} step="1"
              aria-label={t("settings-ui-context-cycle-count", { index: number() })}
              value={step.count}
              onChange={(event) => {
                const next = Math.round(Number(event.currentTarget.value));
                if (Number.isFinite(next) && next >= 1) change(index(), { count: Math.min(CONTEXT_CYCLE_MAX_COUNT, next) });
                else event.currentTarget.value = String(step.count);
              }} />
            <span class="context-cycle-unit">{t("context-nodes")}</span>
            <button type="button" class="settings-btn context-cycle-remove" disabled={steps().length <= 1}
              aria-label={t("settings-ui-context-cycle-remove", { index: number() })}
              onClick={() => update(steps().filter((_, at) => at !== index()))}>×</button>
          </div>;
        }}
      </For>
      <button type="button" class="settings-btn context-cycle-add" disabled={steps().length >= CONTEXT_CYCLE_MAX_STEPS}
        onClick={() => update([...steps(), { direction: "below", count: 10 }])}>
        {t("settings-ui-context-cycle-add")}
      </button>
    </div>
  </Field>;
}
