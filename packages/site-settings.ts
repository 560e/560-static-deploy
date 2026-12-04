export const displayModes = ['system', 'light', 'dark'] as const;
export type DisplayMode = typeof displayModes[number];
export type SiteAppearance = { defaultMode: DisplayMode; accentColor: string };
export const accentColorPattern = /^#[0-9a-f]{6}$/i;
export const defaultSiteAppearance: SiteAppearance = { defaultMode: 'system', accentColor: '#4338ca' };

export type SiteSettings = {
  title: string;
  subtitle: string;
  copyrightText: string;
  appearance?: SiteAppearance;
  logoUrl?: string;
  iconUrl?: string;
};

export const defaultSiteSettings: SiteSettings = {
  title: '五六零静态发布',
  subtitle: 'Static Deploy',
  copyrightText: '',
  appearance: defaultSiteAppearance,
};

export const siteSettingsLimits = { title: 80, subtitle: 100, copyrightText: 200 } as const;
export const siteAssetMaxBytes = { logo: 1024 * 1024, icon: 256 * 1024 } as const;
export type SiteAssetKind = keyof typeof siteAssetMaxBytes;
export const siteSettingsPath = '/system/site-settings';
export const copyrightOwner = '五六零人工智能';
