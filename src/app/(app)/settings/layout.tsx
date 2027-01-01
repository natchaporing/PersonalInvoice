import { commercialMode } from "@/lib/mode";
import { PageHeader } from "@/components/app-ui";
import { getMessages } from "@/lib/i18n/server";
import { mcpEnabled } from "@/lib/mcp/crypto";
import { SettingsTabs } from "./settings-tabs";

export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  const m = await getMessages();
  return (
    <>
      <PageHeader title={m.settings.title} subtitle={commercialMode() ? m.settings.subtitle : m.settings.subtitlePersonal} />
      <SettingsTabs billing={commercialMode()} connections={mcpEnabled()} />
      {children}
    </>
  );
}
