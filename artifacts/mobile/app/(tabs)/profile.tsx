import React, { useState, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, Platform, Alert, Image,
  Modal, TextInput, Switch, Linking, Pressable, Appearance, ActivityIndicator, KeyboardAvoidingView,
} from 'react-native';
import { ShareHubSheet } from '@/components/ShareHubSheet';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/contexts/AuthContext';
import { uploadOneMedia, useData } from '@/contexts/DataContext';
import {
  getGetCurrentUserFlyerTemplateQueryKey,
  useGetCurrentUserFlyerTemplate,
  useGetStoredMediaUrl,
  useUpdateCurrentUserFlyerTemplate,
} from '@workspace/api-client-react';
import { getStoredMediaObjectPath } from '@/utils/listingPhoto';

const BIOMETRIC_KEY = '@qp_biometric';
const DARK_MODE_KEY = '@qp_dark_mode';
const SUPPORT_EMAIL = 'info@melios.co.zw';
const SUPPORT_PHONE = '+2637881999908';

/* ─── Row components ─── */

interface RowProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value?: string;
  onPress?: () => void;
  destructive?: boolean;
  chevron?: boolean;
  rightElement?: React.ReactNode;
}

function Row({ icon, label, value, onPress, destructive, chevron = true, rightElement }: RowProps) {
  const colors = useColors();
  return (
    <TouchableOpacity
      style={[styles.row, { borderBottomColor: colors.border }]}
      onPress={onPress}
      activeOpacity={onPress ? 0.7 : 1}
    >
      <View style={[styles.rowIcon, { backgroundColor: destructive ? colors.destructive + '15' : colors.secondary }]}>
        <Ionicons name={icon} size={18} color={destructive ? colors.destructive : colors.primary} />
      </View>
      <Text style={[styles.rowLabel, { color: destructive ? colors.destructive : colors.foreground }]}>{label}</Text>
      <View style={styles.rowRight}>
        {rightElement ?? (
          <>
            {value && <Text style={[styles.rowValue, { color: colors.mutedForeground }]} numberOfLines={1}>{value}</Text>}
            {chevron && onPress && <Ionicons name="chevron-forward" size={16} color={colors.mutedForeground} />}
          </>
        )}
      </View>
    </TouchableOpacity>
  );
}

/* ─── Edit Modal ─── */
interface EditModalProps {
  visible: boolean;
  title: string;
  fields: { label: string; value: string; onChange: (v: string) => void; keyboardType?: 'default' | 'email-address' | 'phone-pad' }[];
  onCancel: () => void;
  onSave: () => void;
  saving?: boolean;
}

function EditModal({ visible, title, fields, onCancel, onSave, saving }: EditModalProps) {
  const colors = useColors();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onCancel} statusBarTranslucent>
      <Pressable style={em.backdrop} onPress={onCancel}>
        <Pressable style={[em.sheet, { backgroundColor: colors.card }]} onPress={() => {}}>
          <View style={[em.handle, { backgroundColor: colors.border }]} />
          <View style={em.headerRow}>
            <Text style={[em.title, { color: colors.foreground }]}>{title}</Text>
            <TouchableOpacity onPress={onCancel} style={[em.closeBtn, { backgroundColor: colors.muted }]}>
              <Ionicons name="close" size={18} color={colors.mutedForeground} />
            </TouchableOpacity>
          </View>
          {fields.map(f => (
            <View key={f.label} style={{ marginBottom: 16 }}>
              <Text style={[em.fieldLabel, { color: colors.mutedForeground }]}>{f.label.toUpperCase()}</Text>
              <TextInput
                style={[em.input, { color: colors.foreground, backgroundColor: colors.muted, borderColor: colors.border }]}
                value={f.value}
                onChangeText={f.onChange}
                keyboardType={f.keyboardType ?? 'default'}
                autoCapitalize={f.keyboardType === 'email-address' ? 'none' : 'words'}
                placeholderTextColor={colors.mutedForeground}
              />
            </View>
          ))}
          <TouchableOpacity
            style={[em.saveBtn, { backgroundColor: saving ? colors.muted : colors.primary }]}
            onPress={onSave}
            disabled={saving}
            activeOpacity={0.85}
          >
            {saving
              ? <ActivityIndicator color="#FFF" />
              : <><Ionicons name="checkmark" size={18} color="#FFF" /><Text style={em.saveBtnText}>Save</Text></>
            }
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const em = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 26, borderTopRightRadius: 26,
    paddingHorizontal: 20, paddingBottom: Platform.OS === 'ios' ? 44 : 28, paddingTop: 12,
  },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 18 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 },
  title: { fontSize: 20, fontWeight: '800', letterSpacing: -0.3 },
  closeBtn: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  fieldLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.7, marginBottom: 8 },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
  saveBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 14, paddingVertical: 15, marginTop: 4 },
  saveBtnText: { color: '#FFF', fontSize: 16, fontWeight: '800' },
});

/* ─── About Modal ─── */
function AboutModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={em.backdrop} onPress={onClose}>
        <Pressable style={[em.sheet, { backgroundColor: colors.card }]} onPress={() => {}}>
          <View style={[em.handle, { backgroundColor: colors.border }]} />
          <View style={{ alignItems: 'center', paddingVertical: 16, gap: 8 }}>
            <View style={[ab.iconWrap, { backgroundColor: colors.primary }]}>
              <Ionicons name="home" size={32} color="#FFF" />
            </View>
            <Text style={[ab.appName, { color: colors.foreground }]}>QuickProp Agent</Text>
            <Text style={[ab.version, { color: colors.mutedForeground }]}>Version 1.0.0 · Build 77</Text>
            <Text style={[ab.tagline, { color: colors.mutedForeground }]}>
              Zimbabwe's premier property management platform for estate agents.
            </Text>
            <View style={[ab.divider, { backgroundColor: colors.border }]} />
            <TouchableOpacity onPress={() => Linking.openURL('https://quickprop.melios.co.zw')}>
              <Text style={[ab.link, { color: colors.primary }]}>quickprop.melios.co.zw</Text>
            </TouchableOpacity>
            <Text style={[ab.copy, { color: colors.mutedForeground }]}>© 2026 QuickProp (Pvt) Ltd</Text>
          </View>
          <TouchableOpacity
            style={[em.saveBtn, { backgroundColor: colors.muted, marginTop: 8 }]}
            onPress={onClose}
          >
            <Text style={[em.saveBtnText, { color: colors.foreground }]}>Close</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const ab = StyleSheet.create({
  iconWrap: { width: 72, height: 72, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  appName: { fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  version: { fontSize: 13 },
  tagline: { fontSize: 14, textAlign: 'center', lineHeight: 20, paddingHorizontal: 16 },
  divider: { width: '100%', height: 1, marginVertical: 8 },
  link: { fontSize: 15, fontWeight: '600' },
  copy: { fontSize: 12 },
});

/* ─── Main Screen ─── */
export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const {
    user,
    logout,
    deleteAccount,
    updateUser,
    updateMarketplaceAvatar,
    handleProfilePhotoLoadError,
  } = useAuth();
  const [failedAvatarUris, setFailedAvatarUris] = useState<string[]>([]);
  const avatarUris = [user?.photo, user?.marketplaceAvatarUrl]
    .filter((uri): uri is string => Boolean(uri));
  const displayedAvatar = avatarUris.find(uri => !failedAvatarUris.includes(uri));
  const { properties, leads } = useData();
  const canManageFlyerTemplate = !!user && ['agent', 'senior_agent', 'principal'].includes(user.role);
  const flyerTemplateQuery = useGetCurrentUserFlyerTemplate({
    query: {
      queryKey: [...getGetCurrentUserFlyerTemplateQueryKey(), user?.id],
      enabled: canManageFlyerTemplate,
      staleTime: 5 * 60 * 1000,
    },
  });
  const flyerTemplatePath = flyerTemplateQuery.data?.templatePath ?? null;
  const flyerTemplateObjectPath = flyerTemplatePath ? getStoredMediaObjectPath(flyerTemplatePath) : undefined;
  const flyerTemplateMedia = useGetStoredMediaUrl(
    { objectPath: flyerTemplateObjectPath ?? '' },
    {
      query: {
        queryKey: ['agent-flyer-template-media', user?.id, flyerTemplateObjectPath],
        enabled: Boolean(flyerTemplateObjectPath && user?.id),
        staleTime: 10 * 60 * 1000,
        retry: 1,
      },
    },
  );
  const updateFlyerTemplate = useUpdateCurrentUserFlyerTemplate();

  // Sheet visibility
  const [shareOpen, setShareOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  // Edit personal info
  const [editPersonalOpen, setEditPersonalOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [savingPersonal, setSavingPersonal] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [savingFlyerTemplate, setSavingFlyerTemplate] = useState(false);

  // Edit phone
  const [editPhoneOpen, setEditPhoneOpen] = useState(false);
  const [editPhone, setEditPhone] = useState('');
  const [savingPhone, setSavingPhone] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Toggles
  const [biometric, setBiometric] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  const publishProfilePhoto = async (photoUri: string) => {
    setSavingPhoto(true);
    try {
      const avatarUrl = await uploadOneMedia(photoUri, 'image');
      if (avatarUrl === photoUri) {
        throw new Error('The photo could not be uploaded to your QuickProp account.');
      }
      await updateMarketplaceAvatar(avatarUrl);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Alert.alert('Photo shared', 'Your photo now appears on your QuickProp.co.zw marketplace profile.');
    } catch (error) {
      Alert.alert(
        'Photo not shared',
        `Your photo is saved in the app, but it was not published. ${error instanceof Error ? error.message : 'Please try again.'}`,
      );
    } finally {
      setSavingPhoto(false);
    }
  };

  const askToShareProfilePhoto = (photoUri: string) => {
    if (!user?.canShareMarketplaceProfile) return;
    Alert.alert(
      'Show this photo on QuickProp.co.zw?',
      'It will be visible on your public marketplace agent profile.',
      [
        { text: 'Keep app only', style: 'cancel' },
        { text: 'Yes, show it', onPress: () => { void publishProfilePhoto(photoUri); } },
      ],
      { cancelable: true },
    );
  };

  const handleFlyerTemplateUpload = async () => {
    if (savingFlyerTemplate) return;
    setSavingFlyerTemplate(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Photo access required', 'Allow QuickProp to access your photo library to choose a flyer template.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 0.95,
      });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const localInfo = Platform.OS !== 'web'
        ? await FileSystem.getInfoAsync(asset.uri).catch(() => null)
        : null;
      const browserBlob = Platform.OS === 'web'
        ? await fetch(asset.uri).then(response => response.blob())
        : null;
      const localFileSize = localInfo && 'size' in localInfo ? localInfo.size : undefined;
      const fileSize = asset.fileSize ?? localFileSize ?? browserBlob?.size;
      if (fileSize && fileSize > 10 * 1024 * 1024) {
        throw new Error('Choose an image smaller than 10 MB.');
      }
      const uploadedUrl = await uploadOneMedia(asset.uri, 'image');
      const templatePath = getStoredMediaObjectPath(uploadedUrl);
      if (!templatePath) throw new Error('QuickProp could not save that template image.');
      const saved = await updateFlyerTemplate.mutateAsync({ data: { templatePath } });
      queryClient.setQueryData([...getGetCurrentUserFlyerTemplateQueryKey(), user?.id], saved);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Alert.alert('Flyer template saved', 'The new template is now available in Office and the app.');
    } catch (error) {
      Alert.alert('Template not saved', error instanceof Error ? error.message : 'Please try again with a PNG or JPG image.');
    } finally {
      setSavingFlyerTemplate(false);
    }
  };

  const handleFlyerTemplateRemove = () => {
    Alert.alert('Remove flyer template?', 'The standard and AI flyers will remain available.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setSavingFlyerTemplate(true);
          updateFlyerTemplate.mutateAsync({ data: { templatePath: null } })
            .then(saved => {
              queryClient.setQueryData([...getGetCurrentUserFlyerTemplateQueryKey(), user?.id], saved);
              Alert.alert('Template removed', 'Your standard and AI flyers are unchanged.');
            })
            .catch(error => Alert.alert(
              'Template not removed',
              error instanceof Error ? error.message : 'Please try again.',
            ))
            .finally(() => setSavingFlyerTemplate(false));
        },
      },
    ]);
  };

  const handleProfilePhoto = async () => {
    if (savingPhoto) return;
    setSavingPhoto(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        if (Platform.OS !== 'web' && !permission.canAskAgain) {
          Alert.alert('Photo access is off', 'Enable photo library access in Settings to choose a profile photo.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open Settings', onPress: () => { void Linking.openSettings().catch(() => {}); } },
          ]);
        } else {
          Alert.alert('Photo access required', 'Allow QuickProp to access your photo library to choose a profile photo.');
        }
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      let photoUri = asset.uri;
      if (Platform.OS !== 'web' && FileSystem.documentDirectory) {
        const extension = asset.fileName?.split('.').pop()?.replace(/[^a-z0-9]/gi, '') || 'jpg';
        const destination = `${FileSystem.documentDirectory}profile-photo-${user?.id ?? 'agent'}-${Date.now()}.${extension}`;
        await FileSystem.copyAsync({ from: asset.uri, to: destination });
        photoUri = destination;
      }

      await updateUser({ photo: photoUri });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      askToShareProfilePhoto(photoUri);
    } catch (error) {
      Alert.alert(
        'Photo not updated',
        error instanceof Error ? error.message : 'Could not save the selected photo. Please try again.',
      );
    } finally {
      setSavingPhoto(false);
    }
  };

  useEffect(() => {
    AsyncStorage.multiGet([BIOMETRIC_KEY, DARK_MODE_KEY]).then(pairs => {
      const bio = pairs.find(p => p[0] === BIOMETRIC_KEY)?.[1];
      const dark = pairs.find(p => p[0] === DARK_MODE_KEY)?.[1];
      if (bio !== null && bio !== undefined) setBiometric(bio === 'true');
      if (dark !== null && dark !== undefined) setDarkMode(dark === 'true');
    });
  }, []);

  const activeListings = properties.filter(p => p.status === 'published' && p.agentId === user?.id).length;
  const soldListings = properties.filter(p => p.status === 'sold' && p.agentId === user?.id).length;
  const myLeads = leads.filter(l => !['completed', 'lost'].includes(l.stage)).length;

  const openEditPersonal = () => {
    setEditName(user?.name ?? '');
    setEditEmail(user?.email ?? '');
    setEditPersonalOpen(true);
  };

  const handleSavePersonal = async () => {
    if (!editName.trim()) { Alert.alert('Name required'); return; }
    setSavingPersonal(true);
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await updateUser({ name: editName.trim(), email: editEmail.trim() });
    setSavingPersonal(false);
    setEditPersonalOpen(false);
  };

  const openEditPhone = () => {
    setEditPhone(user?.phone ?? '');
    setEditPhoneOpen(true);
  };

  const handleSavePhone = async () => {
    if (!editPhone.trim()) { Alert.alert('Phone required'); return; }
    setSavingPhone(true);
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await updateUser({ phone: editPhone.trim() });
    setSavingPhone(false);
    setEditPhoneOpen(false);
  };

  const handleBiometric = async (val: boolean) => {
    await Haptics.selectionAsync();
    setBiometric(val);
    await AsyncStorage.setItem(BIOMETRIC_KEY, String(val));
  };

  const handleDarkMode = async (val: boolean) => {
    await Haptics.selectionAsync();
    setDarkMode(val);
    await AsyncStorage.setItem(DARK_MODE_KEY, String(val));
    Appearance.setColorScheme(val ? 'dark' : 'light');
  };

  const handleSupport = () => {
    Alert.alert('Help & Support', 'How would you like to reach us?', [
      {
        text: 'Email Us',
        onPress: () => Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=QuickProp Agent Support`),
      },
      {
        text: 'Call Us',
        onPress: () => Linking.openURL(`tel:${SUPPORT_PHONE}`),
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const handleLogout = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out', style: 'destructive',
        onPress: async () => {
          await logout();
          router.replace('/login');
        },
      },
    ]);
  };

  const openDeleteAccount = () => {
    setDeleteConfirmation('');
    setDeletePassword('');
    setDeleteOpen(true);
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmation !== 'DELETE') {
      Alert.alert('Confirmation required', 'Type DELETE exactly to continue.');
      return;
    }
    if (!deletePassword) {
      Alert.alert('Password required', 'Enter your current password to permanently delete your account.');
      return;
    }

    setDeletingAccount(true);
    try {
      await deleteAccount(deletePassword, deleteConfirmation);
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDeleteOpen(false);
      Alert.alert('Account deleted', 'Your account and associated data have been permanently deleted.');
      router.replace('/login');
    } catch (error) {
      Alert.alert(
        'Account not deleted',
        error instanceof Error ? error.message : 'Account deletion failed. Your account was not deleted.',
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <ScrollView
      style={[styles.flex, { backgroundColor: colors.background }]}
      contentContainerStyle={{
        paddingTop: insets.top + (Platform.OS === 'web' ? 67 : 20),
        paddingBottom: insets.bottom + 120,
      }}
      showsVerticalScrollIndicator={false}
    >
      {/* Agent Card */}
      <View style={styles.headerPad}>
        <View style={[styles.agentCard, { backgroundColor: colors.primary }]}>
          <View style={styles.avatarWrap}>
            <TouchableOpacity
              style={[styles.avatar, { backgroundColor: 'rgba(255,255,255,0.2)' }]}
              onPress={handleProfilePhoto}
              disabled={savingPhoto}
              accessibilityRole="button"
              accessibilityLabel={displayedAvatar ? 'Change profile photo' : 'Add profile photo'}
              testID="profile-photo-picker"
            >
              {displayedAvatar
                ? (
                  <Image
                    source={{ uri: displayedAvatar }}
                    style={styles.avatarImage}
                    resizeMode="cover"
                    onError={() => {
                      setFailedAvatarUris(current => (
                        current.includes(displayedAvatar) ? current : [...current, displayedAvatar]
                      ));
                      void handleProfilePhotoLoadError(displayedAvatar).catch(() => {});
                    }}
                  />
                )
                : <Ionicons name="person" size={40} color="#FFF" />}
            </TouchableOpacity>
            <View style={[styles.verifiedBadge, { backgroundColor: colors.accent }]}>
              <Ionicons name="checkmark" size={12} color="#FFF" />
            </View>
            <TouchableOpacity
              style={[styles.photoEditBadge, { backgroundColor: colors.card, borderColor: colors.primary }]}
              onPress={handleProfilePhoto}
              disabled={savingPhoto}
              accessibilityRole="button"
              accessibilityLabel="Upload profile photo"
            >
              {savingPhoto
                ? <ActivityIndicator size="small" color={colors.primary} />
                : <Ionicons name="camera-outline" size={13} color={colors.primary} />}
            </TouchableOpacity>
          </View>
          <Text style={styles.agentName}>{user?.name}</Text>
          <Text style={styles.agentAgency}>{user?.agency}</Text>
          <Text style={styles.agentBranch}>{user?.branch}</Text>
          <View style={styles.licRow}>
            <Ionicons name="id-card-outline" size={14} color="rgba(255,255,255,0.7)" />
            <Text style={styles.licText}>{user?.licenceNumber}</Text>
          </View>
        </View>
      </View>

      {/* Stats */}
      <View style={[styles.statsCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.stat}>
          <Text style={[styles.statValue, { color: colors.primary }]}>{activeListings}</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>Active</Text>
        </View>
        <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
        <View style={styles.stat}>
          <Text style={[styles.statValue, { color: colors.accent }]}>{myLeads}</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>Leads</Text>
        </View>
        <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
        <View style={styles.stat}>
          <Text style={[styles.statValue, { color: '#8B5CF6' }]}>{soldListings}</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>Closed</Text>
        </View>
      </View>

      {/* Account */}
      <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>ACCOUNT</Text>
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Row icon="person-outline" label="Personal Info" value={user?.email} onPress={openEditPersonal} />
        <Row icon="call-outline" label="Phone Number" value={user?.phone} onPress={openEditPhone} />
        <Row icon="business-outline" label="Agency" value={user?.agency} onPress={() => {}} />
      </View>

      {/* Settings */}
      <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>SETTINGS</Text>
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Row icon="settings-outline" label="App Settings" onPress={() => router.push('/settings')} />
        <Row icon="notifications-outline" label="Notifications" onPress={() => router.push('/settings')} />
        <Row
          icon="finger-print-outline"
          label="Biometric Login"
          chevron={false}
          rightElement={
            <Switch
              value={biometric}
              onValueChange={handleBiometric}
              trackColor={{ false: '#CBD5E0', true: colors.primary }}
              thumbColor="#FFF"
            />
          }
        />
        <Row
          icon="moon-outline"
          label="Dark Mode"
          chevron={false}
          rightElement={
            <Switch
              value={darkMode}
              onValueChange={handleDarkMode}
              trackColor={{ false: '#CBD5E0', true: colors.primary }}
              thumbColor="#FFF"
            />
          }
        />
      </View>

      {/* Brochure */}
      <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>BROCHURE</Text>
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Row
          icon="share-outline"
          label="Share My Brochure"
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); setShareOpen(true); }}
        />
        <Row
          icon="document-text-outline"
          label="Generate PDF Brochure"
          onPress={() => router.push('/brochure')}
        />
      </View>

      {canManageFlyerTemplate && (
        <>
          <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>FLYER TEMPLATE</Text>
          <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border, padding: 12 }]}>
            <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 17, marginBottom: 10 }}>
              Upload one image to use as your template flyer background in the app and Office.
            </Text>
            {flyerTemplateMedia.data?.url ? (
              <Image
                source={{ uri: flyerTemplateMedia.data.url }}
                resizeMode="cover"
                style={{ width: '100%', height: 150, borderRadius: 10, marginBottom: 8 }}
                accessibilityLabel="Saved flyer template preview"
              />
            ) : null}
            <Row
              icon="image-outline"
              label={flyerTemplatePath ? 'Replace flyer template' : 'Upload flyer template'}
              value={savingFlyerTemplate ? 'Saving…' : undefined}
              onPress={() => { void handleFlyerTemplateUpload(); }}
              chevron={!savingFlyerTemplate}
              rightElement={savingFlyerTemplate
                ? <ActivityIndicator size="small" color={colors.primary} />
                : undefined}
            />
            {flyerTemplatePath && (
              <Row
                icon="trash-outline"
                label="Remove flyer template"
                onPress={handleFlyerTemplateRemove}
                destructive
              />
            )}
            <Text style={{ color: colors.mutedForeground, fontSize: 11, lineHeight: 15, marginTop: 8 }}>
              PNG or JPG, up to 10 MB. Property details are added in a readable panel over the image.
            </Text>
            {flyerTemplateQuery.isError && (
              <Text style={{ color: colors.destructive, fontSize: 12, marginTop: 6 }}>
                The saved flyer template could not be loaded.
              </Text>
            )}
          </View>
        </>
      )}

      {/* Support */}
      <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>SUPPORT</Text>
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Row icon="help-circle-outline" label="Help & Support" onPress={handleSupport} />
        <Row
          icon="shield-checkmark-outline"
          label="Privacy Policy"
          onPress={() => {
            Linking.openURL('https://quickprop.melios.co.zw/privacy').catch(() => {
              Alert.alert('Unable to open Privacy Policy', 'Please visit quickprop.melios.co.zw/privacy in your browser.');
            });
          }}
        />
        <Row icon="information-circle-outline" label="About QuickProp" onPress={() => setAboutOpen(true)} />
      </View>

      {/* Sign Out */}
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Row icon="log-out-outline" label="Sign Out" onPress={handleLogout} destructive chevron={false} />
        <Row icon="trash-outline" label="Delete Account" onPress={openDeleteAccount} destructive chevron={false} />
      </View>

      <Text style={[styles.version, { color: colors.mutedForeground }]}>QuickProp Agent v1.0.0 · Build 78</Text>

      {/* Sheets & Modals */}
      <ShareHubSheet visible={shareOpen} onClose={() => setShareOpen(false)} />
      <AboutModal visible={aboutOpen} onClose={() => setAboutOpen(false)} />

      <EditModal
        visible={editPersonalOpen}
        title="Personal Info"
        fields={[
          { label: 'Full Name', value: editName, onChange: setEditName },
          { label: 'Email Address', value: editEmail, onChange: setEditEmail, keyboardType: 'email-address' },
        ]}
        onCancel={() => setEditPersonalOpen(false)}
        onSave={handleSavePersonal}
        saving={savingPersonal}
      />

      <EditModal
        visible={editPhoneOpen}
        title="Phone Number"
        fields={[
          { label: 'Phone Number', value: editPhone, onChange: setEditPhone, keyboardType: 'phone-pad' },
        ]}
        onCancel={() => setEditPhoneOpen(false)}
        onSave={handleSavePhone}
        saving={savingPhone}
      />

      <Modal
        visible={deleteOpen}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (!deletingAccount) setDeleteOpen(false);
        }}
        statusBarTranslucent
      >
        <KeyboardAvoidingView
          style={styles.modalKeyboard}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          keyboardVerticalOffset={0}
        >
          <Pressable style={em.backdrop} onPress={() => !deletingAccount && setDeleteOpen(false)}>
            <Pressable style={[em.sheet, { backgroundColor: colors.card }]} onPress={() => {}}>
              <View style={[em.handle, { backgroundColor: colors.border }]} />
              <View style={em.headerRow}>
                <Text style={[em.title, { color: colors.destructive }]}>Delete Account</Text>
                <TouchableOpacity disabled={deletingAccount} onPress={() => setDeleteOpen(false)} style={[em.closeBtn, { backgroundColor: colors.muted }]}>
                  <Ionicons name="close" size={18} color={colors.mutedForeground} />
                </TouchableOpacity>
              </View>
              <Text style={[styles.deleteWarning, { color: colors.foreground }]}>
                This is permanent. Your account, listings, leads, tasks, and associated data will be deleted and cannot be recovered.
              </Text>
              <Text style={[em.fieldLabel, { color: colors.mutedForeground }]}>TYPE DELETE TO CONFIRM</Text>
              <TextInput
                style={[em.input, { color: colors.foreground, backgroundColor: colors.muted, borderColor: colors.border }]}
                value={deleteConfirmation}
                onChangeText={setDeleteConfirmation}
                autoCapitalize="characters"
                autoCorrect={false}
                editable={!deletingAccount}
                placeholder="DELETE"
                placeholderTextColor={colors.mutedForeground}
              />
              <Text style={[em.fieldLabel, { color: colors.mutedForeground, marginTop: 16 }]}>CURRENT PASSWORD</Text>
              <TextInput
                style={[em.input, { color: colors.foreground, backgroundColor: colors.muted, borderColor: colors.border }]}
                value={deletePassword}
                onChangeText={setDeletePassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                editable={!deletingAccount}
                placeholder="Enter current password"
                placeholderTextColor={colors.mutedForeground}
              />
              <TouchableOpacity
                style={[em.saveBtn, { backgroundColor: deletingAccount ? colors.muted : colors.destructive, marginTop: 20 }]}
                onPress={handleDeleteAccount}
                disabled={deletingAccount}
                activeOpacity={0.85}
              >
                {deletingAccount ? <ActivityIndicator color="#FFF" /> : <Text style={em.saveBtnText}>Permanently Delete Account</Text>}
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  modalKeyboard: { flex: 1 },
  headerPad: { paddingHorizontal: 16, marginBottom: 16 },
  agentCard: {
    borderRadius: 20, padding: 24, alignItems: 'center', gap: 4,
    ...Platform.select({ ios: { shadowColor: '#1A3C6E', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 12 }, android: { elevation: 6 } }),
  },
  avatarWrap: { position: 'relative', marginBottom: 8 },
  avatar: { width: 80, height: 80, borderRadius: 40, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImage: { width: '100%', height: '100%' },
  verifiedBadge: { position: 'absolute', top: 0, right: 0, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#1A3C6E' },
  photoEditBadge: { position: 'absolute', bottom: 0, right: 0, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
  agentName: { color: '#FFF', fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  agentAgency: { color: 'rgba(255,255,255,0.85)', fontSize: 14, fontWeight: '600' },
  agentBranch: { color: 'rgba(255,255,255,0.6)', fontSize: 13 },
  licRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  licText: { color: 'rgba(255,255,255,0.6)', fontSize: 12 },
  statsCard: {
    marginHorizontal: 16, borderRadius: 16, borderWidth: 1,
    flexDirection: 'row', marginBottom: 24,
    ...Platform.select({ ios: { shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.07, shadowRadius: 6 }, android: { elevation: 2 } }),
  },
  stat: { flex: 1, alignItems: 'center', paddingVertical: 16 },
  statValue: { fontSize: 26, fontWeight: '800', marginBottom: 2 },
  statLabel: { fontSize: 12, fontWeight: '500' },
  statDivider: { width: 1 },
  sectionLabel: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, marginHorizontal: 16, marginBottom: 8 },
  section: {
    marginHorizontal: 16, borderRadius: 16, borderWidth: 1, overflow: 'hidden', marginBottom: 20,
    ...Platform.select({ ios: { shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.07, shadowRadius: 6 }, android: { elevation: 2 } }),
  },
  row: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12, borderBottomWidth: 1 },
  rowIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, fontSize: 15, fontWeight: '500' },
  rowRight: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 180 },
  rowValue: { fontSize: 13, maxWidth: 140 },
  version: { textAlign: 'center', fontSize: 12, marginTop: 8, marginBottom: 16 },
  deleteWarning: { fontSize: 14, lineHeight: 20, marginBottom: 20 },
});
