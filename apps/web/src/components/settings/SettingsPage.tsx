import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { AuthStatus } from "../../lib/auth/session";
import { MOCK_MODE_ENABLED } from "../../lib/auth/mock-mode-flag";
import { MainContent } from "../../lib/MainContent";
import type { ChatDict } from "../../features/chat/i18n";
import { ByokSettings } from "../../features/chat/components/ByokSettings";
import { useDict } from "../../i18n/LocaleProvider";
import { AppPreferences } from "./AppPreferences";
import { DevMockSettings } from "./DevMockSettings";
import { SaveFailureNotice } from "./SaveFailureNotice";

type Props = Readonly<{
  auth: AuthStatus;
  baseUrl: string;
  chat: ChatDict;
  /** The conversation the visitor came from, carried in as `?session=` (#1337). */
  session?: string;
}>;

function SettingsHeader({ session }: Readonly<{ session: string | undefined }>) {
  const settings = useDict().settings;
  return (
    <header className="settings-page__header">
      <Link className="settings-page__back" to="/chat" search={{ session }}><span aria-hidden="true">←</span>{settings.backToChat}</Link>
      <h1>{settings.title}</h1>
      <p>{settings.description}</p>
    </header>
  );
}

function SettingsNav() {
  const settings = useDict().settings;
  return (
    <nav className="settings-page__nav" aria-label={settings.sectionsLabel}>
      <a href="#preferences">{settings.preferencesTitle}</a>
      <a href="#api-key">{settings.apiKeyTitle}</a>
    </nav>
  );
}

type SectionProps = Readonly<{
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}>;

function SettingsSection({ id, title, description, children }: SectionProps) {
  const headingId = `${id}-heading`;
  return (
    <section id={id} className="settings-section" aria-labelledby={headingId}>
      <div className="settings-section__intro"><h2 id={headingId}>{title}</h2><p>{description}</p></div>
      {children}
    </section>
  );
}

function PreferencesSection() {
  const settings = useDict().settings;
  return <SettingsSection id="preferences" title={settings.preferencesTitle} description={settings.preferencesDescription}><AppPreferences /></SettingsSection>;
}

function ApiKeySection({ auth, baseUrl, chat }: Props) {
  const settings = useDict().settings;
  return <SettingsSection id="api-key" title={settings.apiKeyTitle} description={settings.apiKeyDescription}><SaveFailureNotice /><ByokSettings dict={chat} auth={auth} baseUrl={baseUrl} /></SettingsSection>;
}

const LEGAL_LINK = "py-1 font-bold text-muted-fg underline underline-offset-4 hover:text-fg";

/** The doorway footer's legal links, kept here too: a phone never sees that footer. */
function LegalLinks() {
  const landing = useDict().landing;
  return (
    <nav aria-label={landing.footer_nav} className="flex flex-wrap items-center gap-x-3 border-t border-border-soft pt-6 text-sm">
      <Link className={LEGAL_LINK} to="/terms">{landing.terms}</Link>
      <span aria-hidden="true" className="text-muted-fg">·</span>
      <Link className={LEGAL_LINK} to="/privacy">{landing.privacy}</Link>
    </nav>
  );
}

function SettingsContent(props: Props) {
  return (
    <div className="settings-page__layout">
      <SettingsNav />
      <MainContent className="settings-page__content"><PreferencesSection />{MOCK_MODE_ENABLED ? <DevMockSettings auth={props.auth} /> : null}<ApiKeySection {...props} /><LegalLinks /></MainContent>
    </div>
  );
}

/** Dedicated, URL-addressable settings surface; never a modal or drawer. */
export function SettingsPage(props: Props) {
  return (
    <div className="settings-page">
      <SettingsHeader session={props.session} />
      <SettingsContent {...props} />
    </div>
  );
}
