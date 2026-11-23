import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { ImageStyle, StyleProp } from 'react-native';
import ViewShot, { type ViewShotRef } from 'react-native-view-shot';
import type { Property } from '@/types';
import { ListingImage } from '@/components/ListingImage';
import type { FlyerSettings } from '@/utils/propertyFlyer';
import {
  AgentTemplate, EditorialTemplate, FLYER_H, FLYER_W, type TemplateProps,
} from '@/components/flyer/FlyerTemplates';

export interface PropertyFlyerHandle {
  capture: () => Promise<string>;
}
interface Props {
  property: Property;
  settings: FlyerSettings;
  shareUrl: string;
  summaryOverride?: string | null;
  templateBackgroundUri?: string;
}

const READY_TIMEOUT_MS = 10_000;
const MAX_EXTRA_PHOTOS = 3;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export const PropertyFlyer = forwardRef<PropertyFlyerHandle, Props>(function PropertyFlyer(
  { property, settings, shareUrl, summaryOverride, templateBackgroundUri }, ref,
) {
  const viewShot = useRef<ViewShotRef>(null);
  const main = property.photos?.[0] || undefined;
  const slots = MAX_EXTRA_PHOTOS;
  const candidates = useMemo(
    () => (property.photos ?? []).slice(1).filter((u, i, a) => !!u && u !== main && a.indexOf(u) === i).slice(0, slots + 3),
    [property.photos, main, slots],
  );
  const logo = templateBackgroundUri ? undefined : settings.logoUrl || undefined;
  // Status per uri: settled once it loaded or failed; same uri never re-waits.
  const [status, setStatus] = useState<Record<string, 'ok' | 'fail'>>({});
  const [retryGeneration, setRetryGeneration] = useState<Record<string, number>>({});
  const statusRef = useRef(status);
  statusRef.current = status;
  // Failed supporting photos are omitted; the next candidate takes the slot.
  const extras = useMemo(
    () => candidates.filter(u => status[u] !== 'fail').slice(0, slots),
    [candidates, status, slots],
  );

  const mark = useCallback((uri: string, s: 'ok' | 'fail') => {
    if (statusRef.current[uri] === s) return;
    statusRef.current = { ...statusRef.current, [uri]: s };
    setStatus(statusRef.current);
  }, []);

  // A failed uri may be retried when the property/photo set changes.
  useEffect(() => {
    const keep = new Set([main, logo, templateBackgroundUri, ...candidates].filter(Boolean) as string[]);
    const next: Record<string, 'ok' | 'fail'> = {};
    Object.entries(statusRef.current).forEach(([k, v]) => { if (keep.has(k) && v === 'ok') next[k] = v; });
    statusRef.current = next;
    setStatus(next);
  }, [main, logo, templateBackgroundUri, candidates]);

  const pic = useCallback((
    uri: string,
    style: StyleProp<ImageStyle>,
    resizeMode: 'cover' | 'contain' = 'cover',
  ) => (
    <ListingImage
      key={`${uri}:${retryGeneration[uri] ?? 0}`}
      uri={uri}
      style={style}
      resizeMode={resizeMode}
      onLoad={() => mark(uri, 'ok')}
      onError={() => mark(uri, 'fail')}
    />
  ), [mark, retryGeneration]);

  const required = useMemo(
    () => (templateBackgroundUri ? [main, templateBackgroundUri] : [main, logo, ...extras])
      .filter(Boolean) as string[],
    [main, logo, templateBackgroundUri, extras],
  );
  const requiredRef = useRef(required);
  requiredRef.current = required;

  useImperativeHandle(ref, () => ({
    capture: async () => {
      if (!main) throw new Error('This listing has no main photo, so a flyer cannot be created.');
      const retry = [main, logo, templateBackgroundUri]
        .filter((uri): uri is string => !!uri && statusRef.current[uri] === 'fail');
      if (retry.length) {
        const next = { ...statusRef.current };
        retry.forEach(uri => { delete next[uri]; });
        statusRef.current = next;
        setStatus(next);
        // Clearing readiness alone does not restart a native Image with the
        // same source. Remount loaders so a user retry really retries.
        setRetryGeneration(value => {
          const next = { ...value };
          retry.forEach(uri => { next[uri] = (next[uri] ?? 0) + 1; });
          return next;
        });
      }
      const deadline = Date.now() + READY_TIMEOUT_MS;
      while (requiredRef.current.some(u => !statusRef.current[u])) {
        if (
          statusRef.current[main] === 'fail'
          || (logo && statusRef.current[logo] === 'fail')
          || (templateBackgroundUri && statusRef.current[templateBackgroundUri] === 'fail')
        ) break;
        if (Date.now() > deadline) break;
        await sleep(100);
      }
      if (statusRef.current[main] !== 'ok') throw new Error('The main property photo could not be loaded. Check your connection and try again.');
      if (logo && statusRef.current[logo] !== 'ok') {
        throw new Error('The agency logo could not be loaded. Check your connection and try again, or choose a logo in the flyer editor.');
      }
      if (templateBackgroundUri && statusRef.current[templateBackgroundUri] !== 'ok') {
        throw new Error('Your saved flyer template could not be loaded. Check your connection and try again.');
      }
      await sleep(150);
      const cap = viewShot.current?.capture;
      if (!cap) throw new Error('Unable to prepare the flyer image.');
      return cap.call(viewShot.current);
    },
  }), [main, logo, templateBackgroundUri]);

  const tp: TemplateProps = {
    property, settings, shareUrl, summaryOverride, main, extras, pic,
    mainFailed: !main || status[main] === 'fail',
    logoOk: !!logo && status[logo] !== 'fail',
    templateFailed: !!templateBackgroundUri && status[templateBackgroundUri] === 'fail',
  };
  return (
    <ViewShot
      ref={viewShot}
      style={{ width: FLYER_W, height: FLYER_H }}
      options={{ format: 'jpg', quality: 0.92, width: 1080, height: 1350 }}
    >
      {templateBackgroundUri
        ? <AgentTemplate {...tp} backgroundUri={templateBackgroundUri} />
        : <EditorialTemplate {...tp} />}
    </ViewShot>
  );
});
