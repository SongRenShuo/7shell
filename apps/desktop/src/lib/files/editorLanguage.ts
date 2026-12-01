/**
 * Which language a file's name says it is, and the CodeMirror support that draws it.
 *
 * The set is deliberately small. This browser opens files on machines somebody else administers, and
 * the languages that actually show up there are configuration and logs: JSON and YAML for the first,
 * shell for the scripts beside them, and plain text for everything else — a log file has no grammar
 * to highlight and pretending otherwise paints half of it by accident.
 *
 * Every language is loaded through a static import rather than a dynamic one. The editor is one
 * component in a desktop window, the bundle is already a few megabytes, and a `() => import()` here
 * would buy a loading state in the one place a person expects the file to appear at once.
 */
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { LanguageSupport, StreamLanguage } from "@codemirror/language";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { shell } from "@codemirror/legacy-modes/mode/shell";

import { extensionOf } from "@/lib/files/format";

/** The languages this build can highlight. Plain text is the absence of one, not a member. */
export type EditorLanguageId = "json" | "yaml" | "shell" | "properties";

/**
 * What a file name asks to be drawn as.
 *
 * The name decides, because the name is all this side has: the backend reads bytes and reports a
 * size, and sniffing a grammar out of the first line would be a guess that changes as somebody types
 * into it. A name with no extension is plain text — a `Makefile` and a `README` are read, not
 * edited, and colouring them would need a rule per name that this build does not keep.
 */
export function languageOf(name: string): EditorLanguageId | null {
  const extension = extensionOf(name);
  if (extension === null) {
    return null;
  }
  switch (extension) {
    case "json":
    case "jsonc":
    case "json5":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "sh":
    case "bash":
    case "zsh":
    case "ksh":
      return "shell";
    case "conf":
    case "cnf":
    case "cfg":
    case "ini":
    case "properties":
    case "env":
      return "properties";
    default:
      return null;
  }
}

/** The CodeMirror support for one language, or `null` for the plain text a log file is. */
export function languageSupport(language: EditorLanguageId | null): LanguageSupport | null {
  switch (language) {
    case "json":
      return json();
    case "yaml":
      return yaml();
    case "shell":
      return new LanguageSupport(StreamLanguage.define(shell));
    case "properties":
      return new LanguageSupport(StreamLanguage.define(properties));
    default:
      return null;
  }
}
