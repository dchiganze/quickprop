import { Property } from '@/types';

/** Public links shared with clients always use QuickProp's branded website. */
export const QUICKPROP_WEB_URL = 'https://www.quickprop.co.zw';
const SHARE_PREVIEW_VERSION = '2';
export const QUICKPROP_AGENT_SCHEME = 'quickpropagent';

function slugPart(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function agentCatalogueSlug(agentName: string, agencyName?: string): string {
  const name = slugPart(agentName);
  const agencyCode = agencyName?.trim().split(/\s+/)[0] ?? '';
  const agencySuffix = /^[A-Z]{2,5}$/.test(agencyCode) ? slugPart(agencyCode) : '';
  return `${name}${agencySuffix}`;
}

function query(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value!)}`)
    .join('&');
}

export function propertyShareLinks(property: Pick<Property, 'id' | 'referenceNumber'>) {
  const propertyQuery = query({ propertyId: property.id, ref: property.referenceNumber });
  return {
    appUrl: `${QUICKPROP_AGENT_SCHEME}://invite?${propertyQuery}`,
    // References remain stable even when a queued offline listing is replaced
    // with its server ID. The public API accepts both IDs and references.
    webUrl: `${QUICKPROP_WEB_URL}/properties/${encodeURIComponent(property.referenceNumber)}`,
    previewUrl: `${QUICKPROP_WEB_URL}/api/share/properties/${encodeURIComponent(property.referenceNumber)}?v=${SHARE_PREVIEW_VERSION}`,
  };
}

export async function ensurePublicSharePreview(previewUrl: string): Promise<void> {
  let response: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    response = await fetch(previewUrl, {
      cache: 'no-store',
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted) {
      throw new Error('Checking the public listing took too long. Check your connection and try again.');
    }
    throw new Error('This listing is not published on the live QuickProp site. Publish it before sharing.');
  } finally {
    clearTimeout(timeout);
  }
  // Browsers hide a manual redirect; native fetch can expose its HTTP status.
  // Valid human preview requests redirect to the public marketplace listing.
  if (response.type === 'opaqueredirect') return;
  if ([301, 302, 303, 307, 308].includes(response.status)) return;
  if (!response.ok) {
    throw new Error('This listing is not published on the live QuickProp site. Publish it before sharing.');
  }
}

export function catalogueShareLinks(agentId?: string, agentName?: string, agencyName?: string) {
  const cataloguePath = agentId
    ? agentName
      ? `/${encodeURIComponent(agentCatalogueSlug(agentName, agencyName))}`
      : `/agents/${encodeURIComponent(agentId)}`
    : '';
  const appQuery = query({ catalogue: agentId ? 'agent' : 'company', agentId });
  return {
    appUrl: `${QUICKPROP_AGENT_SCHEME}://invite?${appQuery}`,
    webUrl: `${QUICKPROP_WEB_URL}${cataloguePath}`,
    previewUrl: `${QUICKPROP_WEB_URL}/api/share/catalogues/${agentId ? `agents/${encodeURIComponent(agentId)}` : 'company'}?v=${SHARE_PREVIEW_VERSION}`,
  };
}

export function getFacebookShareUrl(previewUrl: string, caption: string): string {
  const metaAppId = process.env.EXPO_PUBLIC_META_APP_ID ?? process.env.EXPO_PUBLIC_FACEBOOK_APP_ID;
  if (!metaAppId) {
    return `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(previewUrl)}&quote=${encodeURIComponent(caption)}`;
  }

  // The Share Dialog supports preloaded quote text and does not require
  // Facebook Login permissions. redirect_uri is deprecated for this dialog.
  return `https://www.facebook.com/dialog/share?app_id=${encodeURIComponent(metaAppId)}&display=popup&href=${encodeURIComponent(previewUrl)}&quote=${encodeURIComponent(caption)}`;
}

export function inviteShareLink(inviteToken: string) {
  const inviteQuery = query({ invite: inviteToken });
  return {
    appUrl: `${QUICKPROP_AGENT_SCHEME}://invite?${inviteQuery}`,
    webUrl: `${QUICKPROP_WEB_URL}/invite?${inviteQuery}`,
  };
}