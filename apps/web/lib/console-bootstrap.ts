import { cookies } from "next/headers";
import { cache } from "react";
import { accentColorPattern, defaultSiteAppearance, defaultSiteSettings, displayModes, siteSettingsPath, type SiteAppearance, type SiteSettings } from "../../../packages/site-settings";
import { themeInk } from "./appearance";
import type { Session } from "./models";

const sessionCookie = "deploy560_session";
const workspacePreferenceCookie = "deploy560-workspace";

function readApi(path: string, headers?: HeadersInit) {
  const origin = (process.env.API_ORIGIN ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  return fetch(origin + "/api/v1" + path, {
    headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1500),
  });
}

export const readSiteSettings = cache(async (): Promise<SiteSettings> => {
  try {
    const response = await readApi(siteSettingsPath);
    if (response.ok) return await response.json() as SiteSettings;
  } catch {
    // The console keeps its default branding while the API is unavailable.
  }
  return defaultSiteSettings;
});

export async function readSession() {
  const jar = await cookies();
  const token = jar.get(sessionCookie)?.value;
  if (!token) return { session: null };
  try {
    const response = await readApi("/auth/session", { Cookie: sessionCookie + "=" + encodeURIComponent(token) });
    if (response.status === 401) return { session: null };
    if (response.ok) {
      const session: Session = await response.json();
      const preferred = jar.get(workspacePreferenceCookie)?.value;
      const workspaceId = session.workspaces.find(workspace => workspace.id === preferred)?.id;
      return { session, workspaceId };
    }
  } catch {
    // The browser retries when the server cannot verify the session.
  }
  return {};
}

export function initialAppearanceScript(appearance: SiteAppearance | undefined) {
  const current = appearance ?? defaultSiteAppearance;
  const color = accentColorPattern.test(current.accentColor) ? current.accentColor : defaultSiteAppearance.accentColor;
  const mode = displayModes.includes(current.defaultMode) ? current.defaultMode : defaultSiteAppearance.defaultMode;
  return `(() => {
    let mode = ${JSON.stringify(mode)};
    try {
      const stored = localStorage.getItem("560deploy-theme");
      if (stored === "light" || stored === "dark" || stored === "system") mode = stored;
    } catch {}
    const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.style.setProperty("--theme-color", ${JSON.stringify(color)});
    root.style.setProperty("--theme-ink", dark ? ${JSON.stringify(themeInk(color, true))} : ${JSON.stringify(themeInk(color, false))});
  })();`;
}
