import { settings } from "./settingDefinitions";
import { Field, Toggle } from "./settingsField";
import { manualSave, setManualSave, exitEditAutoSave, setExitEditAutoSave, exitAppAutoSave, setExitAppAutoSave, minimizeAutoSave, setMinimizeAutoSave, backgroundAutoSave, setBackgroundAutoSave } from "../manualSave";
import { trimBlockBlankLines, trimBlockLineSpaces, setTrimBlockBlankLines, setTrimBlockLineSpaces } from "../blockTrimSettings";

/** When a page is written, and what a save or a Markdown import removes from a
 *  block's text. Kept out of Settings.tsx, whose size is ratcheted. */
export function SaveSettings() {
  return (
    <>
      <Field setting={settings["settings-manual-save"]}>
        <Toggle on={manualSave()} onClick={() => setManualSave(!manualSave())} />
      </Field>
      <Field setting={settings["settings-exit-edit-autosave"]}>
        <Toggle on={exitEditAutoSave()} onClick={() => setExitEditAutoSave(!exitEditAutoSave())} />
      </Field>
      <Field setting={settings["settings-exit-app-autosave"]}>
        <Toggle on={exitAppAutoSave()} onClick={() => setExitAppAutoSave(!exitAppAutoSave())} />
      </Field>
      <Field setting={settings["settings-minimize-autosave"]}>
        <Toggle on={minimizeAutoSave()} onClick={() => setMinimizeAutoSave(!minimizeAutoSave())} />
      </Field>
      <Field setting={settings["settings-background-autosave"]}>
        <Toggle on={backgroundAutoSave()} onClick={() => setBackgroundAutoSave(!backgroundAutoSave())} />
      </Field>
      <Field setting={settings["settings-trim-block-blank-lines"]}>
        <Toggle on={trimBlockBlankLines()} onClick={() => setTrimBlockBlankLines(!trimBlockBlankLines())} />
      </Field>
      <Field setting={settings["settings-trim-block-line-spaces"]}>
        <Toggle on={trimBlockLineSpaces()} onClick={() => setTrimBlockLineSpaces(!trimBlockLineSpaces())} />
      </Field>
    </>
  );
}
