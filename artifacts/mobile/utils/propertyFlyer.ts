import type { Property, User } from '@/types';

export type FlyerTemplate = 'editorial';
export type FlyerDesignStyle = 'editorial' | 'bold' | 'minimal' | 'luxury';
export type FlyerPalette = 'brand' | 'navy' | 'forest' | 'amber' | 'monochrome';

export interface FlyerSettings {
  template: FlyerTemplate;
  designStyle?: FlyerDesignStyle;
  agencyName: string;
  logoUrl: string;
  primaryColor: string;
  headline: string;
  contactName: string;
  contactPhone: string;
  tagline: string;
  logoSource?: 'agency' | 'custom' | 'none';
  accentSource?: 'logo' | 'custom';
  logoColors?: string[];
  agencyPrimaryColor?: string;
}

export const FALLBACK_FLYER_COLOR = '#1A3C6E';
const QUICKPROP_DEFAULT_GREEN = '#10B981';

export function resolveFlyerPalette(palette: FlyerPalette, agencyColor: string): string {
  const colors: Record<Exclude<FlyerPalette, 'brand'>, string> = {
    navy: '#1A3C6E',
    forest: '#176B56',
    amber: '#A85C18',
    monochrome: '#334155',
  };
  return palette === 'brand' ? safeColor(agencyColor) : colors[palette];
}

export function resolveAgencyBrandColors(agency?: {
  primaryColor?: string | null;
  logoColors?: string[] | null;
} | null): { primaryColor: string; secondaryColor: string } {
  const logoColors = agency?.logoColors?.filter(isHexColor).map(color => color.toUpperCase()) ?? [];
  const configured = agency?.primaryColor && isHexColor(agency.primaryColor)
    ? agency.primaryColor.toUpperCase()
    : undefined;
  const primaryColor = logoColors[0]
    ?? (configured && configured !== QUICKPROP_DEFAULT_GREEN ? configured : FALLBACK_FLYER_COLOR);
  return { primaryColor, secondaryColor: logoColors[1] ?? primaryColor };
}

export function isHexColor(value: string): boolean {
  return /^#([0-9a-f]{6})$/i.test(value.trim());
}

export function safeColor(value: string): string {
  return isHexColor(value) ? value.trim() : FALLBACK_FLYER_COLOR;
}

export function readableOn(hex: string): string {
  const c = safeColor(hex).slice(1);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#0B1929' : '#FFFFFF';
}

export function defaultHeadline(property: Property): string {
  const title = property.title?.trim();
  if (title) return title;
  const kind = property.propertyType?.trim() || property.type;
  const label = property.listingType === 'rent' || property.type === 'rent' ? 'To Rent' : 'For Sale';
  return [kind.charAt(0).toUpperCase() + kind.slice(1), label].filter(Boolean).join(' ');
}

export function buildDefaultFlyerSettings(
  property: Property,
  user: User | null,
  agency?: { agencyName?: string; logoUrl?: string | null; primaryColor?: string; tagline?: string; logoColors?: string[] } | null,
): FlyerSettings {
  const logoColors = agency?.logoColors?.filter(isHexColor) ?? [];
  const { primaryColor } = resolveAgencyBrandColors(agency);
  const agencyPrimaryColor = primaryColor;
  return {
    template: 'editorial',
    agencyName: agency?.agencyName?.trim() || user?.agency?.trim() || '',
    logoUrl: agency?.logoUrl?.trim() || '',
    primaryColor,
    headline: defaultHeadline(property),
    contactName: user?.name?.trim() || '',
    contactPhone: user?.phone?.trim() || '',
    tagline: agency?.tagline?.trim() || '',
    logoSource: 'agency',
    accentSource: 'logo',
    logoColors,
    agencyPrimaryColor,
  };
}

export function mergeFlyerSettings(base: FlyerSettings, saved: unknown): FlyerSettings {
  if (!saved || typeof saved !== 'object') return base;
  const s = saved as Record<string, unknown>;
  const str = (k: 'agencyName' | 'logoUrl' | 'primaryColor' | 'headline' | 'contactName' | 'contactPhone' | 'tagline'): string =>
    typeof s[k] === 'string' ? s[k] as string : base[k];
  const savedColor = typeof s.primaryColor === 'string' ? s.primaryColor : '';
  const template: FlyerTemplate = 'editorial';
  const logoSource = s.logoSource === 'none' ? 'none'
    : s.logoSource === 'custom' || (s.logoSource !== 'agency' && typeof s.logoUrl === 'string' && s.logoUrl && s.logoUrl !== base.logoUrl)
      ? 'custom' : 'agency';
  // Old records saved the entire default form. Empty logos/default colours
  // must not mask branding that was configured or fixed afterwards.
  const accentSource = s.accentSource === 'custom' ? 'custom'
    : s.accentSource === 'logo' || !s.primaryColor || s.primaryColor === base.agencyPrimaryColor
      || (s.accentSource !== 'custom' && savedColor.toUpperCase() === QUICKPROP_DEFAULT_GREEN)
      ? 'logo' : 'custom';
  return {
    template,
    agencyName: str('agencyName'),
    logoUrl: logoSource === 'none' ? '' : logoSource === 'custom' ? str('logoUrl') as string : base.logoUrl,
    primaryColor: accentSource === 'logo' ? base.primaryColor : str('primaryColor') as string,
    headline: str('headline'),
    contactName: str('contactName') as string,
    contactPhone: str('contactPhone') as string,
    tagline: str('tagline') as string,
    logoSource,
    accentSource,
    logoColors: base.logoColors,
    agencyPrimaryColor: base.agencyPrimaryColor,
  };
}

export function flyerPrice(p: Property): string {
  const value = p.type !== 'rent' && p.salePrice && p.status === 'sold' ? p.salePrice : p.price;
  if (!Number.isFinite(value) || value <= 0 || !p.currency) return '';
  const amt = value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value.toLocaleString('en-US');
  return `${p.currency} ${amt}${p.listingType === 'rent' || p.type === 'rent' ? '/mo' : ''}`;
}

export function flyerLocation(p: Property): string {
  return [p.showAddress ? p.address : '', p.suburb, p.city].map(v => v?.trim()).filter(Boolean).join(', ');
}

export function flyerStats(p: Property): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  const addCount = (v: number | undefined, singular: string, plural: string) => {
    if (v !== undefined && Number.isFinite(v) && v > 0) {
      out.push({ value: String(v), label: v === 1 ? singular : plural });
    }
  };
  const addArea = (v: number | undefined, label: string) => {
    if (v !== undefined && Number.isFinite(v) && v > 0) {
      out.push({ value: `${v.toLocaleString('en-US')} m²`, label });
    }
  };
  addCount(p.bedrooms, 'Bedroom', 'Bedrooms');
  addCount(p.bathrooms, 'Bathroom', 'Bathrooms');
  addCount(p.garages, 'Garage', 'Garages');
  addArea(p.landSize, 'Land Area');
  addArea(p.floorArea, 'Floor Area');
  return out;
}

export function flyerFeatures(p: Property, max = 8): string[] {
  return (p.features ?? []).map(f => f.trim()).filter(Boolean).slice(0, max);
}

export function flyerSummary(p: Property, max = 220): string {
  const d = (p.description ?? '').replace(/\s+/g, ' ').trim();
  return d.length > max ? `${d.slice(0, max - 1).trim()}...` : d;
}

/**
 * Picks the largest readable size that should fit a flyer description into its
 * measured column. This is only used by the standard editorial flyer; uploaded
 * templates retain their existing summary treatment.
 */
export function flyerCopyFontSize(
  copy: string,
  width: number,
  height: number,
  minSize = 5,
  maxSize = 10.5,
): number {
  if (!copy || width <= 0 || height <= 0) return 7.2;

  const linesAt = (fontSize: number) => {
    const lineWidth = width / (fontSize * 0.5);
    let lines = 1;
    let currentWidth = 0;
    for (const paragraph of copy.split(/\r?\n/)) {
      if (currentWidth > 0) {
        lines += 1;
        currentWidth = 0;
      }
      const words = paragraph.split(/(\s+)/).filter(Boolean);
      for (const word of words) {
        const wordWidth = [...word].length;
        if (currentWidth > 0 && currentWidth + wordWidth > lineWidth) {
          lines += 1;
          currentWidth = 0;
        }
        currentWidth += wordWidth;
      }
    }
    return lines;
  };

  for (let size = maxSize; size >= minSize; size -= 0.25) {
    const lineHeight = size * 1.24;
    if (linesAt(size) * lineHeight <= height) return Math.round(size * 100) / 100;
  }
  return minSize;
}
