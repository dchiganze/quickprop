import React, { createContext, useContext, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';
import { User } from '@/types';
import { clearDataContextMemory } from './dataReset';
import {
  AGENCY_LISTINGS_CACHE_PREFIX,
  enqueueAgencyListingsCacheTask,
} from '@/lib/agency-listings-cache';
import { OFFLINE_LISTINGS_CACHE_PREFIX } from '@/lib/offline-listings-cache';
import { clearCachedOfflineMediaForUser } from '@/utils/offlineMedia';
import {
  startEmailLogin as sendEmailLoginCode,
  ApiError,
  startPhoneLogin as sendPhoneLoginCode,
  verifyEmailLogin as verifyEmailLoginCode,
  verifyPhoneLogin as verifyPhoneLoginCode,
} from '@workspace/api-client-react';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  startPhoneLogin: (phone: string, androidAppHash?: string) => Promise<{ success: boolean; error?: string; retryAfterSeconds?: number }>;
  verifyPhoneLogin: (phone: string, code: string) => Promise<{ success: boolean; error?: string }>;
  startEmailLogin: (email: string) => Promise<{ success: boolean; error?: string; retryAfterSeconds?: number }>;
  verifyEmailLogin: (email: string, code: string) => Promise<{ success: boolean; error?: string }>;
  signInWithPasskey: () => Promise<{ success: boolean; error?: string }>;
  registerPasskey: () => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  deleteAccount: (password: string, confirmation: string) => Promise<void>;
  updateUser: (updates: Partial<User>) => Promise<void>;
  updateMarketplaceAvatar: (avatarUrl: string) => Promise<void>;
  handleProfilePhotoLoadError: (photoUri: string) => Promise<void>;
}

const MOCK_USER: User = {
  id: 'agent-001',
  name: 'John Mitchell',
  email: 'john.mitchell@prime-properties.co.zw',
  phone: '+263 77 123 4567',
  agency: 'Prime Properties',
  branch: 'Borrowdale Branch',
  licenceNumber: 'ZW-RE-2024-0891',
  role: 'agent',
  canShareMarketplaceProfile: true,
};

const DEMO_EMAIL = 'demo@quickprop.co.zw';
const DEMO_PASSWORD = 'demo1234';
const AUTH_KEY = '@quickprop_user';
const PROFILE_PHOTO_KEY_PREFIX = '@qp_profile_photo_';
const AUTH_TOKEN_KEY = 'quickprop_access_token';
const LEGACY_AUTH_TOKEN_KEY = '@quickprop_access_token';
const ACCOUNT_DATA_KEYS = [
  AUTH_TOKEN_KEY,
  LEGACY_AUTH_TOKEN_KEY,
  '@qp_properties',
  '@qp_leads',
  '@qp_matches',
  '@qp_tasks',
  '@qp_viewings',
  '@qp_pending_sync',
  '@qp_alerts',
  '@qp_offline_listing_ids',
  '@qp_biometric',
];

const configuredApiUrl = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '');
const productionApiUrl = 'https://www.quickprop.melios.co.zw/api';
export const apiBaseUrl = configuredApiUrl
  ? (configuredApiUrl.endsWith('/api') ? configuredApiUrl : `${configuredApiUrl}/api`)
  : (process.env.EXPO_PUBLIC_DOMAIN
    ? `https://${process.env.EXPO_PUBLIC_DOMAIN}/api`
    : !__DEV__ ? productionApiUrl : null);
export const apiOrigin = apiBaseUrl?.replace(/\/api$/, '') ?? null;
export const AUTH_TOKEN_STORAGE_KEY = AUTH_TOKEN_KEY;

async function getStoredToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    const token = await AsyncStorage.getItem(AUTH_TOKEN_KEY);
    if (token) return token;
    const legacyToken = await AsyncStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
    if (!legacyToken) return null;
    await AsyncStorage.setItem(AUTH_TOKEN_KEY, legacyToken);
    await AsyncStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    return legacyToken;
  }

  const secureToken = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
  if (secureToken) return secureToken;

  // Older native app versions kept this token in AsyncStorage. Migrate it
  // before treating an otherwise-restored account as signed out.
  const [previousToken, legacyToken] = await Promise.all([
    AsyncStorage.getItem(AUTH_TOKEN_KEY),
    AsyncStorage.getItem(LEGACY_AUTH_TOKEN_KEY),
  ]);
  const token = previousToken ?? legacyToken;
  if (!token) return null;

  await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
  await AsyncStorage.multiRemove([AUTH_TOKEN_KEY, LEGACY_AUTH_TOKEN_KEY]);
  return token;
}

async function storeToken(token: string): Promise<void> {
  if (Platform.OS === 'web') {
    await AsyncStorage.setItem(AUTH_TOKEN_KEY, token);
    return;
  }
  await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
}

async function removeStoredToken(): Promise<void> {
  if (Platform.OS === 'web') {
    await AsyncStorage.removeItem(AUTH_TOKEN_KEY);
    return;
  }
  await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
}

export async function getStoredAccessToken(): Promise<string | null> {
  return getStoredToken();
}

type ApiUser = {
  id: number;
  name: string;
  email: string;
  phone?: string | null;
  role: string;
  branchId?: number | null;
  avatarUrl?: string | null;
};

type LoginResult = ApiUser & { accessToken: string };

type PhoneLoginApiError = { error?: unknown; retryAfterSeconds?: unknown };

function phoneLoginErrorResult(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return { error: 'Unable to reach the QuickProp server.' };
  const body = error.data as PhoneLoginApiError | null;
  const bodyRetry = typeof body?.retryAfterSeconds === 'number' && Number.isFinite(body.retryAfterSeconds)
    ? Math.ceil(body.retryAfterSeconds)
    : undefined;
  const headerRetry = Number(error.headers.get('Retry-After'));
  const retryAfterSeconds = bodyRetry ?? (
    Number.isFinite(headerRetry) && headerRetry > 0 ? Math.ceil(headerRetry) : undefined
  );
  return {
    error: typeof body?.error === 'string' ? body.error : fallback,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  };
}

function apiUrl(path: string): string {
  return `${apiBaseUrl!.replace(/\/$/, '')}${path}`;
}

function toMobileUser(apiUser: ApiUser): User {
  const role: User['role'] = apiUser.role === 'admin' || apiUser.role === 'principal'
    ? 'administrator'
    : 'agent';
  const marketplaceAvatarUrl = apiUser.avatarUrl ?? undefined;
  return {
    id: String(apiUser.id),
    name: apiUser.name,
    email: apiUser.email,
    phone: apiUser.phone ?? '',
    agency: 'QuickProp',
    branch: apiUser.branchId ? `Branch ${apiUser.branchId}` : '',
    licenceNumber: '',
    role,
    photo: marketplaceAvatarUrl,
    marketplaceAvatarUrl,
    canShareMarketplaceProfile: ['agent', 'senior_agent', 'principal'].includes(apiUser.role),
  };
}

function profilePhotoKey(userId: string): string {
  return `${PROFILE_PHOTO_KEY_PREFIX}${userId}`;
}

async function withLocalProfilePhoto(user: User): Promise<User> {
  const key = profilePhotoKey(user.id);
  const savedPhoto = await AsyncStorage.getItem(key);
  const cachedPhoto = savedPhoto ?? (
    user.photo?.startsWith('file://') ? user.photo : null
  );
  const serverPhoto = user.marketplaceAvatarUrl
    ?? (user.photo?.startsWith('https://') ? user.photo : undefined);

  if (!cachedPhoto) {
    return { ...user, photo: serverPhoto };
  }

  let isAvailable = true;
  if (cachedPhoto.startsWith('file://')) {
    const info = await FileSystem.getInfoAsync(cachedPhoto).catch(() => null);
    isAvailable = Boolean(info?.exists && !info.isDirectory);
  } else if (Platform.OS === 'web' && /^(blob|data):/i.test(cachedPhoto)) {
    // Browser picker URLs are temporary and do not survive a reload.
    isAvailable = false;
  }

  if (!isAvailable) {
    await AsyncStorage.removeItem(key).catch(() => {});
    return { ...user, photo: serverPhoto };
  }

  return { ...user, photo: cachedPhoto, marketplaceAvatarUrl: serverPhoto };
}

async function clearLocalAccountData(userIdHint?: string): Promise<void> {
  clearDataContextMemory();
  const storedUserId = userIdHint ?? await AsyncStorage.getItem(AUTH_KEY)
    .then((serialized) => {
      if (!serialized) return null;
      const stored = JSON.parse(serialized) as Partial<User>;
      return typeof stored.id === 'string' ? stored.id : null;
    })
    .catch(() => null);
  await Promise.all([
    // AUTH_TOKEN_KEY was formerly kept in AsyncStorage. Remove this legacy
    // value as well so a token is never left behind during the migration.
    enqueueAgencyListingsCacheTask(async () => {
      const agencyListingCacheKeys = (await AsyncStorage.getAllKeys().catch(() => []))
        .filter((key) => key.startsWith(AGENCY_LISTINGS_CACHE_PREFIX)
          || key.startsWith(OFFLINE_LISTINGS_CACHE_PREFIX));
      await AsyncStorage.multiRemove([...ACCOUNT_DATA_KEYS, ...agencyListingCacheKeys]);
    }),
    clearCachedOfflineMediaForUser(storedUserId),
    removeStoredToken(),
  ]);
}

async function clearAccountSession(userIdHint?: string): Promise<void> {
  // Remove the cached identity first so a cleanup failure cannot reopen the
  // dashboard as a signed-in user on the next launch.
  await AsyncStorage.removeItem(AUTH_KEY);
  try {
    await clearLocalAccountData(userIdHint);
  } finally {
    await AsyncStorage.removeItem(AUTH_KEY);
  }
}

function storedUserIdentity(serializedUser: string | null): string | null {
  if (!serializedUser) return null;
  try {
    const stored = JSON.parse(serializedUser) as Partial<User>;
    if (typeof stored.id !== 'string' || typeof stored.email !== 'string') return null;
    return `${stored.id}:${stored.email.toLowerCase()}`;
  } catch {
    return null;
  }
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  login: async () => ({ success: false }),
  startPhoneLogin: async () => ({ success: false }),
  verifyPhoneLogin: async () => ({ success: false }),
  startEmailLogin: async () => ({ success: false }),
  verifyEmailLogin: async () => ({ success: false }),
  signInWithPasskey: async () => ({ success: false }),
  registerPasskey: async () => ({ success: false }),
  logout: async () => {},
  deleteAccount: async () => {},
  updateUser: async () => {},
  updateMarketplaceAvatar: async () => {},
  handleProfilePhotoLoadError: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const restoreSession = async () => {
      const [storedUser, storedToken] = await Promise.all([
        AsyncStorage.getItem(AUTH_KEY),
        getStoredToken(),
      ]);
      const serializedUser = storedUser;
      const token = storedToken;
      if (!serializedUser) return;
      const cachedUser = JSON.parse(serializedUser) as User;
      const restoredCachedUser = await withLocalProfilePhoto(cachedUser);
      setUser(restoredCachedUser);

      if (!apiBaseUrl) {
        // Local-demo fallback: no remote identity exists to validate.
        return;
      }

      if (!token) {
        await clearAccountSession();
        setUser(null);
        return;
      }

      const network = await NetInfo.fetch().catch(() => null);
      if (network?.isConnected === false || network?.isInternetReachable === false) {
        // Keep the stored identity so previously synced data remains usable offline.
        return;
      }

      const authCheckController = new AbortController();
      const authCheckTimer = setTimeout(() => authCheckController.abort(), 5000);
      try {
        const response = await fetch(apiUrl('/auth/me'), {
          headers: { Authorization: `Bearer ${token}` },
          signal: authCheckController.signal,
        });
        if (response.status === 401 || response.status === 403) {
          await clearAccountSession();
          setUser(null);
          return;
        }
        if (!response.ok) return;
        const remoteUser = await response.json() as ApiUser;
        const restoredUser = await withLocalProfilePhoto(toMobileUser(remoteUser));
        await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(restoredUser));
        setUser(restoredUser);
      } catch (error) {
        const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
        const networkFailure = error instanceof TypeError
          || /network request failed|network error|failed to fetch|timed out|timeout|connection reset|abort/.test(message);
        if (networkFailure) return;
        await clearAccountSession();
        setUser(null);
      } finally {
        clearTimeout(authCheckTimer);
      }
    };

    restoreSession()
      .catch(() => clearAccountSession())
      .finally(() => setLoading(false));
  }, []);

  const login = async (email: string, password: string) => {
    if (apiBaseUrl) {
      try {
        const response = await fetch(apiUrl('/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const result = await response.json().catch(() => null) as (LoginResult & { error?: string }) | null;
        if (!response.ok || !result?.accessToken) {
          return { success: false, error: result?.error ?? 'Invalid credentials.' };
        }
        const loggedInUser = await withLocalProfilePhoto(toMobileUser(result));
        const currentStoredIdentity = storedUserIdentity(await AsyncStorage.getItem(AUTH_KEY));
        const nextIdentity = `${loggedInUser.id}:${loggedInUser.email.toLowerCase()}`;
        if (currentStoredIdentity && currentStoredIdentity !== nextIdentity) {
          // Never let a newly authenticated account inherit the previous
          // account's hydrated DataContext state or persisted records.
          await clearLocalAccountData();
        }
        await Promise.all([
          AsyncStorage.setItem(AUTH_KEY, JSON.stringify(loggedInUser)),
          storeToken(result.accessToken),
        ]);
        setUser(loggedInUser);
        return { success: true };
      } catch {
        return { success: false, error: 'Unable to reach the QuickProp server.' };
      }
    }

    // LOCAL-DEMO ONLY: this fallback is used exclusively when no API endpoint
    // is configured and does not represent a QuickProp server account.
    const isValid =
      email.includes('@') ||
      (email === DEMO_EMAIL && password === DEMO_PASSWORD);

    if (!isValid) {
      return { success: false, error: 'Invalid credentials. Use demo@quickprop.co.zw / demo1234' };
    }

    const loggedInUser: User = { ...MOCK_USER, email };
    const currentStoredIdentity = storedUserIdentity(await AsyncStorage.getItem(AUTH_KEY));
    const nextIdentity = `${loggedInUser.id}:${loggedInUser.email.toLowerCase()}`;
    if (currentStoredIdentity && currentStoredIdentity !== nextIdentity) {
      await clearLocalAccountData();
    }
    await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(loggedInUser));
    setUser(loggedInUser);
    return { success: true };
  };

  const startPhoneLogin = async (phone: string, androidAppHash?: string) => {
    if (!apiBaseUrl) return { success: false, error: 'Phone sign-in needs a server connection.' };
    try {
      const result = await sendPhoneLoginCode({
        phone,
        smsConsent: true,
        ...(androidAppHash ? { androidAppHash } : {}),
      });
      return { success: true, retryAfterSeconds: result.retryAfterSeconds };
    } catch (error) {
      return { success: false, ...phoneLoginErrorResult(error, 'Could not send a verification code.') };
    }
  };

  const verifyPhoneLogin = async (phone: string, code: string) => {
    if (!apiBaseUrl) return { success: false, error: 'Phone sign-in needs a server connection.' };
    try {
      const result = await verifyPhoneLoginCode({ phone, code });
      if (!result?.accessToken) {
        return { success: false, error: 'That code could not be verified.' };
      }
      const loggedInUser = await withLocalProfilePhoto(toMobileUser(result));
      const currentStoredIdentity = storedUserIdentity(await AsyncStorage.getItem(AUTH_KEY));
      const nextIdentity = `${loggedInUser.id}:${loggedInUser.email.toLowerCase()}`;
      if (currentStoredIdentity && currentStoredIdentity !== nextIdentity) await clearLocalAccountData();
      await Promise.all([
        AsyncStorage.setItem(AUTH_KEY, JSON.stringify(loggedInUser)),
        storeToken(result.accessToken),
      ]);
      setUser(loggedInUser);
      return { success: true };
    } catch (error) {
      return { success: false, ...phoneLoginErrorResult(error, 'That code could not be verified.') };
    }
  };

  const startEmailLogin = async (email: string) => {
    if (!apiBaseUrl) return { success: false, error: 'Email sign-in needs a server connection.' };
    try {
      const result = await sendEmailLoginCode({ email });
      return { success: true, retryAfterSeconds: result.retryAfterSeconds };
    } catch (error) {
      return { success: false, ...phoneLoginErrorResult(error, 'Could not send a verification code.') };
    }
  };

  const verifyEmailLogin = async (email: string, code: string) => {
    if (!apiBaseUrl) return { success: false, error: 'Email sign-in needs a server connection.' };
    try {
      const result = await verifyEmailLoginCode({ email, code });
      if (!result?.accessToken) {
        return { success: false, error: 'That code could not be verified.' };
      }
      const loggedInUser = await withLocalProfilePhoto(toMobileUser(result));
      const currentStoredIdentity = storedUserIdentity(await AsyncStorage.getItem(AUTH_KEY));
      const nextIdentity = `${loggedInUser.id}:${loggedInUser.email.toLowerCase()}`;
      if (currentStoredIdentity && currentStoredIdentity !== nextIdentity) await clearLocalAccountData();
      await Promise.all([
        AsyncStorage.setItem(AUTH_KEY, JSON.stringify(loggedInUser)),
        storeToken(result.accessToken),
      ]);
      setUser(loggedInUser);
      return { success: true };
    } catch (error) {
      return { success: false, ...phoneLoginErrorResult(error, 'That code could not be verified.') };
    }
  };

  const signInWithPasskey = async () => {
    if (!apiBaseUrl || Platform.OS === 'web') return { success: false, error: 'Passkeys are available in the iPhone and Android apps.' };
    try {
      const Passkeys = await import('react-native-passkeys');
      const optionsResponse = await fetch(apiUrl('/auth/passkeys/authentication/options'), { method: 'POST' });
      const challenge = await optionsResponse.json() as { challengeId?: string; options?: Parameters<typeof Passkeys.get>[0]; error?: string };
      if (!optionsResponse.ok || !challenge.challengeId || !challenge.options) return { success: false, error: challenge.error ?? 'Passkey sign-in is unavailable.' };
      const credential = await Passkeys.get(challenge.options);
      if (!credential) return { success: false, error: 'Passkey sign-in was cancelled.' };
      const response = await fetch(apiUrl('/auth/passkeys/authentication/verify'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: challenge.challengeId, credential }),
      });
      const result = await response.json().catch(() => null) as (LoginResult & { error?: string }) | null;
      if (!response.ok || !result?.accessToken) return { success: false, error: result?.error ?? 'Passkey sign-in failed.' };
      const loggedInUser = await withLocalProfilePhoto(toMobileUser(result));
      const currentStoredIdentity = storedUserIdentity(await AsyncStorage.getItem(AUTH_KEY));
      if (currentStoredIdentity && currentStoredIdentity !== `${loggedInUser.id}:${loggedInUser.email.toLowerCase()}`) await clearLocalAccountData();
      await Promise.all([AsyncStorage.setItem(AUTH_KEY, JSON.stringify(loggedInUser)), storeToken(result.accessToken)]);
      setUser(loggedInUser);
      return { success: true };
    } catch {
      return { success: false, error: 'Passkeys need the updated QuickProp app. Update the installed app first; Expo Go does not include passkey support.' };
    }
  };

  const registerPasskey = async () => {
    if (!apiBaseUrl || Platform.OS === 'web') return { success: false, error: 'Passkeys are available in the iPhone and Android apps.' };
    try {
      const Passkeys = await import('react-native-passkeys');
      const token = await getStoredToken();
      if (!token) return { success: false, error: 'Sign in with a verification code first to add a passkey.' };
      const optionsResponse = await fetch(apiUrl('/auth/passkeys/registration/options'), {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      const setup = await optionsResponse.json() as { challengeId?: string; options?: Parameters<typeof Passkeys.create>[0]; error?: string };
      if (!optionsResponse.ok || !setup.challengeId || !setup.options) return { success: false, error: setup.error ?? 'Could not start passkey setup.' };
      const credential = await Passkeys.create(setup.options);
      if (!credential) return { success: false, error: 'Passkey setup was cancelled.' };
      const response = await fetch(apiUrl('/auth/passkeys/registration/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ challengeId: setup.challengeId, credential }),
      });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      return response.ok ? { success: true } : { success: false, error: result?.error ?? 'Could not save the passkey.' };
    } catch {
      return { success: false, error: 'Passkeys need the updated QuickProp app. Update the installed app first; Expo Go does not include passkey support.' };
    }
  };

  const logout = async () => {
    setUser(null);
    await clearAccountSession(user?.id);
  };

  const deleteAccount = async (password: string, confirmation: string) => {
    if (!user) throw new Error('You must be signed in to delete your account.');
    if (confirmation !== 'DELETE') throw new Error('Type DELETE to confirm account deletion.');

    if (!apiBaseUrl) {
      // LOCAL-DEMO ONLY: permanently remove every local user-scoped record.
      // There is intentionally no server deletion request in this mode.
      await clearAccountSession(user.id);
      setUser(null);
      return;
    }

    const token = await getStoredToken();
    if (!token) throw new Error('Your session has expired. Please sign in again before deleting your account.');

    let response: Response;
    try {
      response = await fetch(apiUrl('/auth/account'), {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ password, confirmation }),
      });
    } catch {
      throw new Error('Unable to reach the QuickProp server. Your account was not deleted.');
    }

    const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!response.ok || result?.ok !== true) {
      throw new Error(result?.error ?? 'Account deletion failed. Your account was not deleted.');
    }

    // Remove all user-scoped local data only after the server confirms the
    // irreversible deletion. DataContext restores from these storage keys.
    // Reset synchronously first, invalidating any in-flight DataContext
    // hydration before its persisted keys are removed.
    await clearAccountSession(user.id);
    setUser(null);
  };

  const updateUser = async (updates: Partial<User>) => {
    if (!user) return;
    if (updates.photo !== undefined) {
      await AsyncStorage.setItem(profilePhotoKey(user.id), updates.photo);
    }
    const updated = { ...user, ...updates };
    await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(updated));
    setUser(updated);
  };

  const updateMarketplaceAvatar = async (avatarUrl: string): Promise<void> => {
    if (!user) throw new Error('Sign in before sharing a marketplace photo.');
    if (!user.canShareMarketplaceProfile) throw new Error('Only marketplace agents can share a photo.');
    if (!apiBaseUrl) throw new Error('Marketplace photo sharing is unavailable right now.');

    const token = await getStoredToken();
    if (!token) throw new Error('Your session has expired. Please sign in again.');

    let response: Response;
    try {
      response = await fetch(apiUrl('/auth/profile/avatar'), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ avatarUrl }),
      });
    } catch {
      throw new Error('Unable to reach QuickProp. Your photo was not published.');
    }

    const result = await response.json().catch(() => null) as { avatarUrl?: string | null; error?: string } | null;
    if (!response.ok) {
      throw new Error(result?.error ?? 'Unable to publish your photo to the marketplace.');
    }
    if (result?.avatarUrl !== avatarUrl) {
      throw new Error('QuickProp could not confirm the marketplace photo update.');
    }

    const updatedUser = { ...user, marketplaceAvatarUrl: avatarUrl };
    await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(updatedUser));
    setUser(updatedUser);
  };

  const handleProfilePhotoLoadError = async (photoUri: string): Promise<void> => {
    if (!user || /^https?:\/\//i.test(photoUri)) return;

    const key = profilePhotoKey(user.id);
    const savedPhoto = await AsyncStorage.getItem(key);
    if (savedPhoto === photoUri || user.photo === photoUri) {
      if (savedPhoto === photoUri) {
        await AsyncStorage.removeItem(key).catch(() => {});
      }
      const updatedUser = {
        ...user,
        photo: user.marketplaceAvatarUrl,
      };
      await AsyncStorage.setItem(AUTH_KEY, JSON.stringify(updatedUser));
      setUser(updatedUser);
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, startPhoneLogin, verifyPhoneLogin, startEmailLogin, verifyEmailLogin, signInWithPasskey, registerPasskey, logout, deleteAccount, updateUser, updateMarketplaceAvatar, handleProfilePhotoLoadError }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
