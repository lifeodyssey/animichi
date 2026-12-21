/**
 * The account feature's public seam (FE-T3C): the in-place settings dialog,
 * the saved-route library, and the pure helpers hosts compose them with.
 * Everything behind this boundary is pure-props — no storage, no network,
 * no router of its own.
 */

export { SettingsDialog } from "./SettingsDialog";
export type { SettingsDialogProps } from "./SettingsDialog";
export { ByokSection } from "./ByokSection";
export type { ByokFormValues, ByokSectionProps } from "./ByokSection";
export { ThemeSection } from "./ThemeSection";
export type { ThemeSectionProps } from "./ThemeSection";
export { LanguageSection } from "./LanguageSection";
export type { LanguageSectionProps } from "./LanguageSection";
export { AccountSection } from "./AccountSection";
export type { AccountSectionProps, AccountView } from "./AccountSection";
export { SavedRouteLibraryView } from "./SavedRouteLibraryView";
export type { LibraryState, SavedRouteLibraryViewProps } from "./SavedRouteLibraryView";
export { defaultModelFor, failureCopyKey, modelAfterProviderSwitch, providerCopyKey } from "./lib/byok-view";
export type { ByokCredentialStatus, ByokFailureKind } from "./lib/byok-view";
export { formatUpdatedAt, rowFromWire } from "./lib/saved-route-rows";
export type { SavedRouteRow } from "./lib/saved-route-rows";
export { ACCOUNT_COPY, accountCopy, copyRecord } from "./copy";
export type { AccountCopyKey } from "./copy";
