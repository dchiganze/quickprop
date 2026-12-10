import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAgencyDraftQueryParams,
  mergeAgencyListings,
  shouldOpenPrivateListingDetails,
} from './listing-draft-scope.ts';

test('agency draft requests are limited to the agency listings scope', () => {
  assert.equal(buildAgencyDraftQueryParams('my', 'draft', '12'), undefined);
});

test('agency drafts are requested for both draft-only and all-status views', () => {
  const expected = {
    status: 'draft',
    agencyInventory: 'agency',
  };
  assert.deepEqual(buildAgencyDraftQueryParams('agency', 'draft', '12'), expected);
  assert.deepEqual(buildAgencyDraftQueryParams('agency', 'all', '12'), expected);
});

test('agency scope requests all same-agency drafts without an agent filter', () => {
  assert.deepEqual(buildAgencyDraftQueryParams('agency', 'all', '12'), {
    status: 'draft',
    agencyInventory: 'agency',
  });
});

test('an agent filter narrows agency drafts without changing the agency boundary', () => {
  assert.deepEqual(buildAgencyDraftQueryParams('agency', 'draft', '12', 34), {
    status: 'draft',
    agencyInventory: 'agency',
    agentId: 34,
  });
});

test('All of QuickProp adds only the signed-in user’s agency drafts', () => {
  assert.deepEqual(buildAgencyDraftQueryParams('all', 'all', '12'), {
    status: 'draft',
    agencyInventory: 'agency',
  });
  assert.deepEqual(buildAgencyDraftQueryParams('all', 'draft', '12', 34), {
    status: 'draft',
    agencyInventory: 'agency',
    agentId: 34,
  });
});

test('drafts are not queried while only live listings are requested', () => {
  assert.equal(buildAgencyDraftQueryParams('agency', 'live', '12'), undefined);
  assert.equal(buildAgencyDraftQueryParams('all', 'live', '12'), undefined);
});

test('agency draft requests require a numeric authenticated user id', () => {
  assert.equal(buildAgencyDraftQueryParams('agency', 'all', undefined), undefined);
  assert.equal(buildAgencyDraftQueryParams('agency', 'all', 'agent-12'), undefined);
});

test('the all-status agency view merges live listings with drafts without duplicates', () => {
  const live = [{ id: '1', status: 'published' }, { id: '2', status: 'published' }];
  const drafts = [{ id: '2', status: 'draft' }, { id: '3', status: 'draft' }];

  assert.deepEqual(mergeAgencyListings(live, drafts), [
    { id: '1', status: 'published' },
    { id: '2', status: 'draft' },
    { id: '3', status: 'draft' },
  ]);
});

test('All of QuickProp combines public listings with only the agency-scoped draft results', () => {
  const publicListings = [
    { id: 'public-internal', status: 'published' },
    { id: 'public-external', status: 'published' },
  ];
  const internalAgencyDrafts = [{ id: 'internal-draft', status: 'draft' }];

  assert.deepEqual(mergeAgencyListings(publicListings, internalAgencyDrafts), [
    { id: 'public-internal', status: 'published' },
    { id: 'public-external', status: 'published' },
    { id: 'internal-draft', status: 'draft' },
  ]);
});

test('agency draft cards open private details while unrelated live cards keep public details', () => {
  assert.equal(shouldOpenPrivateListingDetails('agency', 'draft'), true);
  assert.equal(shouldOpenPrivateListingDetails('all', 'draft'), true);
  assert.equal(shouldOpenPrivateListingDetails('agency', 'published'), false);
  assert.equal(shouldOpenPrivateListingDetails('all', 'published'), false);
  assert.equal(shouldOpenPrivateListingDetails('my', 'draft'), true);
});

test('an agent opens their own published Search Inventory listing in private details', () => {
  assert.equal(shouldOpenPrivateListingDetails('all', 'published', 42, '42'), true);
  assert.equal(shouldOpenPrivateListingDetails('agency', 'published', '42', 42), true);
});

test('another agent keeps public-only access to a published listing', () => {
  assert.equal(shouldOpenPrivateListingDetails('all', 'published', 42, 99), false);
  assert.equal(shouldOpenPrivateListingDetails('agency', 'published', 42, undefined), false);
});
