import { en, type TranslationSchema } from "./en";

export const enGb: TranslationSchema = {
	...en,
	iconsColor: "Icon colour",
	iconsImportDesc: "Preview saved icons and colours. Vault Code’s icons take over when Iconize is disabled.",
	aiChatWelcomeSubtitle: "Summarise notes, explore connections, or generate code.",
	settingsAIAutoCleanDesc: "Automatically move older chat notes to the bin on startup.",
	settingsAIConnectionApiKeyDesc: "Optional. Only needed if your local server requires authorisation.",
	unlinkedMediaDeleteSelected: "Move selected items to the bin",
	unlinkedMediaDeleteConfirmMsg: "Move the selected files to the bin? Selected: {0} ({1}).",
	unlinkedMediaDeleteSingleConfirm: "Move \"{0}\" to the bin?",
	unlinkedMediaDelete: "Move to bin",
	unlinkedMediaDeletedNotice: "Moved to the bin: {0}.",
	kanbanColorCardTitles: "Colour card titles",
};
