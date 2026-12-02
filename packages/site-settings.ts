export type SiteSettings = {
  title: string;
  subtitle: string;
  copyrightText: string;
  logoUrl?: string;
  iconUrl?: string;
};

export const defaultSiteSettings: SiteSettings = {
  title: '五六零静态发布',
  subtitle: 'Static Deploy',
  copyrightText: '',
};

export const siteSettingsLimits = { title: 80, subtitle: 100, copyrightText: 200 } as const;
export const siteAssetMaxBytes = { logo: 1024 * 1024, icon: 256 * 1024 } as const;
export type SiteAssetKind = keyof typeof siteAssetMaxBytes;
export const siteSettingsPath = '/system/site-settings';
export const copyrightOwner = '五六零人工智能';
