export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  agency: string;
  branch: string;
  licenceNumber: string;
  role: 'agent' | 'administrator' | 'quickprop_admin';
  photo?: string;
  marketplaceAvatarUrl?: string;
  canShareMarketplaceProfile?: boolean;
}

export interface Property {
  id: string;
  referenceNumber: string;
  title?: string;
  type: 'sale' | 'rent' | 'commercial' | 'stand' | 'farm' | 'mine';
  propertyType?: string;
  listingType?: 'sale' | 'rent';
  status: 'published' | 'draft' | 'archived' | 'sold' | 'rented' | 'pending';
  /** Server status requested for a new listing still waiting in the device outbox. */
  pendingStatus?: Property['status'];
  /** Local-only marker; cleared when the server confirms the queued mutation. */
  syncStatus?: 'queued' | 'conflict';
  address: string;
  showAddress?: boolean;
  hasTitleDeed?: boolean;
  suburb: string;
  city?: string;
  price: number;
  priceOnApplication?: boolean;
  /** Original asking price stays in price; this is populated only after a sale. */
  salePrice?: number;
  soldAt?: string | null;
  currency: string;
  negotiable: boolean;
  bedrooms?: number;
  bathrooms?: number;
  garages?: number;
  landSize?: number;
  floorArea?: number;
  levies?: number;
  rates?: number;
  features: string[];
  description: string;
  photos: string[];
  proposedViewingTimes?: string[];
  videoUrl?: string;
  /**
   * Makes this listing available to agents outside the listing agent's branch
   * through the Matches workspace. Seller details remain private.
   */
  collaborationEnabled?: boolean;
  coordinates?: { lat: number; lng: number };
  seller: {
    name: string;
    phone: string;
    email: string;
    mandateExpiry: string;
    mandateType: 'open' | 'sole';
    notes: string;
  };
  agentId: string;
  branchId?: number;
  createdAt: string;
  updatedAt: string;
  freshnessStatus?: 'new' | 'fresh' | 'due' | 'update_required' | 'potentially_stale' | 'stale' | 'inactive';
  availabilityStatus?: 'available' | 'under_offer' | 'sold' | 'let' | 'withdrawn' | 'temporarily_unavailable';
  lastConfirmedAt?: string | null;
  nextConfirmationAt?: string | null;
  freshnessScore?: number;
  qualityScore?: number;
}

export type CollaborationRequestStatus = 'pending' | 'approved' | 'declined' | 'cancelled';

export interface CollaborationListing {
  id: number;
  reference: string;
  title: string;
  description?: string | null;
  propertyType: string;
  listingType: string;
  status: string;
  price: number;
  currency: string;
  suburb: string;
  address?: string | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  landSize?: number | null;
  buildingSize?: number | null;
  features: string[];
  photos: string[];
  collaborationEnabled: boolean;
  agentId?: number | null;
  agentName?: string | null;
  branchId?: number | null;
  isOwnBranch: boolean;
  requestStatus?: CollaborationRequestStatus | null;
}

export interface CollaborationRequest {
  id: number;
  propertyId: number;
  requesterId: number;
  ownerId: number;
  status: CollaborationRequestStatus;
  message?: string | null;
  createdAt: string;
  updatedAt: string;
  respondedAt?: string | null;
  property?: CollaborationListing;
  requesterName?: string | null;
  requesterPhone?: string | null;
  requesterAgencyName?: string | null;
  ownerName?: string | null;
  ownerPhone?: string | null;
  ownerAgencyName?: string | null;
}

export interface Lead {
  id: string;
  propertyId: string;
  propertyAddress: string;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  stage: 'new' | 'contacted' | 'viewing_booked' | 'offer' | 'negotiation' | 'completed' | 'lost';
  notes: string;
  followUpDate?: string;
  createdAt: string;
}

export interface BuyerMatch {
  id: string;
  propertyId: string;
  propertyAddress: string;
  buyerName: string;
  matchPercentage: number;
  budget: number;
  preferredLocation: string;
  financeType: 'cash' | 'mortgage' | 'diaspora';
  urgency: 'immediate' | 'within_month' | 'flexible';
  preferences: string[];
  responded: boolean;
}

export interface Task {
  id: string;
  title: string;
  type: 'call_seller' | 'viewing' | 'price_update' | 'renew_mandate' | 'take_photos' | 'other';
  dueDate: string;
  propertyId?: string;
  propertyAddress?: string;
  completed: boolean;
  createdAt: string;
}

export const PROPERTY_FEATURES = [
  'Solar', 'Borehole', 'Swimming Pool', 'Electric Fence',
  'Staff Quarters', 'Cottage', 'Fitted Kitchen', 'Generator',
  'Fireplace', 'Fibre', 'Air Conditioning', 'Alarm System',
  'Paved Driveway', 'Municipal Water', 'Septic Tank', 'Internet',
  'Schools Nearby', 'Hospital Nearby', 'Shopping Centre Nearby',
  'Double Storey', 'Servant Quarters', 'Garden', 'Deck',
  'Study', 'Gym', 'Home Theatre', 'Wine Cellar',
  'Irrigation', 'Boma', 'Lapa', 'Outhouse',
];

export interface PropertyAlert {
  id: string;
  agentId: string;
  name: string;
  type?: Property['type'];
  propertyTypes?: string[];
  city?: string;
  suburb?: string;
  minBedrooms?: number;
  maxPrice?: number;
  currency?: string;
  features: string[];
  createdAt: string;
  seenPropertyIds: string[];
}

export const LEAD_STAGES: Record<Lead['stage'], { label: string; color: string }> = {
  new: { label: 'New', color: '#3B82F6' },
  contacted: { label: 'Contacted', color: '#8B5CF6' },
  viewing_booked: { label: 'Viewing Booked', color: '#F59E0B' },
  offer: { label: 'Offer', color: '#10B981' },
  negotiation: { label: 'Negotiation', color: '#F97316' },
  completed: { label: 'Completed', color: '#10B981' },
  lost: { label: 'Lost', color: '#EF4444' },
};
