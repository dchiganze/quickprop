import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { 
  useGetProperty, getGetPropertyQueryKey, useUpdateProperty, useMarkPropertySold, useGetPropertyPriceHistory, 
  useGetPropertyActivity, useGetSeller, getGetSellerQueryKey, useListViewings, useListDocuments,
  useGenerateBrochure, useShareProperty, useListUsers, useGetCurrentUser,
  getGetCurrentUserFlyerTemplateQueryKey, useGetCurrentUserFlyerTemplate,
  useGetMultiAgentProperty, getGetMultiAgentPropertyQueryKey, useUpdateAgencyRelationshipPrice,
  useUpdatePropertyHealth, useGetAdminAgencySettings
} from '@workspace/api-client-react';
import { 
  ArrowLeft, MapPin, Bed, Bath, Car, Square, Building2, Calendar, 
  Tag, Download, Share2, PenLine, CheckCircle2, FileText, Eye, 
  Activity, ArrowUpRight, ArrowDownRight, Loader2, Image as ImageIcon,
  MessageCircle, Facebook, Linkedin, Mail, Link as LinkIcon, Copy, ChevronRight,
  Upload, Video, X, UserRound
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Calendar as DateCalendar } from '@/components/ui/calendar';
import { useToast } from '@/hooks/use-toast';
import { useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import {
  buildPropertyShareCaption,
  buildPropertySocialCaption,
  createPropertyShareCard,
  createPropertyTemplateFlyer,
  openShareWindow,
  openSocialShareLink,
  shareCardWithCaption,
} from '@/utils/shareCards';
import {
  ensurePublicSharePreview,
  getFacebookShareUrl,
  getQuickPropPublicOrigin,
  isQuickPropPreview,
  QUICKPROP_PUBLIC_ORIGIN,
  QUICKPROP_SHARE_PREVIEW_VERSION,
} from '@/utils/shareLinks';
import { PropertyApplications } from '@/components/rental-applications';
import { getAgencyBrandColors } from '@/utils/agencyBrandColors';

const PROPERTY_FEATURES = [
  'Solar', 'Borehole', 'Swimming Pool', 'Electric Fence',
  'Staff Quarters', 'Cottage', 'Fitted Kitchen', 'Generator',
  'Fireplace', 'Fibre', 'Air Conditioning', 'Alarm System',
  'Paved Driveway', 'Municipal Water', 'Septic Tank', 'Internet',
  'Schools Nearby', 'Hospital Nearby', 'Shopping Centre Nearby',
  'Double Storey', 'Servant Quarters', 'Garden', 'Deck',
  'Study', 'Gym', 'Home Theatre', 'Wine Cellar',
  'Irrigation', 'Boma', 'Lapa', 'Outhouse',
];

const PUBLIC_PROPERTY_STATUSES = new Set(['public', 'under_offer', 'coming_soon']);
const PUBLIC_PROPERTY_AVAILABILITY = new Set(['available', 'under_offer']);

type SellingStatus = 'available' | 'under_offer' | 'sold' | 'withdrawn';

function getSellingStatus(property: { status: string; availabilityStatus?: string }) {
  if (['under_offer', 'sold', 'withdrawn'].includes(property.status)) {
    return property.status as SellingStatus;
  }
  return ['available', 'under_offer', 'sold', 'withdrawn'].includes(property.availabilityStatus ?? '')
    ? property.availabilityStatus as SellingStatus
    : 'available';
}

function toDateTimeLocal(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function minimumViewingDate() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateFromLocalValue(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  if (![year, month, day].every(Number.isFinite)) return undefined;
  return new Date(year, month - 1, day);
}

function minimumViewingCalendarDate() {
  return dateFromLocalValue(minimumViewingDate()) ?? new Date();
}

function isViewingDateTimeAllowed(dateValue: string, timeValue: string) {
  if (!dateValue || !timeValue || dateValue < minimumViewingDate()) return false;
  const [hours, minutes] = timeValue.split(':').map(Number);
  if (
    !Number.isInteger(hours) || hours < 0 || hours > 23
    || !Number.isInteger(minutes) || minutes < 0 || minutes > 59
    || minutes % 30 !== 0
  ) return false;
  const selected = new Date(`${dateValue}T${timeValue}:00`);
  if (Number.isNaN(selected.getTime())) return false;
  return dateValue !== minimumViewingDate() || selected.getTime() >= Date.now() + 60 * 60 * 1000;
}

function minimumViewingTimeOption() {
  const earliest = new Date(Date.now() + 60 * 60 * 1000);
  const minute = earliest.getHours() * 60 + earliest.getMinutes()
    + (earliest.getSeconds() || earliest.getMilliseconds() ? 1 : 0);
  const firstSlot = Math.ceil(minute / 30) * 30;
  if (firstSlot >= 24 * 60) return undefined;
  return `${String(Math.floor(firstSlot / 60)).padStart(2, '0')}:${String(firstSlot % 60).padStart(2, '0')}`;
}

function formatViewingSlot(value: string) {
  if (!value) return 'Select date and time';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Select date and time';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

async function uploadOfficeMedia(file: File): Promise<string> {
  const request = await fetch('/api/storage/uploads/request-url', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
  });
  const target = await request.json().catch(() => null) as {
    uploadURL?: string;
    objectPath?: string;
    error?: string;
  } | null;
  if (!request.ok || !target?.uploadURL || !target.objectPath) {
    throw new Error(target?.error || `Could not prepare ${file.name} for upload.`);
  }

  const upload = await fetch(target.uploadURL, {
    method: 'PUT',
    headers: { 'Content-Type': file.type },
    body: file,
  });
  if (!upload.ok) throw new Error(`Could not upload ${file.name}.`);
  return `/api/storage${target.objectPath}`;
}

export default function PropertyDetail({ params }: { params: { id: string } }) {
  const propertyId = parseInt(params.id, 10);
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: property, isLoading } = useGetProperty(propertyId);
  const { data: activity } = useGetPropertyActivity(propertyId);
  const { data: priceHistory } = useGetPropertyPriceHistory(propertyId);
  const { data: viewings } = useListViewings({ propertyId });
  const { data: documents } = useListDocuments({ propertyId });
  const { data: multiAgent } = useGetMultiAgentProperty(propertyId);
  const { data: officeUsers, isLoading: isLoadingUsers } = useListUsers();
  const { data: currentUser } = useGetCurrentUser();
  const flyerTemplateQuery = useGetCurrentUserFlyerTemplate({
    query: {
      queryKey: [...getGetCurrentUserFlyerTemplateQueryKey(), currentUser?.id],
      enabled: !!currentUser && ['agent', 'senior_agent', 'principal'].includes(currentUser.role),
      staleTime: 5 * 60 * 1000,
    },
  });
  const { data: agencySettings } = useGetAdminAgencySettings();
  const agencyColors = getAgencyBrandColors(agencySettings);
  const sellerId = property?.sellerId;
  const { data: seller } = useGetSeller(sellerId || 0, { query: { enabled: !!sellerId, queryKey: getGetSellerQueryKey(sellerId || 0) }});
  const assignedAgent = officeUsers?.find((user) => user.id === property?.agentId);

  const updateProperty = useUpdateProperty();
  const updateAgencyOfferPrice = useUpdateAgencyRelationshipPrice();
  const markPropertySold = useMarkPropertySold();
  const generateBrochure = useGenerateBrochure();
  const shareProperty = useShareProperty();
  const updateHealth = useUpdatePropertyHealth();

  const [saleDialogOpen, setSaleDialogOpen] = useState(false);
  const [salePrice, setSalePrice] = useState('');
  const [saleDate, setSaleDate] = useState('');
  const [conveyancerName, setConveyancerName] = useState('');
  const [conveyancerEmail, setConveyancerEmail] = useState('');
  const [conveyancerPhone, setConveyancerPhone] = useState('');
  const [saleConfirmation, setSaleConfirmation] = useState<{
    confirmationUrl: string;
    conveyancerEmail: string;
    conveyancerPhone: string;
    conveyancerName: string;
  } | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [viewingPickerOpen, setViewingPickerOpen] = useState(false);
  const [activeViewingSlot, setActiveViewingSlot] = useState<number | null>(null);
  const [viewingPickerDate, setViewingPickerDate] = useState('');
  const [viewingPickerTime, setViewingPickerTime] = useState('');
  const [photoUploadPending, setPhotoUploadPending] = useState(false);
  const [editingOfferId, setEditingOfferId] = useState<number | null>(null);
  const [offerPriceDraft, setOfferPriceDraft] = useState('');
  const photoInputRef = useRef<HTMLInputElement>(null);
  const editPhotoInputRef = useRef<HTMLInputElement>(null);
  const editVideoInputRef = useRef<HTMLInputElement>(null);
  const [listingVisibility, setListingVisibility] = useState<'public' | 'internal_only' | 'draft'>('internal_only');
  const [sellingStatus, setSellingStatus] = useState<SellingStatus>('available');
  const [edit, setEdit] = useState({
    title: '', propertyType: 'house', listingType: 'sale', price: '', priceOnApplication: false, negotiable: false, hasTitleDeed: false,
    suburb: '', city: '', address: '', addressVisible: false, bedrooms: '', bathrooms: '',
    parking: '', landSize: '', buildingSize: '', levies: '', rates: '', description: '',
    photos: '', coverImage: '', videoUrl: '', proposedViewingTimes: [] as string[], features: [] as string[],
    sellerName: '', sellerPhone: '', sellerEmail: '', mandateExpiry: '',
    mandateType: 'sole' as 'open' | 'sole', sellerNotes: '', collaborationEnabled: false,
  });

  useEffect(() => {
    if (!property) return;
    setEdit({
      title: property.title,
      propertyType: property.propertyType,
      listingType: property.listingType,
      price: String(property.price),
      priceOnApplication: property.priceOnApplication ?? false,
      negotiable: property.negotiable ?? false,
      hasTitleDeed: property.hasTitleDeed ?? false,
      suburb: property.suburb,
      city: property.city,
      address: property.address ?? '',
      addressVisible: property.addressVisible ?? false,
      bedrooms: property.bedrooms == null ? '' : String(property.bedrooms),
      bathrooms: property.bathrooms == null ? '' : String(property.bathrooms),
      parking: property.parking == null ? '' : String(property.parking),
      landSize: property.landSize == null ? '' : String(property.landSize),
      buildingSize: property.buildingSize == null ? '' : String(property.buildingSize),
      levies: property.levies == null ? '' : String(property.levies),
      rates: property.rates == null ? '' : String(property.rates),
       description: property.description ?? '',
      photos: (property.photos ?? []).join('\n'),
      coverImage: property.coverImage ?? property.photos?.[0] ?? '',
      videoUrl: property.videoUrl ?? '',
       proposedViewingTimes: (property.proposedViewingTimes ?? []).slice(0, 3).map(toDateTimeLocal),
       features: property.features ?? [],
       sellerName: seller?.name ?? '',
       sellerPhone: seller?.phone ?? '',
       sellerEmail: seller?.email ?? '',
       mandateExpiry: property.mandateExpiry ?? '',
       mandateType: property.mandateType === 'open' ? 'open' : 'sole',
       sellerNotes: seller?.notes ?? property.privateNotes ?? '',
       collaborationEnabled: property.collaborationEnabled ?? false,
    });
   }, [property, seller]);

  useEffect(() => {
    if (!property) return;
    setListingVisibility(property.status === 'public' ? 'public' : property.status === 'draft' ? 'draft' : 'internal_only');
  }, [property?.id, property?.status]);

  useEffect(() => {
    if (!property) return;
    setSellingStatus(getSellingStatus(property));
  }, [property?.id, property?.status, property?.availabilityStatus]);

  if (isLoading) {
    return <div className="p-8 space-y-6 max-w-[1200px] mx-auto">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>;
  }

  if (!property) {
    return <div className="p-8">Property not found</div>;
  }

  const coverPhoto = property.coverImage || property.photos?.[0];
  const editPhotoUrls = edit.photos.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean);
  const isViewingDateToday = viewingPickerDate === minimumViewingDate();
  const minimumTimeForToday = isViewingDateToday ? minimumViewingTimeOption() : undefined;

  const handleVisibilityChange = (newStatus: string) => {
    const nextStatus = newStatus === 'public' ? 'public' : newStatus === 'draft' ? 'draft' : 'internal_only';
    if (nextStatus === 'public' && !property.photos?.some(photo => photo.trim())) {
      toast({ title: 'Add a property photo first', description: 'Upload at least one photo before publishing this draft.', variant: 'destructive' });
      return;
    }
    setListingVisibility(nextStatus);
    updateProperty.mutate({ id: propertyId, data: { status: nextStatus } }, {
      onSuccess: () => {
        toast({
          title: 'Status updated',
          description: `Property status is now ${nextStatus === 'public' ? 'Publicly Listed' : nextStatus === 'draft' ? 'Draft' : 'Internally Only'}.`,
        });
      },
      onError: () => {
        setListingVisibility(property.status === 'public' ? 'public' : property.status === 'draft' ? 'draft' : 'internal_only');
        toast({ title: 'Could not update status', description: 'Please try again.', variant: 'destructive' });
      },
    });
  };

  const handleSellingStatusChange = (newStatus: string) => {
    const nextStatus = newStatus as SellingStatus;
    if (!['available', 'under_offer', 'sold', 'withdrawn'].includes(nextStatus)) return;
    if (nextStatus === 'sold') {
      setSalePrice(property.salePrice == null ? '' : String(property.salePrice));
      setSaleDate(property.soldAt ? property.soldAt.slice(0, 10) : '');
      setConveyancerName('');
      setConveyancerEmail('');
      setConveyancerPhone('');
      setSaleConfirmation(null);
      setSaleDialogOpen(true);
      return;
    }

    const previousStatus = sellingStatus;
    setSellingStatus(nextStatus);
    updateProperty.mutate({ id: propertyId, data: { availabilityStatus: nextStatus } }, {
      onSuccess: () => {
        toast({
          title: 'Selling status updated',
          description: `Property is now ${nextStatus === 'under_offer' ? 'Under Offer' : nextStatus === 'withdrawn' ? 'Withdrawn' : 'Available'}.`,
        });
      },
      onError: () => {
        setSellingStatus(previousStatus);
        toast({ title: 'Could not update selling status', description: 'Please try again.', variant: 'destructive' });
      },
    });
  };

  const handleMandateTypeChange = (newMandateType: string) => {
    if (newMandateType !== 'open' && newMandateType !== 'sole') return;
    updateProperty.mutate({ id: propertyId, data: { mandateType: newMandateType } }, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: getGetPropertyQueryKey(propertyId) });
        toast({
          title: 'Mandate updated',
          description: `This listing is now marked as a ${newMandateType === 'sole' ? 'sole' : 'open'} mandate.`,
        });
      },
      onError: () => {
        toast({ title: 'Could not update mandate', description: 'Please try again.', variant: 'destructive' });
      },
    });
  };

  const handleSaveOfferPrice = () => {
    if (editingOfferId == null) return;
    const askingPrice = Number(offerPriceDraft.replace(/[,\s]/g, ''));
    if (!Number.isFinite(askingPrice) || askingPrice <= 0) {
      toast({ title: 'Enter a valid price', description: 'The asking price must be greater than zero.', variant: 'destructive' });
      return;
    }
    updateAgencyOfferPrice.mutate({
      id: propertyId,
      relationshipId: editingOfferId,
      data: { askingPrice },
    }, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: getGetMultiAgentPropertyQueryKey(propertyId) });
        setEditingOfferId(null);
        setOfferPriceDraft('');
        toast({ title: 'Offer price updated' });
      },
      onError: () => toast({ title: 'Could not update offer price', description: 'Please try again.', variant: 'destructive' }),
    });
  };

  const handleConfirmSale = () => {
    const parsedSalePrice = salePrice.trim() ? Number(salePrice) : undefined;
    if (parsedSalePrice != null && (!Number.isFinite(parsedSalePrice) || parsedSalePrice <= 0)) {
      toast({ title: 'Invalid sale price', description: 'Enter a positive final sale price or leave it blank.', variant: 'destructive' });
      return;
    }
    if (!conveyancerName.trim()) {
      toast({ title: 'Conveyancer name required', description: 'Enter the conveyancer’s name to request sale confirmation.', variant: 'destructive' });
      return;
    }
    if (!conveyancerEmail.trim() && !conveyancerPhone.trim()) {
      toast({ title: 'Contact details required', description: 'Enter the conveyancer’s email address or WhatsApp number.', variant: 'destructive' });
      return;
    }
    markPropertySold.mutate({
      id: propertyId,
      data: {
        ...(parsedSalePrice == null ? {} : { salePrice: parsedSalePrice }),
        ...(saleDate ? { soldAt: new Date(`${saleDate}T00:00:00`).toISOString() } : {}),
        conveyancerName: conveyancerName.trim(),
        ...(conveyancerEmail.trim() ? { conveyancerEmail: conveyancerEmail.trim() } : {}),
        ...(conveyancerPhone.trim() ? { conveyancerPhone: conveyancerPhone.trim() } : {}),
      },
    }, {
      onSuccess: (result) => {
        setSellingStatus('sold');
        queryClient.invalidateQueries({ queryKey: getGetPropertyQueryKey(propertyId) });
        setSaleConfirmation({
          confirmationUrl: result.confirmationUrl,
          conveyancerEmail: conveyancerEmail.trim(),
          conveyancerPhone: conveyancerPhone.trim(),
          conveyancerName: conveyancerName.trim(),
        });
        toast({
          title: 'Sale recorded — confirmation pending',
          description: 'The property will appear in your public sales history after the conveyancer confirms it.',
        });
      },
      onError: (error) => {
        toast({ title: 'Could not record sale', description: error.message, variant: 'destructive' });
      },
    });
  };

  const handleGenerateBrochure = () => {
    window.open(`${window.location.pathname.replace(/\/property\/\d+.*/, '')}/property/${propertyId}/brochure`, '_blank');
  };

  const handlePhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    const accepted = files.filter((file) => file.type.startsWith('image/') && file.size <= 25 * 1024 * 1024);
    const rejected = files.filter((file) => !file.type.startsWith('image/') || file.size > 25 * 1024 * 1024);
    if (rejected.length > 0) {
      toast({
        title: 'Some photos were skipped',
        description: 'Photos must be image files no larger than 25 MB.',
        variant: 'destructive',
      });
    }
    if (accepted.length === 0) return;

    setPhotoUploadPending(true);
    try {
      const uploadedPhotos = await Promise.all(accepted.map(async (file) => {
        const request = await fetch('/api/storage/uploads/request-url', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
        });
        const target = await request.json().catch(() => null) as {
          uploadURL?: string;
          objectPath?: string;
          error?: string;
        } | null;
        if (!request.ok || !target?.uploadURL || !target.objectPath) {
          throw new Error(target?.error || `Could not prepare ${file.name} for upload.`);
        }

        const upload = await fetch(target.uploadURL, {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        if (!upload.ok) throw new Error(`Could not upload ${file.name}.`);
        return `/api/storage${target.objectPath}`;
      }));

      const photos = [...(property.photos ?? []), ...uploadedPhotos];
      await updateProperty.mutateAsync({
        id: propertyId,
        data: {
          photos,
          ...(property.coverImage ? {} : { coverImage: photos[0] }),
        },
      });
      toast({
        title: 'Photos uploaded',
        description: `${uploadedPhotos.length} ${uploadedPhotos.length === 1 ? 'photo was' : 'photos were'} added to this listing.`,
      });
    } catch (error) {
      toast({
        title: 'Could not upload photos',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setPhotoUploadPending(false);
    }
  };

  const handleEditPhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    const accepted = files.filter((file) => file.type.startsWith('image/') && file.size <= 25 * 1024 * 1024);
    const rejected = files.filter((file) => !file.type.startsWith('image/') || file.size > 25 * 1024 * 1024);
    if (rejected.length > 0) {
      toast({
        title: 'Some photos were skipped',
        description: 'Photos must be image files no larger than 25 MB.',
        variant: 'destructive',
      });
    }
    if (accepted.length === 0) return;

    setPhotoUploadPending(true);
    try {
      const uploadedPhotos = await Promise.all(accepted.map(uploadOfficeMedia));
      setEdit((current) => {
        const photos = [
          ...current.photos.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean),
          ...uploadedPhotos,
        ];
        return {
          ...current,
          photos: photos.join('\n'),
          coverImage: current.coverImage || uploadedPhotos[0],
        };
      });
      toast({
        title: 'Photos added',
        description: `${uploadedPhotos.length} ${uploadedPhotos.length === 1 ? 'photo is' : 'photos are'} ready to save.`,
      });
    } catch (error) {
      toast({
        title: 'Could not upload photos',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setPhotoUploadPending(false);
    }
  };

  const handleEditVideoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      toast({ title: 'Unsupported video', description: 'Choose a video file.', variant: 'destructive' });
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      toast({ title: 'Video is too large', description: 'Videos must be 100 MB or smaller.', variant: 'destructive' });
      return;
    }

    setPhotoUploadPending(true);
    try {
      const videoUrl = await uploadOfficeMedia(file);
      setEdit((current) => ({ ...current, videoUrl }));
      toast({ title: 'Video added', description: 'The video is ready to save with this listing.' });
    } catch (error) {
      toast({
        title: 'Could not upload video',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setPhotoUploadPending(false);
    }
  };

  const openViewingPicker = (slotIndex: number) => {
    const value = edit.proposedViewingTimes[slotIndex] ?? '';
    const dateValue = value.slice(0, 10);
    const timeValue = value.slice(11, 16);
    setActiveViewingSlot(slotIndex);
    setViewingPickerDate(dateValue);
    setViewingPickerTime(isViewingDateTimeAllowed(dateValue, timeValue) ? timeValue : '');
    setViewingPickerOpen(true);
  };

  const applyViewingPicker = () => {
    if (activeViewingSlot == null || !viewingPickerDate || !viewingPickerTime) {
      toast({ title: 'Choose a date and time', description: 'Both fields are required for a viewing slot.', variant: 'destructive' });
      return;
    }
    if (!isViewingDateTimeAllowed(viewingPickerDate, viewingPickerTime)) {
      toast({
        title: 'Choose a later time',
        description: viewingPickerDate === minimumViewingDate()
          ? 'Today’s viewing time must be at least one hour from now.'
          : 'Choose a date and time in the future.',
        variant: 'destructive',
      });
      return;
    }

    const proposedViewingTimes = [...edit.proposedViewingTimes];
    proposedViewingTimes[activeViewingSlot] = `${viewingPickerDate}T${viewingPickerTime}`;
    setEdit({ ...edit, proposedViewingTimes });
    setViewingPickerOpen(false);
  };

  const clearViewingPicker = () => {
    if (activeViewingSlot == null) return;
    const proposedViewingTimes = [...edit.proposedViewingTimes];
    proposedViewingTimes[activeViewingSlot] = '';
    setEdit({ ...edit, proposedViewingTimes });
    setViewingPickerOpen(false);
  };

  const performShare = (channel: 'whatsapp' | 'facebook' | 'linkedin' | 'email' | 'link', shareMessage: string) => {
    const shareWindow = channel === 'facebook' || channel === 'linkedin'
      ? openShareWindow()
      : null;

    shareProperty.mutate({ id: propertyId, data: { channel } }, {
      onSuccess: async () => {
        // Social platforms cannot access a Replit/local preview URL. Always
        // give them the canonical public QuickProp preview in development too.
        const publicOrigin = channel === 'facebook' || channel === 'linkedin'
          ? QUICKPROP_PUBLIC_ORIGIN
          : getQuickPropPublicOrigin();
        const previewMode = isQuickPropPreview();
        const propertyUrl = `${publicOrigin}/properties/${encodeURIComponent(property.reference.toLowerCase())}`;
        const previewUrl = `${publicOrigin}/api/share/properties/${encodeURIComponent(property.reference)}?v=${QUICKPROP_SHARE_PREVIEW_VERSION}`;

        try {
          if (channel === 'whatsapp') {
            const card = await createPropertyShareCard(property, agencyColors.primaryColor);
            const result = await shareCardWithCaption(
              card,
              shareMessage,
              property.title,
              `quickprop-${property.reference}.jpg`,
            );
            toast({
              title: 'Property ready to share',
              description: result === 'shared'
                ? 'The property image and caption were sent to the share sheet.'
                : 'The property image was downloaded and the caption was opened in WhatsApp.',
            });
            return;
          } else if (channel === 'facebook' || channel === 'linkedin') {
            if (channel === 'facebook' || channel === 'linkedin') {
              await ensurePublicSharePreview(previewUrl);
              const fallbackUrl = channel === 'facebook'
                ? getFacebookShareUrl(previewUrl, shareMessage)
                : `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(previewUrl)}`;
              const fallbackWindow = shareWindow ?? openShareWindow();
              const opened = await openSocialShareLink(shareMessage, fallbackUrl, fallbackWindow);
              if (!opened) {
                toast({
                  title: 'Allow pop-ups to share',
                  description: 'Your browser blocked the new sharing tab. Allow pop-ups for QuickProp and try again.',
                  variant: 'destructive',
                });
                return;
              }
              toast({
                title: previewMode
                  ? `${channel[0].toUpperCase()}${channel.slice(1)} share opened`
                  : `${channel[0].toUpperCase()}${channel.slice(1)} ready to share`,
                description: previewMode
                   ? 'The link opened and your caption was copied. Paste it into the post if Facebook does not prefill it.'
                  : `The ${channel} link was opened and your edited caption was copied.`,
              });
              return;
            }
          } else if (channel === 'email') {
            window.location.href = `mailto:?subject=${encodeURIComponent(property.title)}&body=${encodeURIComponent(shareMessage)}`;
          } else {
            await navigator.clipboard.writeText(shareMessage);
          }
          const description = channel === 'link'
            ? 'Property details and link copied to clipboard.'
            : `Opened ${channel}.`;
          toast({ title: 'Property ready to share', description });
        } catch (error) {
          if (shareWindow && !shareWindow.closed) shareWindow.close();
          toast({
            title: 'Could not share property',
            description: error instanceof Error
              ? error.message
              : 'The public QuickProp preview is not available yet.',
            variant: 'destructive',
          });
        }
      },
      onError: (error) => {
        if (shareWindow && !shareWindow.closed) shareWindow.close();
        toast({
          title: 'Could not share property',
          description: error instanceof Error
            ? error.message
            : 'The live QuickProp publishing service is not available yet.',
          variant: 'destructive',
        });
      },
    });
  };

  const handleShare = (channel: 'whatsapp' | 'facebook' | 'linkedin' | 'email' | 'link') => {
    const canSharePublicPreview = PUBLIC_PROPERTY_STATUSES.has(property.status)
      && PUBLIC_PROPERTY_AVAILABILITY.has(property.availabilityStatus ?? 'available');
    if ((channel === 'facebook' || channel === 'linkedin') && !canSharePublicPreview) {
      toast({
        title: 'Publish this property first',
        description: 'Facebook and LinkedIn previews are only available for public listings.',
        variant: 'destructive',
      });
      return;
    }
    const publicOrigin = channel === 'facebook' || channel === 'linkedin'
      ? QUICKPROP_PUBLIC_ORIGIN
      : getQuickPropPublicOrigin();
    const propertyUrl = `${publicOrigin}/properties/${encodeURIComponent(property.reference.toLowerCase())}`;
    const shareMessage = channel === 'facebook' || channel === 'linkedin'
      ? buildPropertySocialCaption(property, propertyUrl)
      : buildPropertyShareCaption(property, propertyUrl);

    performShare(channel, shareMessage);
  };

  const handleTemplateFlyer = () => {
    const templatePath = flyerTemplateQuery.data?.templatePath;
    if (!templatePath) {
      toast({
        title: 'Upload a flyer template first',
        description: 'Open Settings to upload your agent flyer image.',
      });
      navigate('/settings#flyer-template-settings');
      return;
    }
    if (!property) return;

    const publicOrigin = getQuickPropPublicOrigin();
    const propertyUrl = `${publicOrigin}/properties/${encodeURIComponent(property.reference.toLowerCase())}`;
    const shareMessage = buildPropertyShareCaption(property, propertyUrl);
    shareProperty.mutate({ id: propertyId, data: { channel: 'whatsapp' } }, {
      onSuccess: async () => {
        try {
          const templateUrl = `${window.location.origin}/api/storage${templatePath}`;
          const card = await createPropertyTemplateFlyer(
            property,
            templateUrl,
            agencyColors.primaryColor,
            currentUser?.name,
            currentUser?.phone ?? undefined,
          );
          const result = await shareCardWithCaption(
            card,
            shareMessage,
            property.title,
            `quickprop-${property.reference}-template.jpg`,
          );
          toast({
            title: 'Template flyer ready',
            description: result === 'shared'
              ? 'Your flyer and caption were sent to the share sheet.'
              : 'Your flyer was downloaded and the caption was opened in WhatsApp.',
          });
        } catch (error) {
          toast({
            title: 'Could not create template flyer',
            description: error instanceof Error ? error.message : 'Please try again.',
            variant: 'destructive',
          });
        }
      },
      onError: (error) => toast({
        title: 'Could not prepare template flyer',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      }),
    });
  };

  const confirmAvailability = () => {
    updateHealth.mutate({ id: propertyId, data: { action: 'still_available' } }, {
      onSuccess: () => toast({ title: 'Availability confirmed', description: 'This property is marked current for today.' }),
      onError: () => toast({ title: 'Could not confirm availability', variant: 'destructive' }),
    });
  };

  const handleEditSave = () => {
    const price = edit.priceOnApplication ? 0 : Number(edit.price);
    const photos = edit.photos.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean);
    const invalidViewingTime = edit.proposedViewingTimes.some((value) => (
      value && !isViewingDateTimeAllowed(value.slice(0, 10), value.slice(11, 16))
    ));
    if (invalidViewingTime) {
      toast({
        title: 'Update viewing times',
        description: 'Today’s viewing time must be at least one hour from now. Future dates are also allowed.',
        variant: 'destructive',
      });
      return;
    }
    const proposedViewingTimes = edit.proposedViewingTimes
      .filter(Boolean)
      .map((value) => new Date(value))
      .filter((value) => !Number.isNaN(value.getTime()))
      .slice(0, 3)
      .map((value) => value.toISOString());
    if (!edit.title.trim() || !edit.suburb.trim() || !edit.city.trim() || (!edit.priceOnApplication && (!Number.isFinite(price) || price <= 0))) {
      toast({ title: 'Title, location and price are required', variant: 'destructive' });
      return;
    }
    if (PUBLIC_PROPERTY_STATUSES.has(property.status) && photos.length === 0) {
      toast({ title: 'Public listings need at least one photo', description: 'Save the property as a draft before removing its last photo.', variant: 'destructive' });
      return;
    }
    updateProperty.mutate({
      id: propertyId,
      data: {
        title: edit.title.trim(),
        propertyType: edit.propertyType,
        listingType: edit.listingType,
        price,
        priceOnApplication: edit.priceOnApplication,
        negotiable: edit.negotiable,
        hasTitleDeed: edit.listingType === 'sale' && edit.hasTitleDeed,
        suburb: edit.suburb.trim(),
        city: edit.city.trim(),
        address: edit.address.trim() || undefined,
        addressVisible: Boolean(edit.address.trim() && edit.addressVisible),
        bedrooms: edit.bedrooms ? Number(edit.bedrooms) : undefined,
        bathrooms: edit.bathrooms ? Number(edit.bathrooms) : undefined,
        parking: edit.parking ? Number(edit.parking) : undefined,
        landSize: edit.landSize ? Number(edit.landSize) : undefined,
        buildingSize: edit.buildingSize ? Number(edit.buildingSize) : undefined,
        levies: edit.levies ? Number(edit.levies) : undefined,
        rates: edit.rates ? Number(edit.rates) : undefined,
        description: edit.description.trim() || undefined,
         features: edit.features,
        photos,
        coverImage: edit.coverImage || photos[0] || '',
        videoUrl: edit.videoUrl.trim() || undefined,
         proposedViewingTimes,
         sellerName: edit.sellerName.trim() || undefined,
         sellerPhone: edit.sellerPhone.trim() || undefined,
         sellerEmail: edit.sellerEmail.trim() || undefined,
         sellerNotes: edit.sellerNotes.trim() || undefined,
         privateNotes: edit.sellerNotes.trim() || undefined,
         mandateType: edit.mandateType,
         mandateExpiry: edit.mandateExpiry || undefined,
         collaborationEnabled: edit.collaborationEnabled,
      },
    }, {
      onSuccess: () => {
        setEditOpen(false);
        toast({ title: 'Listing updated', description: `${edit.title} was saved.` });
      },
      onError: (error: Error) => toast({ title: 'Could not update listing', description: error.message, variant: 'destructive' }),
    });
  };

  return (
    <div className="p-8 max-w-[1600px] mx-auto space-y-6">
      <Dialog open={saleDialogOpen} onOpenChange={setSaleDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{saleConfirmation ? 'Conveyancer confirmation pending' : 'Mark property as sold'}</DialogTitle>
          </DialogHeader>
          {saleConfirmation ? (
            <div className="space-y-4">
              <p className="text-sm leading-6 text-muted-foreground">
                The sale is recorded, but it will not appear on your public agent profile until {saleConfirmation.conveyancerName} confirms it.
              </p>
              <div className="flex flex-wrap gap-2">
                {saleConfirmation.conveyancerEmail && (
                  <Button
                    onClick={() => {
                      const subject = `Please confirm completed sale — ${property.reference}`;
                      const body = `Hello ${saleConfirmation.conveyancerName},\n\nPlease confirm the completed sale of ${property.title} (${property.reference}) for ${property.currency} ${salePrice || 'the agreed price'}.\n\nConfirm securely here: ${saleConfirmation.confirmationUrl}\n\nThank you.`;
                      window.location.href = `mailto:${encodeURIComponent(saleConfirmation.conveyancerEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
                    }}
                    data-testid="button-share-sale-confirmation-email"
                  >
                    <Mail className="mr-2 h-4 w-4" /> Open email draft
                  </Button>
                )}
                {saleConfirmation.conveyancerPhone && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const phone = saleConfirmation.conveyancerPhone.replace(/\D/g, '');
                      const text = `Hello ${saleConfirmation.conveyancerName}, please confirm the completed sale of ${property.title} (${property.reference}) using this secure link: ${saleConfirmation.confirmationUrl}`;
                      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
                    }}
                    data-testid="button-share-sale-confirmation-whatsapp"
                  >
                    <MessageCircle className="mr-2 h-4 w-4" /> Open WhatsApp
                  </Button>
                )}
              </div>
              <p className="break-all rounded-md bg-muted p-3 text-xs text-muted-foreground">{saleConfirmation.confirmationUrl}</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSaleDialogOpen(false)}>Done</Button>
              </DialogFooter>
            </div>
          ) : (
            <>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  The sale will appear on your public profile only after the conveyancer confirms it using a secure link.
                </p>
                <div className="space-y-2">
                  <label htmlFor="sale-price" className="text-sm font-medium">Final sale price ({property.currency}, optional)</label>
                  <Input id="sale-price" inputMode="decimal" value={salePrice} onChange={(event) => setSalePrice(event.target.value)} placeholder="Enter sale price" autoFocus />
                </div>
                <div className="space-y-2">
                  <label htmlFor="sale-date" className="text-sm font-medium">Sale date (optional)</label>
                  <Input id="sale-date" type="date" value={saleDate} onChange={(event) => setSaleDate(event.target.value)} />
                </div>
                <div className="space-y-2">
                  <label htmlFor="sale-conveyancer-name" className="text-sm font-medium">Conveyancer name</label>
                  <Input id="sale-conveyancer-name" value={conveyancerName} onChange={(event) => setConveyancerName(event.target.value)} placeholder="Name of conveyancer" />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <label htmlFor="sale-conveyancer-email" className="text-sm font-medium">Email</label>
                    <Input id="sale-conveyancer-email" type="email" value={conveyancerEmail} onChange={(event) => setConveyancerEmail(event.target.value)} placeholder="name@example.com" />
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="sale-conveyancer-phone" className="text-sm font-medium">WhatsApp number</label>
                    <Input id="sale-conveyancer-phone" type="tel" value={conveyancerPhone} onChange={(event) => setConveyancerPhone(event.target.value)} placeholder="+263…" />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">Enter at least one contact method. QuickProp opens a message draft; the agent sends it.</p>
                {markPropertySold.isError && <p role="alert" className="text-sm text-destructive">{markPropertySold.error.message}</p>}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSaleDialogOpen(false)}>Cancel</Button>
                <Button onClick={handleConfirmSale} disabled={markPropertySold.isPending}>
                  {markPropertySold.isPending ? 'Saving…' : 'Save sold status'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={viewingPickerOpen} onOpenChange={setViewingPickerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Choose viewing slot {activeViewingSlot == null ? '' : activeViewingSlot + 1}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <p className="text-sm text-muted-foreground">
              Select today or a future date. Today’s viewing time must be at least one hour from now.
            </p>
            <div className="grid gap-2">
              <label className="text-sm font-medium">Date</label>
              <DateCalendar
                mode="single"
                selected={dateFromLocalValue(viewingPickerDate)}
                defaultMonth={dateFromLocalValue(viewingPickerDate) ?? minimumViewingCalendarDate()}
                onSelect={(date) => {
                  if (date) {
                    const dateValue = format(date, 'yyyy-MM-dd');
                    setViewingPickerDate(dateValue);
                    setViewingPickerTime((current) => isViewingDateTimeAllowed(dateValue, current) ? current : '');
                  }
                }}
                disabled={{ before: minimumViewingCalendarDate() }}
                className="w-full rounded-md border bg-background [--cell-size:2.5rem]"
                classNames={{
                  root: 'w-full',
                  month: 'w-full',
                }}
              />
            </div>
            <div className="grid gap-2">
              <label htmlFor="viewing-picker-time" className="text-sm font-medium">Time</label>
              <Input
                id="viewing-picker-time"
                data-testid="input-viewing-time"
                type="time"
                step={30 * 60}
                min={minimumTimeForToday}
                value={viewingPickerTime}
                disabled={!viewingPickerDate || (isViewingDateToday && !minimumTimeForToday)}
                onChange={(event) => {
                  const time = event.target.value;
                  setViewingPickerTime(isViewingDateTimeAllowed(viewingPickerDate, time) ? time : '');
                }}
              />
              <p className="text-xs text-muted-foreground">
                Choose a morning or afternoon time in 30-minute steps.
              </p>
              {isViewingDateToday && !minimumTimeForToday && (
                <p className="text-xs text-muted-foreground">No viewing times remain today. Choose a future date.</p>
              )}
            </div>
          </div>
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <Button type="button" variant="ghost" onClick={clearViewingPicker} disabled={activeViewingSlot == null}>
              Clear slot
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setViewingPickerOpen(false)}>Cancel</Button>
              <Button type="button" onClick={applyViewingPicker}>Use this slot</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit listing</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <label htmlFor="edit-title" className="text-sm font-medium">Title</label>
              <Input id="edit-title" value={edit.title} onChange={(event) => setEdit({ ...edit, title: event.target.value })} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <label className="text-sm font-medium">Property type</label>
                <Select value={edit.propertyType} onValueChange={(value) => setEdit({ ...edit, propertyType: value })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{['house', 'apartment', 'townhouse', 'stand', 'commercial', 'industrial', 'farm', 'mine'].map((value) => <SelectItem key={value} value={value} className="capitalize">{value}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium">Listing type</label>
                <Select value={edit.listingType} onValueChange={(value) => setEdit({
                  ...edit,
                  listingType: value,
                  hasTitleDeed: value === 'sale' ? (edit.listingType === 'sale' ? edit.hasTitleDeed : false) : false,
                })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="sale">For Sale</SelectItem><SelectItem value="rent">To Rent</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="grid gap-2">
                <label htmlFor="edit-price-mode" className="text-sm font-medium">Price</label>
                <div className="flex gap-2">
                  <Select value={edit.priceOnApplication ? 'poa' : 'price'} onValueChange={(value) => setEdit({ ...edit, priceOnApplication: value === 'poa' })}>
                    <SelectTrigger id="edit-price-mode" className={edit.priceOnApplication ? 'w-full' : 'w-28 shrink-0'}><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="price">Price</SelectItem><SelectItem value="poa">POA</SelectItem></SelectContent>
                  </Select>
                  {!edit.priceOnApplication && <Input id="edit-price" inputMode="decimal" value={edit.price} onChange={(event) => setEdit({ ...edit, price: event.target.value })} />}
                </div>
              </div>
              <div className="grid gap-2"><label htmlFor="edit-bedrooms" className="text-sm font-medium">Bedrooms</label><Input id="edit-bedrooms" inputMode="numeric" value={edit.bedrooms} onChange={(event) => setEdit({ ...edit, bedrooms: event.target.value })} /></div>
              <div className="grid gap-2"><label htmlFor="edit-bathrooms" className="text-sm font-medium">Bathrooms</label><Input id="edit-bathrooms" inputMode="numeric" value={edit.bathrooms} onChange={(event) => setEdit({ ...edit, bathrooms: event.target.value })} /></div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid gap-2"><label htmlFor="edit-suburb" className="text-sm font-medium">Suburb</label><Input id="edit-suburb" value={edit.suburb} onChange={(event) => setEdit({ ...edit, suburb: event.target.value })} /></div>
              <div className="grid gap-2"><label htmlFor="edit-city" className="text-sm font-medium">City</label><Input id="edit-city" value={edit.city} onChange={(event) => setEdit({ ...edit, city: event.target.value })} /></div>
            </div>
            <div className="grid gap-2 rounded-lg border bg-muted/30 p-4">
              <label htmlFor="edit-address" className="text-sm font-medium">Full property address</label>
              <Input id="edit-address" value={edit.address} onChange={(event) => setEdit({ ...edit, address: event.target.value })} />
              <div className="flex items-center justify-between gap-4">
                <div><label htmlFor="edit-address-visible" className="text-sm font-medium">Show exact address on website</label><p className="text-xs text-muted-foreground">Keep this off to show only suburb and city.</p></div>
                <Switch id="edit-address-visible" checked={edit.addressVisible} disabled={!edit.address.trim()} onCheckedChange={(checked) => setEdit({ ...edit, addressVisible: checked })} />
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border bg-muted/30 px-4 py-3">
              <div><label htmlFor="edit-negotiable" className="text-sm font-medium">Price is negotiable</label><p className="text-xs text-muted-foreground">Show buyers that the asking price can be discussed.</p></div>
              <Switch id="edit-negotiable" checked={edit.negotiable} onCheckedChange={(checked) => setEdit({ ...edit, negotiable: checked })} />
            </div>
            {edit.listingType === 'sale' && (
              <div className="flex items-center justify-between gap-4 rounded-lg border bg-muted/30 px-4 py-3">
                <div><label className="text-sm font-medium">Title deed available?</label><p className="text-xs text-muted-foreground">Only shown to buyers when confirmed.</p></div>
                <div className="flex gap-2" role="radiogroup" aria-label="Title deed status">
                  {[true, false].map((value) => (
                    <Button
                      key={String(value)}
                      type="button"
                      size="sm"
                      variant={edit.hasTitleDeed === value ? 'default' : 'outline'}
                      role="radio"
                      aria-checked={edit.hasTitleDeed === value}
                      onClick={() => setEdit({ ...edit, hasTitleDeed: value })}
                    >
                      {value ? 'Yes' : 'No'}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div className="grid gap-2"><label htmlFor="edit-parking" className="text-sm font-medium">Garages</label><Input id="edit-parking" inputMode="numeric" value={edit.parking} onChange={(event) => setEdit({ ...edit, parking: event.target.value })} /></div>
              <div className="grid gap-2"><label htmlFor="edit-land" className="text-sm font-medium">Land m²</label><Input id="edit-land" inputMode="decimal" value={edit.landSize} onChange={(event) => setEdit({ ...edit, landSize: event.target.value })} /></div>
              <div className="grid gap-2"><label htmlFor="edit-building" className="text-sm font-medium">Floor m²</label><Input id="edit-building" inputMode="decimal" value={edit.buildingSize} onChange={(event) => setEdit({ ...edit, buildingSize: event.target.value })} /></div>
              <div className="grid gap-2"><label htmlFor="edit-levies" className="text-sm font-medium">Levies / month</label><Input id="edit-levies" inputMode="decimal" value={edit.levies} onChange={(event) => setEdit({ ...edit, levies: event.target.value })} /></div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid gap-2"><label htmlFor="edit-rates" className="text-sm font-medium">Rates / month</label><Input id="edit-rates" inputMode="decimal" value={edit.rates} onChange={(event) => setEdit({ ...edit, rates: event.target.value })} /></div>
             <div className="grid gap-3">
               <div className="flex items-center justify-between gap-3">
                 <div>
                   <label className="text-sm font-medium">Property video</label>
                   <p className="text-xs text-muted-foreground">Upload a short walkthrough video.</p>
                 </div>
                 <div className="flex shrink-0 gap-2">
                   <input ref={editVideoInputRef} type="file" accept="video/*" className="hidden" onChange={handleEditVideoUpload} />
                   <Button type="button" variant="outline" size="sm" onClick={() => editVideoInputRef.current?.click()} disabled={photoUploadPending}>
                     {photoUploadPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Video className="mr-2 h-4 w-4" />}
                     Add video
                   </Button>
                 </div>
               </div>
               {edit.videoUrl && (
                 <div className="flex items-center gap-3 rounded-lg border bg-background p-2">
                   <video src={edit.videoUrl} muted controls className="h-20 w-32 rounded object-cover" />
                   <div className="min-w-0 flex-1">
                     <p className="truncate text-xs text-muted-foreground">{edit.videoUrl}</p>
                   </div>
                   <Button type="button" variant="ghost" size="sm" onClick={() => setEdit({ ...edit, videoUrl: '' })}>
                     <X className="mr-1 h-4 w-4" /> Remove
                   </Button>
                 </div>
               )}
             </div>
             <div className="grid gap-3 rounded-lg border bg-muted/30 p-4">
               <div className="flex items-start justify-between gap-3">
                 <div>
                   <label htmlFor="edit-photos" className="text-sm font-medium">Property photos</label>
                    <p className="mt-1 text-xs text-muted-foreground">Choose which photo appears as the cover.</p>
                 </div>
                 <div className="shrink-0">
                   <input ref={editPhotoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleEditPhotoUpload} />
                   <Button type="button" variant="outline" size="sm" onClick={() => editPhotoInputRef.current?.click()} disabled={photoUploadPending}>
                     {photoUploadPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                     Add photos
                   </Button>
                 </div>
               </div>
               {editPhotoUrls.length > 0 && (
                 <div className="flex flex-wrap gap-3">
                    {editPhotoUrls.map((url, index) => {
                      const isCoverPhoto = edit.coverImage === url;
                      return (
                        <div key={`${url}-${index}`} className="w-32">
                          <div className="group relative h-24 w-32 overflow-hidden rounded-lg border bg-background">
                            <img src={url} alt={`Property photo ${index + 1}`} className="h-full w-full object-cover" />
                            {isCoverPhoto && (
                              <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">Cover</span>
                            )}
                            <button
                              type="button"
                              aria-label={`Remove photo ${index + 1}`}
                              data-testid={`button-remove-property-photo-${index + 1}`}
                              onClick={() => {
                                setEdit((current) => {
                                  const photos = current.photos.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean)
                                    .filter((_, photoIndex) => photoIndex !== index);
                                  return {
                                    ...current,
                                    photos: photos.join('\n'),
                                    coverImage: photos.includes(current.coverImage) ? current.coverImage : photos[0] ?? '',
                                  };
                                });
                              }}
                              className="absolute right-1 top-1 rounded-full bg-black/70 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={isCoverPhoto ? 'default' : 'outline'}
                            className="mt-2 w-full"
                            aria-pressed={isCoverPhoto}
                            aria-label={isCoverPhoto ? `Photo ${index + 1} is the cover photo` : `Set photo ${index + 1} as cover`}
                            data-testid={`button-set-cover-photo-${index + 1}`}
                            onClick={() => setEdit((current) => ({ ...current, coverImage: url }))}
                          >
                            {isCoverPhoto && <CheckCircle2 className="mr-2 h-4 w-4" />}
                            {isCoverPhoto ? 'Cover photo' : 'Set as cover'}
                          </Button>
                        </div>
                      );
                    })}
                 </div>
               )}
             </div>
            </div>
             <div className="grid gap-3 rounded-lg border bg-muted/30 p-4">
               <div>
                 <label className="text-sm font-medium">Proposed viewing times</label>
                 <p className="mt-1 text-xs text-muted-foreground">Choose up to 3 available days and times for buyers.</p>
               </div>
               <div className="grid min-w-0 gap-3 lg:grid-cols-3">
                 {Array.from({ length: 3 }, (_, index) => (
                   <div key={`viewing-slot-${index}`} className="grid min-w-0 gap-2">
                     <label htmlFor={`edit-viewing-${index}`} className="text-xs font-medium text-muted-foreground">
                       Slot {index + 1}
                     </label>
                     <Button
                       id={`edit-viewing-${index}`}
                       type="button"
                       variant="outline"
                       className="h-auto min-h-10 min-w-0 justify-start whitespace-normal text-left font-normal"
                       onClick={() => openViewingPicker(index)}
                     >
                       {formatViewingSlot(edit.proposedViewingTimes[index] ?? '')}
                     </Button>
                   </div>
                 ))}
               </div>
             </div>
            <div className="grid gap-2"><label htmlFor="edit-description" className="text-sm font-medium">Description</label><Textarea id="edit-description" rows={4} value={edit.description} onChange={(event) => setEdit({ ...edit, description: event.target.value })} /></div>
             <div className="grid gap-3 rounded-lg border bg-muted/30 p-4">
               <div><label className="text-sm font-medium">Property features</label><p className="mt-1 text-xs text-muted-foreground">{edit.features.length} selected. Choose all that apply.</p></div>
               <div className="flex flex-wrap gap-2">
                 {PROPERTY_FEATURES.map((feature) => (
                   <Button key={feature} type="button" size="sm" variant={edit.features.includes(feature) ? 'default' : 'outline'} onClick={() => setEdit({ ...edit, features: edit.features.includes(feature) ? edit.features.filter((item) => item !== feature) : [...edit.features, feature] })} className="rounded-full">
                     {feature}
                   </Button>
                 ))}
               </div>
             </div>
             <div className="grid gap-4 rounded-lg border bg-muted/30 p-4">
               <div><label className="text-sm font-medium">Seller details</label><p className="mt-1 text-xs text-muted-foreground">Private information used by your agency.</p></div>
               <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                 <div className="grid gap-2"><label htmlFor="edit-seller-name" className="text-sm font-medium">Seller name</label><Input id="edit-seller-name" value={edit.sellerName} onChange={(event) => setEdit({ ...edit, sellerName: event.target.value })} /></div>
                 <div className="grid gap-2"><label htmlFor="edit-seller-phone" className="text-sm font-medium">Phone</label><Input id="edit-seller-phone" value={edit.sellerPhone} onChange={(event) => setEdit({ ...edit, sellerPhone: event.target.value })} /></div>
               </div>
               <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                 <div className="grid gap-2"><label htmlFor="edit-seller-email" className="text-sm font-medium">Email</label><Input id="edit-seller-email" type="email" value={edit.sellerEmail} onChange={(event) => setEdit({ ...edit, sellerEmail: event.target.value })} /></div>
                 <div className="grid gap-2"><label htmlFor="edit-mandate-expiry" className="text-sm font-medium">Mandate expiry</label><Input id="edit-mandate-expiry" type="date" value={edit.mandateExpiry} onChange={(event) => setEdit({ ...edit, mandateExpiry: event.target.value })} /></div>
               </div>
               <div className="grid gap-2">
                 <label className="text-sm font-medium">Mandate type</label>
                 <Select value={edit.mandateType} onValueChange={(value: 'open' | 'sole') => setEdit({ ...edit, mandateType: value })}>
                   <SelectTrigger><SelectValue /></SelectTrigger>
                   <SelectContent><SelectItem value="open">Open</SelectItem><SelectItem value="sole">Sole</SelectItem></SelectContent>
                 </Select>
               </div>
               <div className="grid gap-2"><label htmlFor="edit-seller-notes" className="text-sm font-medium">Internal notes</label><Textarea id="edit-seller-notes" rows={3} value={edit.sellerNotes} onChange={(event) => setEdit({ ...edit, sellerNotes: event.target.value })} /></div>
             </div>
             <div className="flex items-center justify-between gap-4 rounded-lg border bg-muted/30 px-4 py-3">
               <div><label htmlFor="edit-collaboration" className="text-sm font-medium">Open to collaboration?</label><p className="text-xs text-muted-foreground">Allow other QuickProp agents to request collaboration.</p></div>
               <Switch id="edit-collaboration" checked={edit.collaborationEnabled} onCheckedChange={(checked) => setEdit({ ...edit, collaborationEnabled: checked })} />
             </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button onClick={handleEditSave} disabled={updateProperty.isPending}>{updateProperty.isPending ? 'Saving...' : 'Save changes'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Header */}
       <div className="flex flex-col gap-4">
         <div className="flex min-w-0 items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => window.history.back()} className="rounded-full">
            <ArrowLeft className="w-5 h-5" />
          </Button>
           <div className="min-w-0 flex-1">
             <div className="relative -top-[0.5cm] flex items-center gap-3 mb-1">
               <h1 className="min-w-0 flex-1 truncate whitespace-nowrap text-3xl font-bold tracking-tight text-foreground">{property.title}</h1>
               <Badge variant="outline" className="shrink-0 uppercase font-bold tracking-wider">{property.reference}</Badge>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <MapPin className="w-4 h-4" />
              {property.address ? `${property.address}, ` : ''}{property.suburb}, {property.city}
            </div>
          </div>
        </div>
        
         <div className="flex w-full flex-wrap items-center gap-3">
          <Select value={sellingStatus} onValueChange={handleSellingStatusChange} disabled={updateProperty.isPending}>
            <SelectTrigger className="w-[250px] whitespace-nowrap bg-card font-semibold" aria-label="Selling Status">
              <span className="mr-1 text-muted-foreground">Selling Status:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="available">Available</SelectItem>
              <SelectItem value="under_offer">Under Offer</SelectItem>
              <SelectItem value="sold">Sold</SelectItem>
              <SelectItem value="withdrawn">Withdrawn</SelectItem>
            </SelectContent>
          </Select>
          <Select value={listingVisibility} onValueChange={handleVisibilityChange} disabled={updateProperty.isPending}>
            <SelectTrigger className="w-[180px] bg-card font-semibold capitalize">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="public" disabled={!property.photos?.some(photo => photo.trim())}>Publicly Listed</SelectItem>
              <SelectItem value="internal_only">Internally Only</SelectItem>
            </SelectContent>
          </Select>
          {!property.photos?.some(photo => photo.trim()) && (
            <span className="text-xs text-muted-foreground">Add at least one photo to publish.</span>
          )}
          <Button variant="outline" className="shadow-sm" onClick={() => setEditOpen(true)}>
            <PenLine className="w-4 h-4 mr-2" />
            Edit
          </Button>
          <Button onClick={handleGenerateBrochure} disabled={generateBrochure.isPending} variant="secondary" className="shadow-sm">
            {generateBrochure.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
            Brochure
          </Button>
          <Dialog>
            <DialogTrigger asChild>
              <Button className="shadow-sm">
                <Share2 className="w-4 h-4 mr-2" />
                Share
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Share Property</DialogTitle>
              </DialogHeader>
              <div className="space-y-2.5 py-4">
                <button
                  type="button"
                  onClick={() => handleShare('whatsapp')}
                  disabled={shareProperty.isPending}
                  className="group flex w-full items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#25D366]">
                    <MessageCircle className="h-5 w-5 text-white" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">WhatsApp</p>
                    <p className="text-xs text-muted-foreground">Open WhatsApp with this property</p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>

                <button
                  type="button"
                  onClick={handleTemplateFlyer}
                  disabled={shareProperty.isPending || flyerTemplateQuery.isLoading}
                  className="group flex w-full items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-40"
                  data-testid="share-template-flyer"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10">
                    <ImageIcon className="h-5 w-5 text-primary" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">Template Flyer</p>
                    <p className="text-xs text-muted-foreground">
                      {flyerTemplateQuery.data?.templatePath
                        ? 'Use your saved design for this property'
                        : 'Upload your agent template in Settings'}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>

                <button
                  type="button"
                  onClick={() => handleShare('facebook')}
                  disabled={shareProperty.isPending || !PUBLIC_PROPERTY_STATUSES.has(property.status) || !PUBLIC_PROPERTY_AVAILABILITY.has(property.availabilityStatus ?? 'available')}
                  className="group flex w-full items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#1877F2]">
                    <Facebook className="h-5 w-5 text-white" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">Facebook</p>
                    <p className="text-xs text-muted-foreground">
                      {PUBLIC_PROPERTY_STATUSES.has(property.status) ? 'Share this property on Facebook' : 'Publish listing to share on Facebook'}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>

                <button
                  type="button"
                  onClick={() => handleShare('linkedin')}
                  disabled={shareProperty.isPending || !PUBLIC_PROPERTY_STATUSES.has(property.status) || !PUBLIC_PROPERTY_AVAILABILITY.has(property.availabilityStatus ?? 'available')}
                  className="group flex w-full items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0A66C2]">
                    <Linkedin className="h-5 w-5 text-white" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">LinkedIn</p>
                    <p className="text-xs text-muted-foreground">
                      {PUBLIC_PROPERTY_STATUSES.has(property.status) ? 'Share this property as a post' : 'Publish listing to share on LinkedIn'}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button type="button" variant="outline" onClick={() => handleShare('email')} disabled={shareProperty.isPending}>
                    <Mail className="mr-2 h-4 w-4" />
                    Email
                  </Button>
                  <Button type="button" variant="outline" onClick={() => handleShare('link')} disabled={shareProperty.isPending}>
                    <LinkIcon className="mr-2 h-4 w-4" />
                    Copy Link
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column - Main Details */}
        <div className="lg:col-span-2 space-y-8">
          {/* Cover Photo */}
          <div className="rounded-xl overflow-hidden aspect-video bg-muted relative border border-border shadow-sm">
            {coverPhoto ? (
              <img src={coverPhoto} alt={property.title} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground">
                <ImageIcon className="w-16 h-16 mb-4 opacity-50" />
                <p>No photos uploaded</p>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={handlePhotoUpload}
                />
                <Button
                  variant="outline"
                  className="mt-4"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={photoUploadPending}
                >
                  {photoUploadPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {photoUploadPending ? 'Uploading...' : 'Upload Photos'}
                </Button>
              </div>
            )}
            <div className="absolute top-4 left-4 flex gap-2">
              <Badge className="bg-background/90 text-foreground backdrop-blur font-bold text-lg px-3 py-1 shadow-sm">
                {property.priceOnApplication ? 'POA' : `${property.currency} ${property.price.toLocaleString()}`}
              </Badge>
              <Badge variant="secondary" className="bg-primary/90 text-primary-foreground backdrop-blur font-bold px-3 py-1 capitalize shadow-sm">
                For {property.listingType}
              </Badge>
            </div>
          </div>

          <Tabs defaultValue="overview" className="w-full">
            <TabsList className="w-full justify-start border-b border-border rounded-none h-12 bg-transparent p-0">
              <TabsTrigger value="overview" className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none h-12 px-6">Overview</TabsTrigger>
              <TabsTrigger value="activity" className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none h-12 px-6">Activity & Price</TabsTrigger>
              <TabsTrigger value="viewings" className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none h-12 px-6">Viewings</TabsTrigger>
              <TabsTrigger value="documents" className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none h-12 px-6">Documents</TabsTrigger>
              {property.listingType === 'rent' && <TabsTrigger value="applications" className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none h-12 px-6">Applications</TabsTrigger>}
            </TabsList>

            {property.listingType === 'rent' && (
              <TabsContent value="applications" className="py-6">
                <PropertyApplications property={property} />
              </TabsContent>
            )}
            
            <TabsContent value="overview" className="py-6 space-y-8">
              {multiAgent && multiAgent.offers.length > 0 && (
                <Card className="border-primary/20 bg-primary/5">
                  <CardHeader className="pb-3 flex-row items-center justify-between">
                    <div>
                      <CardTitle className="text-base">Multi-agent property</CardTitle>
                      <CardDescription>{multiAgent.agencyCount} agency offer{multiAgent.agencyCount === 1 ? '' : 's'} · lowest {multiAgent.property.currency} {multiAgent.lowestPrice.toLocaleString()}</CardDescription>
                    </div>
                    <Button size="sm" variant="outline" onClick={confirmAvailability} disabled={updateHealth.isPending}>
                      <CheckCircle2 className="w-4 h-4 mr-2" />
                      Confirm available
                    </Button>
                  </CardHeader>
                  <CardContent className="grid gap-2 sm:grid-cols-2">
                    {multiAgent.offers.map((offer) => (
                      <div key={offer.id} className="rounded-md bg-background border border-border/60 p-3">
                        <div className="flex justify-between gap-3">
                          <div>
                            <p className="font-semibold text-sm">{offer.agencyName}</p>
                            {offer.mandateType === 'sole' && <p className="text-xs text-muted-foreground">{offer.agentName} · Sole mandate</p>}
                          </div>
                          <div className="flex items-center gap-2">
                            {editingOfferId === offer.relationshipId ? (
                              <>
                                <span className="text-xs text-muted-foreground">{offer.currency}</span>
                                <Input
                                  aria-label={`${offer.agencyName} asking price`}
                                  className="h-8 w-36 text-right"
                                  type="text"
                                  inputMode="decimal"
                                  value={offerPriceDraft}
                                  onChange={(event) => setOfferPriceDraft(event.target.value)}
                                  disabled={updateAgencyOfferPrice.isPending}
                                />
                                <Button size="sm" onClick={handleSaveOfferPrice} disabled={updateAgencyOfferPrice.isPending}>
                                  {updateAgencyOfferPrice.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => { setEditingOfferId(null); setOfferPriceDraft(''); }}
                                  disabled={updateAgencyOfferPrice.isPending}
                                >
                                  Cancel
                                </Button>
                              </>
                            ) : (
                              <>
                                <p className="font-bold text-sm">{offer.currency} {offer.askingPrice.toLocaleString()}</p>
                                {offer.relationshipId != null && (offer.agentId === currentUser?.id || currentUser?.role === 'admin' || currentUser?.role === 'principal') && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={`Edit ${offer.agencyName} offer price`}
                                    onClick={() => {
                                      setEditingOfferId(offer.relationshipId!);
                                      setOfferPriceDraft(String(offer.askingPrice));
                                    }}
                                  >
                                    <PenLine className="h-4 w-4" />
                                  </Button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <p className="mt-2 text-xs text-muted-foreground capitalize">{offer.verificationStatus} verification · {offer.priceStatus ?? 'current'} price</p>
                         {offer.assets?.[0]?.attributionName && (
                           <p className="mt-2 text-xs text-muted-foreground">Media attributed to {offer.assets[0].attributionName}</p>
                         )}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
              {/* Key Features */}
              <div className="flex flex-wrap gap-6 py-4 border-y border-border/50">
                {property.bedrooms != null && (
                  <div className="flex items-center gap-2">
                    <div className="p-2 bg-muted rounded"><Bed className="w-5 h-5 text-foreground" /></div>
                    <div>
                      <div className="text-xl font-bold">{property.bedrooms}</div>
                      <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Bedrooms</div>
                    </div>
                  </div>
                )}
                {property.bathrooms != null && (
                  <div className="flex items-center gap-2">
                    <div className="p-2 bg-muted rounded"><Bath className="w-5 h-5 text-foreground" /></div>
                    <div>
                      <div className="text-xl font-bold">{property.bathrooms}</div>
                      <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Bathrooms</div>
                    </div>
                  </div>
                )}
                {property.parking != null && (
                  <div className="flex items-center gap-2">
                    <div className="p-2 bg-muted rounded"><Car className="w-5 h-5 text-foreground" /></div>
                    <div>
                      <div className="text-xl font-bold">{property.parking}</div>
                      <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Parking</div>
                    </div>
                  </div>
                )}
                {property.landSize != null && (
                  <div className="flex items-center gap-2">
                    <div className="p-2 bg-muted rounded"><Square className="w-5 h-5 text-foreground" /></div>
                    <div>
                      <div className="text-xl font-bold">{property.landSize} <span className="text-sm font-normal text-muted-foreground">m²</span></div>
                      <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Land Size</div>
                    </div>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-muted rounded"><Building2 className="w-5 h-5 text-foreground" /></div>
                  <div>
                    <div className="text-xl font-bold capitalize">{property.propertyType.replace('_', ' ')}</div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wider font-semibold">Type</div>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-lg font-semibold mb-3">Description</h3>
                <p className="text-muted-foreground whitespace-pre-wrap leading-relaxed">
                  {property.description || 'No description provided.'}
                </p>
              </div>

              {property.features && property.features.length > 0 && (
                <div>
                  <h3 className="text-lg font-semibold mb-3">Features</h3>
                  <div className="flex flex-wrap gap-2">
                    {property.features.map(f => (
                      <Badge key={f} variant="secondary" className="px-3 py-1 bg-muted">{f}</Badge>
                    ))}
                  </div>
                </div>
              )}
            </TabsContent>

            <TabsContent value="activity" className="py-6 space-y-6">
               <div className="grid grid-cols-2 gap-6">
                 <Card>
                   <CardHeader>
                     <CardTitle className="text-base flex items-center"><Tag className="w-4 h-4 mr-2" /> Price History</CardTitle>
                   </CardHeader>
                   <CardContent>
                     {priceHistory && priceHistory.length > 0 ? (
                       <div className="space-y-4">
                         {priceHistory.map((ph, idx) => (
                           <div key={ph.id} className="flex justify-between items-center text-sm">
                             <div className="flex flex-col">
                               <span className="font-semibold text-foreground">{property.currency} {ph.price.toLocaleString()}</span>
                               <span className="text-xs text-muted-foreground">{format(new Date(ph.changedAt), 'MMM d, yyyy')}</span>
                             </div>
                             {ph.previousPrice && (
                               <div className={`flex items-center gap-1 font-medium ${ph.price > ph.previousPrice ? 'text-green-600' : 'text-red-600'}`}>
                                 {ph.price > ph.previousPrice ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                                 {Math.abs(((ph.price - ph.previousPrice) / ph.previousPrice) * 100).toFixed(1)}%
                               </div>
                             )}
                           </div>
                         ))}
                       </div>
                     ) : <p className="text-sm text-muted-foreground">No price changes recorded.</p>}
                   </CardContent>
                 </Card>

                 <Card>
                   <CardHeader>
                     <CardTitle className="text-base flex items-center"><Activity className="w-4 h-4 mr-2" /> Activity Log</CardTitle>
                   </CardHeader>
                   <CardContent>
                     {activity && activity.length > 0 ? (
                       <div className="space-y-4 relative before:absolute before:inset-0 before:ml-2 before:-translate-x-px md:before:mx-auto md:before:translate-x-0 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-transparent before:via-muted before:to-transparent">
                         {activity.slice(0, 5).map(act => (
                           <div key={act.id} className="relative flex items-center justify-between md:justify-normal md:odd:flex-row-reverse group is-active">
                             <div className="flex items-center justify-center w-5 h-5 rounded-full border border-background bg-muted text-muted-foreground group-[.is-active]:bg-primary group-[.is-active]:text-primary-foreground shadow shrink-0 md:order-1 md:group-odd:-translate-x-1/2 md:group-even:translate-x-1/2"></div>
                             <div className="w-[calc(100%-2rem)] md:w-[calc(50%-1.5rem)] p-3 rounded border border-border bg-card shadow-sm">
                               <div className="flex items-center justify-between mb-1">
                                 <div className="font-semibold text-sm">{act.type.replace('_', ' ')}</div>
                                 <time className="text-xs text-muted-foreground">{format(new Date(act.createdAt), 'MMM d')}</time>
                               </div>
                               <div className="text-xs text-muted-foreground">{act.message}</div>
                             </div>
                           </div>
                         ))}
                       </div>
                     ) : <p className="text-sm text-muted-foreground">No activity recorded.</p>}
                   </CardContent>
                 </Card>
               </div>
            </TabsContent>

            <TabsContent value="viewings" className="py-6">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-base flex items-center"><Eye className="w-4 h-4 mr-2" /> Viewings</CardTitle>
                    <CardDescription>Scheduled and past viewings</CardDescription>
                  </div>
                  <Button size="sm"><Calendar className="w-4 h-4 mr-2" /> Book</Button>
                </CardHeader>
                <CardContent>
                  {viewings && viewings.length > 0 ? (
                    <div className="divide-y">
                      {viewings.map(v => (
                        <div key={v.id} className="py-3 flex items-center justify-between">
                          <div>
                            <p className="font-medium text-sm">{v.buyerName || 'Unknown Buyer'}</p>
                            <p className="text-xs text-muted-foreground">{format(new Date(v.scheduledAt), 'MMM d, yyyy h:mm a')}</p>
                          </div>
                          <Badge variant={v.status === 'completed' ? 'default' : v.status === 'cancelled' ? 'destructive' : 'secondary'} className="capitalize">
                            {v.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : <p className="text-sm text-muted-foreground text-center py-8">No viewings scheduled.</p>}
                </CardContent>
              </Card>
            </TabsContent>
            
            <TabsContent value="documents" className="py-6">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-base flex items-center"><FileText className="w-4 h-4 mr-2" /> Documents</CardTitle>
                    <CardDescription>Mandates, title deeds, and reports</CardDescription>
                  </div>
                  <Button size="sm">Upload</Button>
                </CardHeader>
                <CardContent>
                  {documents && documents.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {documents.map(doc => (
                        <div key={doc.id} className="flex items-center justify-between p-3 border rounded-md hover:bg-muted/50 transition-colors">
                          <div className="flex items-center gap-3">
                            <FileText className="w-8 h-8 text-primary" />
                            <div>
                              <p className="font-medium text-sm line-clamp-1">{doc.name}</p>
                              <p className="text-xs text-muted-foreground capitalize">{doc.category.replace('_', ' ')} • {doc.sizeKb ? `${Math.round(doc.sizeKb/1024)}MB` : 'Unknown size'}</p>
                            </div>
                          </div>
                          <Button variant="ghost" size="icon"><Download className="w-4 h-4" /></Button>
                        </div>
                      ))}
                    </div>
                  ) : <p className="text-sm text-muted-foreground text-center py-8">No documents uploaded.</p>}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>

        {/* Right Column - Sidebars */}
        <div className="space-y-6">
          <Card>
            <CardHeader className="bg-muted/30 border-b border-border pb-4">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Performance</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="grid grid-cols-2 divide-x divide-y border-b border-border">
                <div className="p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{property.views || 0}</div>
                  <div className="text-xs font-medium text-muted-foreground mt-1">VIEWS</div>
                </div>
                <div className="p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{property.enquiries || 0}</div>
                  <div className="text-xs font-medium text-muted-foreground mt-1">ENQUIRIES</div>
                </div>
                <div className="p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{property.shares || 0}</div>
                  <div className="text-xs font-medium text-muted-foreground mt-1">SHARES</div>
                </div>
                <div className="p-4 text-center">
                  <div className="text-2xl font-bold text-foreground">{viewings?.length || 0}</div>
                  <div className="text-xs font-medium text-muted-foreground mt-1">VIEWINGS</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="bg-muted/30 border-b border-border pb-4">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-muted-foreground flex justify-between items-center">
                <span>Seller &amp; Agent</span>
                {property.mandateType === 'sole' && <Badge variant="secondary" className="text-[10px]">Sole Mandate</Badge>}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-md border bg-muted/20 p-3">
                  <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Assigned agent</div>
                    <div className="truncate text-sm font-semibold">
                      {assignedAgent?.name
                        ?? (property.agentId == null ? 'No agent assigned' : isLoadingUsers ? 'Loading agent…' : `Agent #${property.agentId}`)}
                    </div>
                    {assignedAgent?.email && <div className="truncate text-xs text-muted-foreground">{assignedAgent.email}</div>}
                    {assignedAgent && assignedAgent.status !== 'active' && (
                      <div className="mt-1 text-xs text-destructive">Agent profile is {assignedAgent.status}.</div>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-muted-foreground">Listing mandate</span>
                  <Select
                    value={property.mandateType === 'open' ? 'open' : 'sole'}
                    onValueChange={handleMandateTypeChange}
                    disabled={updateProperty.isPending}
                  >
                    <SelectTrigger className="h-8 w-[150px] bg-background" aria-label="Listing mandate">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">Open mandate</SelectItem>
                      <SelectItem value="sole">Sole mandate</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {seller ? (
                  <div className="space-y-3 border-t pt-3">
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Seller</div>
                      <div className="text-sm font-semibold">{seller.name}</div>
                      <div className="text-xs text-muted-foreground">{seller.email || 'No email'}</div>
                      <div className="text-xs text-muted-foreground">{seller.phone || 'No phone'}</div>
                    </div>
                    {property.mandateExpiry && (
                      <div className="pt-3 border-t text-xs flex justify-between items-center">
                        <span className="text-muted-foreground">Mandate Expires:</span>
                        <span className="font-medium text-destructive">{format(new Date(property.mandateExpiry), 'MMM d, yyyy')}</span>
                      </div>
                    )}
                    {property.commissionPercent && (
                      <div className="text-xs flex justify-between items-center">
                        <span className="text-muted-foreground">Commission:</span>
                        <span className="font-medium">{property.commissionPercent}%</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="border-t pt-3 text-sm text-muted-foreground">No seller assigned.</div>
                )}
              </div>
            </CardContent>
          </Card>
          
          <Card>
            <CardHeader className="bg-muted/30 border-b border-border pb-4">
              <CardTitle className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Private Notes</CardTitle>
            </CardHeader>
            <CardContent className="p-4 bg-yellow-50/50 dark:bg-yellow-900/10">
              <p className="text-sm text-foreground/80 whitespace-pre-wrap">
                {property.privateNotes || 'No private notes.'}
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}