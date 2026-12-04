import { redirect } from "next/navigation";
import { Workbench } from "../../components/workbench";
import { releaseRecordsPath } from "../../components/workspace-tabs";
import { readSession, readSiteSettings } from "../../lib/console-bootstrap";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ view?: string[] }> }) {
  const { view } = await params;
  if (view?.length === 1 && view[0] === "deployments") redirect(releaseRecordsPath);
  const [settings, bootstrap] = await Promise.all([readSiteSettings(), readSession()]);
  return <Workbench initialSiteSettings={settings} initialSession={bootstrap.session} initialWorkspaceId={bootstrap.workspaceId} />;
}
