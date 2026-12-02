import { defaultSiteSettings, siteSettingsPath, type SiteSettings } from "../../../../packages/site-settings";
import { Workbench } from "../../components/workbench";

export const dynamic = "force-dynamic";

async function readSiteSettings(): Promise<SiteSettings> {
  const origin = (process.env.API_ORIGIN ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  try {
    const response = await fetch(origin + "/api/v1" + siteSettingsPath, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1500),
    });
    if (response.ok) return await response.json() as SiteSettings;
  } catch {
    // The web console can load its default identity during an API outage.
  }
  return defaultSiteSettings;
}

export default async function Page() {
  return <Workbench initialSiteSettings={await readSiteSettings()} />;
}
