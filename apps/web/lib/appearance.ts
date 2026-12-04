import { accentColorPattern, defaultSiteAppearance } from "../../../packages/site-settings";

function luminance(channels: number[]) {
  const [red, green, blue] = channels.map(value => {
    const normalized = value / 255;
    return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}

export function themeInk(hex: string, dark: boolean) {
  const safe = accentColorPattern.test(hex) ? hex : defaultSiteAppearance.accentColor;
  const color = [1, 3, 5].map(offset => Number.parseInt(safe.slice(offset, offset + 2), 16));
  const background = luminance(dark ? [38, 38, 41] : [240, 241, 244]);
  for (let step = 0; step <= 20; step++) {
    const fraction = step / 20;
    const channels = color.map(channel => Math.round(channel * (1 - fraction) + (dark ? 255 : 0) * fraction));
    const foreground = luminance(channels);
    const contrast = (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
    if (contrast >= 5 && (dark ? foreground > background : foreground < background)) {
      return "#" + channels.map(channel => channel.toString(16).padStart(2, "0")).join("");
    }
  }
  return dark ? "#ffffff" : "#000000";
}
