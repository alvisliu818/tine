import type { JSX } from "solid-js";
import { t } from "../i18n";
import type { ContextCycleState, ContextCycleStep } from "../contextCycleSetting";

/** The next click's action, shown in the button's title. */
export function contextStepLabel(step: ContextCycleStep): string {
  const key = step.direction === "above"
    ? "context-step-above"
    : step.direction === "below" ? "context-step-below" : "context-step-both";
  return t(key, { count: step.count });
}

/** "Show context" button shared by the references and query panels. Each click
 *  advances its link's cumulative sibling-context cycle and writes it to the
 *  link block's `tine.context` property. */
export function ContextCycleButton(props: { state: ContextCycleState; disabled?: boolean }): JSX.Element {
  const label = () => {
    const step = props.state.nextStep();
    return step ? t("context-show-title", { next: contextStepLabel(step) }) : t("context-show");
  };
  return <button type="button" class="context-cycle-button" data-context-cycle-button
    disabled={props.disabled} title={label()} aria-label={label()}
    onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      props.state.advance();
    }}>
    {t("context-show")}
  </button>;
}

/** Sits beside Show context: reverses one cycle layer per click until the
 *  link block's context property is gone. */
export function ContextCancelButton(props: { state: ContextCycleState; disabled?: boolean }): JSX.Element {
  const label = () => t("context-cancel-title");
  return <button type="button" class="context-cycle-button context-cycle-cancel" data-context-cancel-button
    disabled={props.disabled ?? !props.state.canCancel()} title={label()} aria-label={label()}
    onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      props.state.cancel();
    }}>
    {t("context-cancel")}
  </button>;
}
