type ListingIdentity = {
  id: string | number;
  canonicalPropertyId?: string | number | null;
};

type PublicListingFlyerIdentity = ListingIdentity & {
  agentId?: string | number | null;
};

function identityKeys(listing: ListingIdentity): Set<string> {
  return new Set(
    [listing.id, listing.canonicalPropertyId]
      .filter((value): value is string | number => value != null)
      .map(String),
  );
}

export function canCreateFlyerFromPublicListing(
  listing: PublicListingFlyerIdentity,
  agencyListings: ListingIdentity[] | undefined,
  currentUserId: string | number | undefined,
): boolean {
  if (
    currentUserId != null
    && listing.agentId != null
    && String(listing.agentId) === String(currentUserId)
  ) {
    return true;
  }

  const listingKeys = identityKeys(listing);
  return Boolean(agencyListings?.some((agencyListing) => (
    [...identityKeys(agencyListing)].some((key) => listingKeys.has(key))
  )));
}
