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
 *  advances its panel's cumulative sibling-context cycle. */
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
