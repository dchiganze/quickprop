import assert from 'node:assert/strict';
import test from 'node:test';
import { canCreateFlyerFromPublicListing } from './public-listing-flyer.ts';

test('an agent can create a flyer for their own listing from Search Inventory', () => {
  assert.equal(canCreateFlyerFromPublicListing(
    { id: 15, agentId: 42 },
    [],
    '42',
  ), true);
});

test('same-agency listing copies match through their canonical property id', () => {
  assert.equal(canCreateFlyerFromPublicListing(
    { id: 15, canonicalPropertyId: 15, agentId: 42 },
    [{ id: 810, canonicalPropertyId: 15 }],
    '99',
  ), true);
});

test('unrelated public listings remain unavailable to other agency members', () => {
  assert.equal(canCreateFlyerFromPublicListing(
    { id: 15, canonicalPropertyId: 15, agentId: 42 },
    [{ id: 810, canonicalPropertyId: 810 }],
    '99',
  ), false);
});

test('missing agency listings do not block an assigned agent from their own flyer', () => {
  assert.equal(canCreateFlyerFromPublicListing(
    { id: 15, agentId: 42 },
    undefined,
    42,
  ), true);
});
