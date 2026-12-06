/**
 * The editor's own keys, read from the settings page.
 *
 * Both surfaces that hold an editor answer the same save and submit bindings, and neither binding
 * is fixed: a person may replace either on the settings page, and on a Mac the modifier is Command
 * rather than Ctrl. Reading them in one place is what keeps the dialog and the window from
 * disagreeing about which key saves.
 *
 * A composable rather than a table so the stores are read reactively: a binding changed while an
 * editor is open is in force for the next press, not the next mount.
 */
import { computed } from "vue";

import { matchesShortcut } from "@/lib/shortcuts/binding";
import { resolveBindings } from "@/lib/shortcuts/registry";
import { useAppStore } from "@/stores/app";
import { usePreferencesStore } from "@/stores/preferences";

/**
 * What a key press asks for.
 *
 * `submit` is "save and leave" where there is somewhere to leave (the dialog closes), and "save"
 * where there is not (the window keeps the tab). The action names the intent; what it means is the
 * surface's own rule.
 */
export type EditorShortcutAction = "save" | "submit";

export function useEditorShortcuts() {
  const app = useAppStore();
  const preferences = usePreferencesStore();
  const bindings = computed(() => resolveBindings(preferences.keybindings));

  /** Which action a key press names, or null for a key the editor keeps for itself. */
  function actionOf(event: KeyboardEvent): EditorShortcutAction | null {
    if (matchesShortcut(event, bindings.value["editor.save"], app.platform)) {
      return "save";
    }
    if (matchesShortcut(event, bindings.value["editor.submit"], app.platform)) {
      return "submit";
    }
    return null;
  }

  return { bindings, actionOf };
}
