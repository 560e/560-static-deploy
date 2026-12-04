import { Workbench } from "../../components/workbench";
import { initialAppearanceScript, readSession, readSiteSettings } from "../../lib/console-bootstrap";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [settings, bootstrap] = await Promise.all([readSiteSettings(), readSession()]);
  return <>
    <script dangerouslySetInnerHTML={{ __html: initialAppearanceScript(settings.appearance) }} />
    <Workbench initialSiteSettings={settings} initialSession={bootstrap.session} initialWorkspaceId={bootstrap.workspaceId} />
  </>;
}
