// Blood's TextMate grammar (source.blood), as its own repository ships it for editors
// (github.com/anomalyco/blood, editors/textmate, MIT: see THIRD_PARTY_NOTICES.md). Shiki has no
// grammar for the language, so the file is kept here; to update it, copy the newer
// blood.tmLanguage.json over this one (D546).
import type { LanguageRegistration } from "shiki/core";
import grammar from "./blood.tmLanguage.json";

// Shiki finds a grammar by its name: the language id, not the grammar's display name.
const registration = { ...grammar, name: "blood" } as unknown as LanguageRegistration;

export default [registration];
