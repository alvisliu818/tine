import { t } from "../i18n";
import { settings } from "./settingDefinitions";
import { Field, Toggle } from "./settingsField";
import {
  flatLevelNumbers, flatOutlineArrows, flatOutlineBullets, setFlatLevelNumbers, setFlatOutlineArrows, setFlatOutlineBullets,
} from "../flattenOutlineSetting";

/** The flattened outline's three structure cues, switched independently: level
 *  numbers, level-change arrows, and the bullet dots. */
export function FlattenOutlineSettings() {
  return <div role="group" aria-label={t("settings-ui-flatten-outline-cues")}>
    <Field setting={settings["settings-ui-flatten-outline-numbers"]}>
      <Toggle on={flatLevelNumbers()} onClick={() => setFlatLevelNumbers(!flatLevelNumbers())} />
    </Field>
    <Field setting={settings["settings-ui-flatten-outline-arrows"]}>
      <Toggle on={flatOutlineArrows()} onClick={() => setFlatOutlineArrows(!flatOutlineArrows())} />
    </Field>
    <Field setting={settings["settings-ui-flatten-outline-bullets"]}>
      <Toggle on={flatOutlineBullets()} onClick={() => setFlatOutlineBullets(!flatOutlineBullets())} />
    </Field>
  </div>;
}
