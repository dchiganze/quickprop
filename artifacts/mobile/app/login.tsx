import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, Platform, ActivityIndicator, Image,
  Alert, Linking, Animated, useWindowDimensions, useColorScheme, Modal, ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import { countries, getEmojiFlag, type TCountryCode } from 'countries-list';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/contexts/AuthContext';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';

type OtpAutofillModule = typeof import('expo-otp-autofill');
const androidOtpAutofill: OtpAutofillModule | null = (() => {
  if (Platform.OS !== 'android') return null;
  try {
    return require('expo-otp-autofill') as OtpAutofillModule;
  } catch {
    // Expo Go does not include this native module; manual OTP entry remains available.
    return null;
  }
})();

const PRIVACY_URL = 'https://quickprop.melios.co.zw/privacy';
const TERMS_URL = 'https://quickprop.melios.co.zw/terms';
const openUrl = (url: string) => {
  Linking.openURL(url).catch(() => Alert.alert('Could not open link', url));
};

type Mode = 'welcome' | 'phone' | 'email';
type PhoneCountry = { isoCode: TCountryCode; name: string; dialCode: string; flag: string };

const PHONE_COUNTRIES: PhoneCountry[] = Object.entries(countries)
  .flatMap(([isoCode, country]) =>
    country.phone.map((callingCode) => ({
      isoCode: isoCode as TCountryCode,
      name: country.name,
      dialCode: `+${callingCode}`,
      flag: getEmojiFlag(isoCode as TCountryCode),
    })),
  )
  .sort((a, b) => a.name.localeCompare(b.name) || a.dialCode.localeCompare(b.dialCode));

const DEFAULT_PHONE_COUNTRY = PHONE_COUNTRIES.find((country) => country.isoCode === 'ZW') ?? PHONE_COUNTRIES[0];

function toInternationalPhone(phone: string, country: PhoneCountry) {
  let digits = phone.replace(/\D/g, '');
  const callingCode = country.dialCode.replace(/\D/g, '');
  if (digits.startsWith(callingCode)) digits = digits.slice(callingCode.length);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return `${country.dialCode}${digits}`;
}

export default function LoginScreen() {
  const colors = useColors();
  const dark = useColorScheme() === 'dark';
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const {
    startPhoneLogin,
    verifyPhoneLogin,
    startEmailLogin,
    verifyEmailLogin,
    signInWithPasskey,
    registerPasskey,
  } = useAuth();
  const [mode, setMode] = useState<Mode>('welcome');
  const [loading, setLoading] = useState(false);
  const [phone, setPhone] = useState('');
  const [phoneCountry, setPhoneCountry] = useState<PhoneCountry>(DEFAULT_PHONE_COUNTRY);
  const [countryPickerVisible, setCountryPickerVisible] = useState(false);
  const [countrySearch, setCountrySearch] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [email, setEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [emailOtpCooldownUntil, setEmailOtpCooldownUntil] = useState(0);
  const [phoneOtpCooldowns, setPhoneOtpCooldowns] = useState<Record<string, number>>({});
  const [cooldownClock, setCooldownClock] = useState(Date.now());
  const phoneRef = useRef(phone);
  const phoneCodeSentRef = useRef(phoneCodeSent);
  const autoVerifyingRef = useRef(false);
  const retrievedOtpRef = useRef<string | null>(null);
  const verifyOtpRef = useRef<(code: string) => Promise<void>>(async () => {});
  phoneRef.current = phone;
  phoneCodeSentRef.current = phoneCodeSent;
  const fullPhoneNumber = toInternationalPhone(phone, phoneCountry);
  const phoneOtpCooldownUntil = phoneOtpCooldowns[fullPhoneNumber] ?? 0;
  const phoneOtpRetrySeconds = Math.max(0, Math.ceil((phoneOtpCooldownUntil - cooldownClock) / 1000));
  const emailOtpRetrySeconds = Math.max(0, Math.ceil((emailOtpCooldownUntil - cooldownClock) / 1000));

  useEffect(() => {
    if (
      !Object.values(phoneOtpCooldowns).some((deadline) => deadline > Date.now())
      && emailOtpCooldownUntil <= Date.now()
    ) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setCooldownClock(now);
      setPhoneOtpCooldowns((current) => {
        const activeEntries = Object.entries(current).filter(([, deadline]) => deadline > now);
        return activeEntries.length === Object.keys(current).length
          ? current
          : Object.fromEntries(activeEntries);
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [phoneOtpCooldowns, emailOtpCooldownUntil]);

  const setPhoneOtpCooldown = (number: string, seconds: number, replace = false) => {
    const deadline = Date.now() + Math.max(0, seconds) * 1000;
    setCooldownClock(Date.now());
    setPhoneOtpCooldowns((current) => ({
      ...current,
      [number]: replace ? deadline : Math.max(current[number] ?? 0, deadline),
    }));
  };

  const fade = useRef(new Animated.Value(1)).current;
  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    fade.setValue(0);
    rise.setValue(16);
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: 280, useNativeDriver: true }),
      Animated.spring(rise, { toValue: 0, friction: 9, tension: 80, useNativeDriver: true }),
    ]).start();
  }, [mode, phoneCodeSent, fade, rise]);

  const go = (next: Mode) => {
    void Haptics.selectionAsync().catch(() => {});
    setMode(next);
  };

  useEffect(() => {
    if (!androidOtpAutofill) return;
    const subscription = androidOtpAutofill.addListener('onOtpReceived', ({ message }) => {
      const code = androidOtpAutofill.extractOtp(message, { length: [4, 10] });
      if (!code) return;
      retrievedOtpRef.current = code;
      setPhoneCode(code);
      if (phoneCodeSentRef.current && !autoVerifyingRef.current) {
        autoVerifyingRef.current = true;
        void verifyOtpRef.current(code).finally(() => {
          autoVerifyingRef.current = false;
        });
      }
    });
    return () => {
      subscription.remove();
      void androidOtpAutofill.stopSmsRetrieverAsync().catch(() => {});
    };
  }, []);

  const handleSendPhoneCode = async () => {
    if (fullPhoneNumber === phoneCountry.dialCode) { Alert.alert('Mobile number required', 'Enter your mobile number.'); return; }
    if (phoneOtpRetrySeconds > 0 || loading) return;
    setLoading(true);
    setPhoneOtpCooldown(fullPhoneNumber, 60);
    let androidAppHash: string | undefined;
    if (androidOtpAutofill) {
      try {
        await androidOtpAutofill.startSmsRetrieverAsync();
        androidAppHash = await androidOtpAutofill.getAppHashAsync();
      } catch (error) {
        console.warn('Android SMS Retriever could not start; continuing with manual code entry.', error);
      }
    }
    const result = await startPhoneLogin(fullPhoneNumber, androidAppHash);
    setLoading(false);
    if (result.retryAfterSeconds !== undefined) {
      setPhoneOtpCooldown(fullPhoneNumber, result.retryAfterSeconds, true);
    }
    if (result.success) {
      phoneCodeSentRef.current = true;
      setPhoneCodeSent(true);
      const receivedCode = retrievedOtpRef.current;
      if (receivedCode && !autoVerifyingRef.current) {
        autoVerifyingRef.current = true;
        void verifyOtpRef.current(receivedCode).finally(() => {
          autoVerifyingRef.current = false;
        });
      }
    }
    else Alert.alert('Could not send code', result.error || 'Please try again.');
  };

  const handleVerifyPhoneCode = async (codeValue = phoneCode) => {
    const cleanCode = codeValue.replace(/\D/g, '');
    if (cleanCode.length < 4) return;
    setLoading(true);
    const result = await verifyPhoneLogin(toInternationalPhone(phone, phoneCountry), cleanCode);
    setLoading(false);
    if (result.success) {
      promptForPasskey();
    }
    else Alert.alert('Sign-in failed', result.error || 'Check the code and try again.');
  };
  verifyOtpRef.current = handleVerifyPhoneCode;

  const promptForPasskey = () => Alert.alert(
    'Signed in',
    'Would you like to add a passkey for faster sign-in on this device?',
    [
      { text: 'Not now', style: 'cancel', onPress: () => router.replace('/(tabs)') },
      { text: 'Add passkey', onPress: async () => {
        const added = await registerPasskey();
        if (!added.success) Alert.alert('Passkey not added', added.error || 'Try again from your next sign-in.');
        router.replace('/(tabs)');
      } },
    ],
  );

  const handleSendEmailCode = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      Alert.alert('Enter a valid email', 'Use the email address saved on your QuickProp account.');
      return;
    }
    if (emailOtpRetrySeconds > 0 || loading) return;

    setLoading(true);
    setCooldownClock(Date.now());
    setEmailOtpCooldownUntil(Date.now() + 60_000);
    setEmailCode('');
    const result = await startEmailLogin(normalizedEmail);
    setLoading(false);
    if (result.retryAfterSeconds !== undefined) {
      setCooldownClock(Date.now());
      setEmailOtpCooldownUntil(Date.now() + result.retryAfterSeconds * 1000);
    }
    if (result.success) {
      setEmailCodeSent(true);
    } else {
      Alert.alert('Could not request a code', result.error || 'Please try again.');
    }
  };

  const handleVerifyEmailCode = async (codeValue = emailCode) => {
    const cleanCode = codeValue.replace(/\D/g, '').slice(0, 8);
    if (cleanCode.length !== 8 || loading) return;
    setLoading(true);
    const result = await verifyEmailLogin(email.trim().toLowerCase(), cleanCode);
    setLoading(false);
    if (result.success) {
      promptForPasskey();
    } else {
      Alert.alert('Sign-in failed', result.error || 'Check the code and try again.');
    }
  };

  const handlePasskeyLogin = async () => {
    setLoading(true);
    const result = await signInWithPasskey();
    setLoading(false);
    if (result.success) router.replace('/(tabs)');
    else Alert.alert('Passkey sign-in', result.error || 'No passkey is available for this account yet. Sign in with a verification code first to add one.');
  };

  // Palette: deep navy hero, emerald action, derived from the QuickProp identity.
  const heroBg = dark ? '#071322' : '#12396E';
  const sheetBg = dark ? colors.card : '#FFFFFF';
  const emerald = '#0FBF8A';
  const onEmerald = '#04281D';
  const compact = height < 700;
  const illoSize = mode === 'welcome' ? (compact ? 190 : 250) : 112;
  const filteredCountries = PHONE_COUNTRIES.filter((country) =>
    `${country.name} ${country.isoCode} ${country.dialCode}`.toLowerCase().includes(countrySearch.trim().toLowerCase()),
  );

  const inputBox = [styles.inputWrap, { backgroundColor: colors.input, borderColor: colors.border }];

  const Primary = ({
    label,
    onPress,
    icon,
    disabled = false,
    testID,
  }: {
    label: string;
    onPress: () => void;
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    testID?: string;
  }) => (
    <TouchableOpacity
      accessibilityRole="button"
      testID={testID}
      style={[styles.bigBtn, { backgroundColor: emerald, opacity: loading || disabled ? 0.55 : 1 }]}
      onPress={onPress}
      disabled={loading || disabled}
      activeOpacity={0.85}
    >
      {loading ? <ActivityIndicator color={onEmerald} /> : (
        <>
          {icon ? <Ionicons name={icon} size={22} color={onEmerald} /> : null}
          <Text style={[styles.bigBtnText, { color: onEmerald }]}>{label}</Text>
        </>
      )}
    </TouchableOpacity>
  );

  const Back = ({ onPress }: { onPress: () => void }) => (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={onPress} style={styles.back} hitSlop={10}>
      <Ionicons name="arrow-back" size={20} color={colors.foreground} />
      <Text style={[styles.backText, { color: colors.foreground }]}>Back</Text>
    </TouchableOpacity>
  );

  return (
    <View style={[styles.flex, { backgroundColor: heroBg }]}>
      <KeyboardAwareScrollViewCompat
        style={styles.flex}
        contentContainerStyle={styles.scroll}
        bottomOffset={24}
        showsVerticalScrollIndicator={false}
        bounces={false}
      >
        <View style={[styles.hero, { paddingTop: insets.top + (compact ? 14 : 24) }]}>
          <View style={styles.brandRow}>
            <Image
              source={require('../assets/images/quickprop-agent-logo-white-crisp.png')}
              style={styles.brandLogo}
              resizeMode="contain"
              accessibilityRole="image"
              accessibilityLabel="QuickProp Agent logo"
            />
          </View>
          <View style={[styles.illoWrap, { width: illoSize, height: illoSize, borderRadius: illoSize / 2 }]}>
            <ExpoImage
              source={require('../assets/images/quickprop-agent-illustration-3x.webp')}
              placeholder={require('../assets/images/quickprop-agent-illustration-placeholder.png')}
              style={{ width: illoSize, height: illoSize }}
              contentFit="cover"
              placeholderContentFit="cover"
              cachePolicy="memory-disk"
              priority="high"
              transition={150}
            />
          </View>
          {mode === 'welcome' && (
            <>
              <Text style={styles.tagline}>
                Every listing, lead and viewing. One tap away.
              </Text>
            </>
          )}
        </View>

        <Animated.View
          style={[
            styles.sheet,
            { backgroundColor: sheetBg, paddingBottom: insets.bottom + 20, opacity: fade, transform: [{ translateY: rise }] },
          ]}
        >
          {mode === 'welcome' && (
            <>
              <Text style={[styles.title, { color: colors.foreground }]}>Welcome to QuickProp Agent</Text>
              <Text style={[styles.sub, { color: colors.mutedForeground }]}>
                Built for Zimbabwe's property agents. Sign in fast and get back to closing.
              </Text>
              <View style={styles.stack}>
                {Platform.OS !== 'web' && (
                  <Primary label="Continue with passkey" icon="finger-print" onPress={handlePasskeyLogin} />
                )}
                <TouchableOpacity
                  testID="phone-sign-in"
                  accessibilityRole="button"
                  style={[styles.bigBtn, { backgroundColor: dark ? colors.secondary : '#EAF0FA' }]}
                  onPress={() => go('phone')}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  <Ionicons name="call" size={20} color={colors.foreground} />
                  <Text style={[styles.bigBtnText, { color: colors.foreground }]}>Continue with phone number</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="email-sign-in"
                  accessibilityRole="button"
                  style={[styles.bigBtn, { backgroundColor: dark ? colors.secondary : '#EAF0FA' }]}
                  onPress={() => go('email')}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  <Ionicons name="mail-outline" size={20} color={colors.foreground} />
                  <Text style={[styles.bigBtnText, { color: colors.foreground }]}>Continue with email</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {mode === 'phone' && (
            <>
              <Back onPress={() => (phoneCodeSent ? setPhoneCodeSent(false) : go('welcome'))} />
              <Text style={[styles.title, { color: colors.foreground }]}>
                {phoneCodeSent ? 'Enter your code' : 'Your mobile number'}
              </Text>
              <Text style={[styles.sub, { color: colors.mutedForeground }]}>
                {phoneCodeSent ? `We sent a code to ${toInternationalPhone(phone, phoneCountry)}. It fills in automatically when we can read it.` : 'Choose your country and enter your mobile number. We will text you a one-time code.'}
              </Text>
              <View style={styles.stack}>
                {!phoneCodeSent && (
                  <View style={[styles.phoneField, { backgroundColor: colors.input, borderColor: colors.border }]}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Select country. Current selection: ${phoneCountry.name}, ${phoneCountry.dialCode}`}
                      testID="phone-country-selector"
                      onPress={() => {
                        setCountrySearch('');
                        setCountryPickerVisible(true);
                      }}
                      style={styles.countryTrigger}
                    >
                      <Text style={styles.countryFlag}>{phoneCountry.flag}</Text>
                      <Ionicons name="chevron-down" size={16} color={colors.foreground} />
                    </TouchableOpacity>
                    <Text style={[styles.dialCode, { color: colors.foreground }]}>{phoneCountry.dialCode}</Text>
                    <TextInput
                      style={[styles.phoneNumberInput, { color: colors.foreground }]}
                      value={phone}
                      onChangeText={(value) => {
                        let digits = value.replace(/\D/g, '');
                        const callingCode = phoneCountry.dialCode.replace(/\D/g, '');
                        if (digits.startsWith(callingCode)) digits = digits.slice(callingCode.length);
                        setPhone(digits);
                      }}
                      placeholder="Mobile number"
                      placeholderTextColor={colors.mutedForeground}
                      keyboardType="phone-pad"
                      autoComplete="tel"
                      textContentType="telephoneNumber"
                      maxLength={16}
                      accessibilityLabel="Mobile number"
                    />
                    {phone.length > 0 && (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel="Clear mobile number"
                        onPress={() => setPhone('')}
                        style={styles.clearPhone}
                      >
                        <Ionicons name="close-circle" size={21} color={colors.mutedForeground} />
                      </TouchableOpacity>
                    )}
                  </View>
                )}
                {phoneCodeSent && (
                  <View style={inputBox}>
                    <Ionicons name="key-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
                    <TextInput
                      style={[styles.input, styles.codeInput, { color: colors.foreground }]}
                      value={phoneCode}
                      onChangeText={(value) => {
                        const digits = value.replace(/\D/g, '').slice(0, 10);
                        setPhoneCode(digits);
                        if (digits.length === 6) void handleVerifyPhoneCode(digits);
                      }}
                      placeholder="Verification code"
                      placeholderTextColor={colors.mutedForeground}
                      keyboardType="number-pad"
                      autoComplete="sms-otp"
                      textContentType="oneTimeCode"
                      maxLength={10}
                      accessibilityLabel="Verification code"
                    />
                  </View>
                )}
                <Primary
                  label={phoneCodeSent ? 'Verify code' : phoneOtpRetrySeconds > 0 ? `Wait ${phoneOtpRetrySeconds}s` : 'Next'}
                  onPress={phoneCodeSent ? () => handleVerifyPhoneCode() : handleSendPhoneCode}
                  disabled={!phoneCodeSent && phoneOtpRetrySeconds > 0}
                  testID={phoneCodeSent ? 'phone-verify-code' : 'phone-send-code'}
                />
                {phoneCodeSent && (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityState={{ disabled: loading || phoneOtpRetrySeconds > 0 }}
                    testID="phone-resend-code"
                    onPress={handleSendPhoneCode}
                    disabled={loading || phoneOtpRetrySeconds > 0}
                    style={[styles.textBtn, (loading || phoneOtpRetrySeconds > 0) && { opacity: 0.55 }]}
                  >
                    <Text style={[styles.textBtnLabel, { color: colors.foreground }]}>
                      {phoneOtpRetrySeconds > 0 ? `Resend code in ${phoneOtpRetrySeconds}s` : 'Resend code'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </>
          )}

          {mode === 'email' && (
            <>
              <Back onPress={() => (emailCodeSent ? setEmailCodeSent(false) : go('welcome'))} />
              <Text style={[styles.title, { color: colors.foreground }]}>
                {emailCodeSent ? 'Enter your email code' : 'Your email address'}
              </Text>
              <Text style={[styles.sub, { color: colors.mutedForeground }]}>
                {emailCodeSent
                  ? 'If this email matches a QuickProp account, an eight-digit code may arrive shortly. Check your inbox and spam folder.'
                  : 'Enter the email address saved on your QuickProp account. We’ll send a one-time code if it matches.'}
              </Text>
              <View style={styles.stack}>
                {!emailCodeSent ? (
                  <View style={inputBox}>
                    <Ionicons name="mail-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
                    <TextInput
                      style={[styles.input, { color: colors.foreground }]}
                      value={email}
                      onChangeText={setEmail}
                      placeholder="Email address"
                      placeholderTextColor={colors.mutedForeground}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="email"
                      textContentType="emailAddress"
                      maxLength={320}
                      accessibilityLabel="Email address on your QuickProp account"
                      testID="email-login-address"
                    />
                  </View>
                ) : (
                  <View style={inputBox}>
                    <Ionicons name="key-outline" size={18} color={colors.mutedForeground} style={styles.inputIcon} />
                    <TextInput
                      style={[styles.input, styles.codeInput, { color: colors.foreground }]}
                      value={emailCode}
                      onChangeText={(value) => {
                        const digits = value.replace(/\D/g, '').slice(0, 8);
                        setEmailCode(digits);
                        if (digits.length === 8) void handleVerifyEmailCode(digits);
                      }}
                      placeholder="Eight-digit code"
                      placeholderTextColor={colors.mutedForeground}
                      keyboardType="number-pad"
                      autoComplete="one-time-code"
                      textContentType="oneTimeCode"
                      maxLength={8}
                      accessibilityLabel="Eight-digit email sign-in code"
                      testID="email-login-code"
                    />
                  </View>
                )}
                <Primary
                  label={emailCodeSent
                    ? 'Verify code'
                    : emailOtpRetrySeconds > 0
                      ? `Wait ${emailOtpRetrySeconds}s`
                      : 'Send code'}
                  icon={emailCodeSent ? 'checkmark' : 'mail-outline'}
                  onPress={emailCodeSent ? () => handleVerifyEmailCode() : handleSendEmailCode}
                  disabled={!emailCodeSent && emailOtpRetrySeconds > 0}
                  testID={emailCodeSent ? 'email-login-verify' : 'email-login-send'}
                />
                {emailCodeSent && (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityState={{ disabled: loading || emailOtpRetrySeconds > 0 }}
                    testID="email-login-resend"
                    onPress={handleSendEmailCode}
                    disabled={loading || emailOtpRetrySeconds > 0}
                    style={[styles.textBtn, (loading || emailOtpRetrySeconds > 0) && { opacity: 0.55 }]}
                  >
                    <Text style={[styles.textBtnLabel, { color: colors.foreground }]}>
                      {emailOtpRetrySeconds > 0 ? `Resend code in ${emailOtpRetrySeconds}s` : 'Resend code'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </>
          )}

          <Text style={[styles.legal, { color: colors.mutedForeground }]}>
            By continuing you accept our{' '}
            <Text style={[styles.legalLink, { color: colors.foreground }]} accessibilityRole="link" onPress={() => openUrl(TERMS_URL)}>Terms</Text>
            {' '}and{' '}
            <Text style={[styles.legalLink, { color: colors.foreground }]} accessibilityRole="link" onPress={() => openUrl(PRIVACY_URL)}>Privacy Policy</Text>.
          </Text>
        </Animated.View>
      </KeyboardAwareScrollViewCompat>
      <Modal
        visible={countryPickerVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setCountryPickerVisible(false)}
      >
        <View style={styles.countryModalRoot}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Close country selector"
            style={styles.countryBackdrop}
            activeOpacity={1}
            onPress={() => setCountryPickerVisible(false)}
          />
          <View style={[styles.countrySheet, { backgroundColor: sheetBg, paddingBottom: insets.bottom + 14 }]}>
            <View style={styles.countrySheetHeader}>
              <Text style={[styles.countrySheetTitle, { color: colors.foreground }]}>Choose a country</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Close country selector"
                onPress={() => setCountryPickerVisible(false)}
                style={styles.countryClose}
              >
                <Ionicons name="close" size={22} color={colors.foreground} />
              </TouchableOpacity>
            </View>
            <View style={[styles.countrySearchWrap, { backgroundColor: colors.input, borderColor: colors.border }]}>
              <Ionicons name="search-outline" size={18} color={colors.mutedForeground} />
              <TextInput
                value={countrySearch}
                onChangeText={setCountrySearch}
                placeholder="Search country or code"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                style={[styles.countrySearchInput, { color: colors.foreground }]}
                accessibilityLabel="Search countries"
              />
            </View>
            <ScrollView style={styles.countryList} keyboardShouldPersistTaps="handled">
              {filteredCountries.map((country) => (
                <TouchableOpacity
                  key={`${country.name}-${country.dialCode}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${country.name}, ${country.dialCode}`}
                  onPress={() => {
                    setPhoneCountry(country);
                    setCountryPickerVisible(false);
                  }}
                  style={styles.countryOption}
                >
                  <Text style={styles.countryOptionFlag}>{country.flag}</Text>
                  <Text style={[styles.countryName, { color: colors.foreground }]}>{country.name}</Text>
                  <Text style={[styles.countryDialCode, { color: colors.mutedForeground }]}>{country.dialCode}</Text>
                  {phoneCountry.isoCode === country.isoCode && phoneCountry.dialCode === country.dialCode && (
                    <Ionicons name="checkmark" size={18} color="#0A9C70" />
                  )}
                </TouchableOpacity>
              ))}
              {filteredCountries.length === 0 && (
                <Text style={[styles.noCountries, { color: colors.mutedForeground }]}>No matching countries.</Text>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { flexGrow: 1 },
  hero: { alignItems: 'center', paddingHorizontal: 24, paddingBottom: 22, gap: 14 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', justifyContent: 'center' },
  brandLogo: { width: 260, height: 36 },
  illoWrap: { backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  middleBrand: { color: '#F3F7FF', fontSize: 20, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 },
  tagline: { color: '#F3F7FF', fontSize: 24, fontWeight: '800', textAlign: 'center', letterSpacing: -0.6, lineHeight: 30, maxWidth: 320 },
  sheet: {
    flexGrow: 1, borderTopLeftRadius: 32, borderTopRightRadius: 32,
    paddingHorizontal: 22, paddingTop: 26,
  },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.5, marginBottom: 6 },
  sub: { fontSize: 14.5, lineHeight: 21, marginBottom: 18 },
  stack: { gap: 12 },
  bigBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    height: 58, borderRadius: 18, paddingHorizontal: 16,
  },
  bigBtnText: { fontSize: 16, fontWeight: '700' },
  textBtn: { alignItems: 'center', paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  textBtnLabel: { fontSize: 14.5, fontWeight: '600' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14, alignSelf: 'flex-start', minHeight: 32 },
  backText: { fontSize: 14, fontWeight: '600' },
  inputWrap: { flexDirection: 'row', alignItems: 'center', borderRadius: 16, borderWidth: 1, paddingHorizontal: 14, height: 58 },
  phoneField: { flexDirection: 'row', alignItems: 'center', borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, height: 58 },
  countryTrigger: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44, paddingRight: 10 },
  countryFlag: { fontSize: 21 },
  dialCode: { fontSize: 16, fontWeight: '600', marginRight: 8 },
  phoneNumberInput: { flex: 1, fontSize: 16, height: '100%', minWidth: 0 },
  clearPhone: { paddingLeft: 7, paddingVertical: 8 },
  inputIcon: { marginRight: 8 },
  input: { flex: 1, fontSize: 16, height: '100%' },
  codeInput: { letterSpacing: 4, fontWeight: '700' },
  countryModalRoot: { flex: 1, justifyContent: 'flex-end' },
  countryBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  countrySheet: { maxHeight: '78%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 18 },
  countrySheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  countrySheetTitle: { fontSize: 19, fontWeight: '800' },
  countryClose: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  countrySearchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, marginBottom: 8 },
  countrySearchInput: { flex: 1, fontSize: 15, height: '100%' },
  countryList: { flexGrow: 0 },
  countryOption: { minHeight: 52, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E6EAF0', gap: 12 },
  countryOptionFlag: { fontSize: 23, width: 30 },
  countryName: { flex: 1, fontSize: 15, fontWeight: '500' },
  countryDialCode: { fontSize: 14, marginRight: 6 },
  noCountries: { paddingVertical: 24, textAlign: 'center', fontSize: 14 },
  legal: { fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 'auto', paddingTop: 22 },
  legalLink: { fontWeight: '700', textDecorationLine: 'underline' },
});
