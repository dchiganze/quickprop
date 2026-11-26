import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildImageOnlySharePayload,
  runGenericPropertyFlyerNativeShare,
  runNativeSocialShare,
} from '../utils/socialShareFlow.ts';

test('image-only flyer payload keeps the local JPEG URI and matching type metadata', () => {
  const payload = buildImageOnlySharePayload(
    'file:///var/mobile/Containers/Data/Application/quickprop/flyer.jpg',
    'Share property flyer',
  );

  assert.equal(payload.uri, 'file:///var/mobile/Containers/Data/Application/quickprop/flyer.jpg');
  assert.deepEqual(payload.options, {
    dialogTitle: 'Share property flyer',
    mimeType: 'image/jpeg',
    UTI: 'public.jpeg',
  });
  assert.equal('message' in payload.options, false);
});

test('iOS generic flyer sharing sends the image only, even when a caption was copied', async () => {
  const calls = [];
  await runGenericPropertyFlyerNativeShare('ios', {
    shareImageOnly: async () => calls.push('image-only'),
    shareWithCaption: async () => calls.push('image-and-caption'),
  });

  assert.deepEqual(calls, ['image-only']);
});

test('Android generic flyer sharing preserves the caption-capable handoff', async () => {
  const calls = [];
  await runGenericPropertyFlyerNativeShare('android', {
    shareImageOnly: async () => calls.push('image-only'),
    shareWithCaption: async () => calls.push('image-and-caption'),
  });

  assert.deepEqual(calls, ['image-and-caption']);
});

test('iOS social sharing opens the image chooser instead of a targeted link handoff', async () => {
  const calls = [];
  await runNativeSocialShare(
    'ios',
    async () => calls.push('image-only'),
    async () => calls.push('targeted'),
  );

  assert.deepEqual(calls, ['image-only']);
});

test('Android targeted sharing falls back to the image chooser on failure', async () => {
  const calls = [];
  await runNativeSocialShare(
    'android',
    async () => calls.push('image-only'),
    async () => { throw new Error('Targeted share failed'); },
  );

  assert.deepEqual(calls, ['image-only']);
});

test('cancelling Android targeted sharing does not open another chooser', async () => {
  const calls = [];
  await runNativeSocialShare(
    'android',
    async () => calls.push('image-only'),
    async () => { throw new Error('User cancelled'); },
  );

  assert.deepEqual(calls, []);
});
