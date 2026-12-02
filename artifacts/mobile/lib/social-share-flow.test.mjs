import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExpoGoFlyerSharePayload,
  buildFlyerMessageSharePayload,
  buildIOSFlyerSharePayload,
  buildImageOnlySharePayload,
  runNativeSocialShare,
} from '../utils/socialShareFlow.ts';

test('WhatsApp flyer share keeps the caption beside the local image URI', () => {
  const imageUri = 'file:///var/mobile/Containers/Data/Application/quickprop/flyer.jpg';
  const caption = 'Click this link to view all my properties www.quickprop.co.zw/douglaschiganzedbt';

  assert.deepEqual(
    buildFlyerMessageSharePayload(imageUri, caption, 'QuickProp property flyer'),
    {
      url: imageUri,
      type: 'image/jpeg',
      message: caption,
      title: 'QuickProp property flyer',
      failOnCancel: false,
      useInternalStorage: true,
    },
  );
});

test('Expo Go iOS share payload includes both the flyer URI and WhatsApp caption', () => {
  const imageUri = 'file:///var/mobile/Containers/Data/Application/quickprop/flyer.jpg';
  const caption = 'Click this link to view all my properties www.quickprop.co.zw/douglaschiganzedbt';

  assert.deepEqual(
    buildExpoGoFlyerSharePayload(imageUri, caption, 'QuickProp property flyer'),
    { url: imageUri, message: caption, title: 'QuickProp property flyer' },
  );
});

test('iOS share sheet gives the flyer to all apps and caption only to WhatsApp', () => {
  const imageUri = 'file:///var/mobile/Containers/Data/Application/quickprop/flyer.jpg';
  const caption = 'Click this link to view all my properties www.quickprop.co.zw/douglaschiganzedbt';

  assert.deepEqual(
    buildIOSFlyerSharePayload(imageUri, caption, 'Share property flyer', true),
    {
      title: 'Share property flyer',
      failOnCancel: false,
      activityItemSources: [
        {
          placeholderItem: { type: 'url', content: imageUri },
          item: { default: { type: 'url', content: imageUri } },
          dataTypeIdentifier: { default: 'public.jpeg' },
        },
        {
          placeholderItem: { type: 'text', content: caption },
          item: {
            default: null,
            'net.whatsapp.WhatsApp.ShareExtension': { type: 'text', content: caption },
          },
        },
      ],
    },
  );
});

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
