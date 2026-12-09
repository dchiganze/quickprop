import test from 'node:test';
import assert from 'node:assert/strict';
import { flyerCopyFontSize } from '../utils/propertyFlyer.ts';

test('flyer description typography grows for short copy and scales down for longer copy', () => {
  const short = flyerCopyFontSize('A bright home near the city centre.', 170, 90);
  const long = flyerCopyFontSize('A spacious home with a garden and secure parking. '.repeat(18), 170, 90);

  assert.equal(short, 10.5);
  assert.ok(long < short);
  assert.ok(long >= 5);
});

test('flyer description layout uses its readable minimum when the measured space is tight', () => {
  assert.equal(flyerCopyFontSize('A detailed property description. '.repeat(80), 145, 34), 5);
});
