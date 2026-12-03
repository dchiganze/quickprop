---
name: QuickProp Mobile Runtime
description: Compatibility constraints discovered while running the Expo agent app across native and web preview environments.
---

Use a platform-specific token store: SecureStore on native, AsyncStorage on web.

**Why:** The web SecureStore implementation can expose its API but fail during token deletion, while native SecureStore rejects AsyncStorage-style keys containing `@`.

**How to apply:** Keep native SecureStore keys limited to letters, numbers, periods, hyphens, and underscores. Route web preview token reads, writes, and deletion through AsyncStorage instead.

Pin Reanimated 3.19.1 or newer when the app stays on the legacy architecture with React Native 0.81.

**Why:** Reanimated 3.17.x references React Native APIs removed or changed in 0.81, causing Android Gradle compilation errors.

**How to apply:** If the app remains on JSC with the New Architecture disabled, do not downgrade Reanimated below the compatible 3.19 line without validating a production Android build.

Expo Go can report a generic HostFunction error while loading this project because Expo Go enables the New Architecture even when the app config disables it.

**Why:** Expo Go's native container does not match the project's standalone-build architecture settings, so a preview failure at an unrelated import does not by itself prove the production binary is broken.

**How to apply:** Treat this as a preview-environment limitation, keep the configured standalone architecture unchanged unless intentionally migrating, and validate the actual Expo Launch build on a device.

Treat Expo Go success as insufficient validation for outbound third-party URL schemes on iOS.

**Why:** Expo Go supplies its own native container, while TestFlight uses the app's generated Info.plist. A scheme can work in Expo Go but be unavailable to the standalone app unless explicitly queried in production configuration.

**How to apply:** Whitelist required third-party schemes in the standalone iOS Info.plist, validate the generated Expo config, and use the native iOS share sheet for WhatsApp text so the complete payload survives the handoff.

On iOS, do not replace the requested WhatsApp flyer attachment with a link-preview card or clipboard fallback.

**Why:** WhatsApp may discard text passed beside a local image through the system share sheet. The user explicitly requires the flyer and caption to be handed off together automatically; a preview card or manual paste changes that behavior.

**How to apply:** For installed builds, use the existing `react-native-share` `NativeShare.open` path with the flyer URI and caption in one request. Keep Expo Go separate because it lacks that native module; do not claim its system-share fallback reliably fills WhatsApp's caption, and do not silently offer copy/paste or a different preview format.

The Expo static bundle script must select an available Metro port instead of assuming 8081.

**Why:** The workspace's component-preview server can occupy 8081, and Expo's non-interactive mode otherwise stops for a port-conflict prompt.

**How to apply:** Keep Metro's selected port shared by health checks, bundle requests, manifest requests, and asset URL parsing.

In Expo Go, never import react-native-share, even lazily. On iOS, the best available attempt is React Native Share with both the flyer URI and caption; this remains unverified for WhatsApp and is not equivalent to the installed native path.

**Why:** Expo Go lacks the RNShare native module, and evaluating a lazy import still raises a TurboModuleRegistry error. expo-sharing accepts a file URI but no caption. iOS React Native Share can pass both values, but WhatsApp may drop the separate text item.

**How to apply:** Check `Constants.executionEnvironment` before the native-share import. Use `NativeShare.open` for installed builds, and test Expo Go's iOS handoff on a real device before describing it as automatic. Never degrade a requested image-plus-caption share to text-only.

For targeted social sharing with react-native-share, keep the destination type narrowed to non-story Social values.

**Why:** A dynamic destination map is inferred broadly enough to include story targets, which makes `shareSingle` require an app ID even for Facebook, Instagram, and LinkedIn.

**How to apply:** Use the library's `Exclude<Social, ...Stories>` type for the destination map while keeping the native import lazy for Expo Go.

Property sharing should use the listing's public URL and listing-specific caption; catalogue URLs belong only to catalogue shares.

**Why:** Reusing an agent catalogue link made individual property shares inconsistent and sent recipients to the wrong destination.

**How to apply:** Build property text and catalogue text separately, and keep rendered property cards labelled with the listing URL.

Targeted LinkedIn sharing through `react-native-share.shareSingle` can remain pending on native when the LinkedIn app or image handoff is unavailable; use the generic system share sheet for LinkedIn image sharing.

**Why:** A pending native bridge promise leaves the share tile loading indefinitely and makes the modal appear frozen.

**How to apply:** Keep LinkedIn's web flow as the LinkedIn composer URL, but route iOS and Android through the same generic image share path used by the app's other fallback shares.

For TikTok image sharing on iOS, send only the JPEG in the system share payload and copy the caption separately.

**Why:** TikTok's iOS share extension can hide itself when `react-native-share` includes both an image URL and a second text item, even though the same photo shares from Photos.

**How to apply:** Keep the TikTok path image-only on iOS; preserve the existing image-plus-caption payload on Android and leave the caption on the clipboard for pasting.

For Facebook, Instagram, LinkedIn, and TikTok image posts on iOS, prefer the native system chooser with an image-only payload and copy the caption separately.

**Why:** Several social apps either reject mixed image/text payloads or redirect through their store/deep-link fallback when targeted sharing is unavailable in a standalone build.

**How to apply:** Whitelist each app's URL schemes in the generated iOS Info.plist, keep the generic image handoff as the compatibility path, and validate the final TestFlight binary rather than Expo Go.

Standalone mobile release bundles need an explicit production API URL; do not rely on the development workflow's `EXPO_PUBLIC_DOMAIN` injection.

**Why:** Native release builds can otherwise compile with no API base URL, leaving cloud-only screens such as Matches unable to load while local cached screens still appear normal.

**How to apply:** Inject the verified production API URL in Android and iOS release workflows, and retain a release-only fallback in the auth context while keeping the local development fallback offline.

Native phone preview must be able to fetch a development signing certificate when none is cached; a successful managed Expo CLI login alone does not prove Expo Go can open the preview.

**Why:** Forcing the preview server offline prevented manifest signing even after login succeeded. Expo Go misleadingly reported that Expo CLI was not signed in.

**How to apply:** Preserve Replit's managed login flow, avoid forcing the native preview server offline, and confirm a phone-style manifest request returns an `expo-signature` through the public preview URL before treating repeated login errors as account failures.

When checking a public Expo tunnel, use Expo Go-style request headers; a generic HTTP client can receive an EAS Hosting 403 while Expo-style manifest and bundle requests succeed.

**Why:** The tunnel host's CDN rejected generic requests but returned both platform manifests and bundles when sent an Expo Go User-Agent.

**How to apply:** Verify manifests and bundles using platform/runtime headers and an Expo Go User-Agent. Treat an `@anonymous` scope as a possible account issue, and do not change project ownership without coordination.

Also verify the signed manifest's account scope, not only that a signature exists. An existing release project's ownership can differ from the managed preview account.

**Why:** A managed login succeeded while Expo used a personal token or fell back to a cached certificate for the personally owned release project. A signed response therefore still produced an account-mismatch error on the phone.

**How to apply:** Check the public manifest's scope and certificate-fallback warnings together. Do not silently replace the linked release project or change its ownership to repair preview access; coordinate any such change with release builds.

Verify the mobile bundle and its API deployment separately: a phone running the Expo preview can still request data and media from the published backend.

**Why:** Hot-reloaded photo UI changes and a restarted development API did not update the live backend that the phone was actually using. Passing workspace checks was therefore insufficient to confirm that private-photo previews were restored.

**How to apply:** Confirm the runtime API target and that the required endpoint is active there before reporting a mobile fix as working. Distinguish an implemented workspace fix from a published and verified fix; do not repeatedly change UI code to compensate for an unpublished backend.

Keep file watching enabled for persistent Expo phone previews; reserve CI mode for build/export jobs. Use Replit's direct Expo host only when the physical device can reach it. A successful request from inside the workspace does not prove the phone can reach that host. In this project, the direct host returned HTTP 200 from the workspace while iPhone Safari and Expo Go could not load it; switching to a fresh Expo CLI tunnel fixed the phone preview.

**Why:** CI mode disabled reloads and left Metro serving stale modules. An older Metro process also continued occupying the assigned port while the managed workflow was failed, so a successful health check alone did not prove that the current preview was running. The phone's route to Replit's preview host can fail even when workspace and external HTTP checks pass. Expo tunnel URLs are temporary and can change when the workflow restarts.

**How to apply:** Verify managed-workflow state and port ownership together, not just an HTTP status. If a previous Metro process blocks the assigned port, verify its command and working directory before stopping only that process; then restart the existing managed workflow. Preserve the injected port, `CI=0`, and Replit's managed login. If a physical device cannot load the direct preview host, run Expo with `--tunnel` and unset both `EXPO_PACKAGER_PROXY_URL` and `REACT_NATIVE_PACKAGER_HOSTNAME`. Generate the QR from that run's current CLI URL, test its manifest and iOS/Android bundles, and confirm a device scan before claiming the preview works; refresh the QR after tunnel restarts.

Do not statically import `expo-notifications` in code that runs in Expo Go when the bundled native container may not include the installed SDK patch's notification modules.

**Why:** Expo Go on Android reported a missing `ExpoTopicSubscriptionModule` at app startup even though Expo Doctor passed. The newer JavaScript package expected a native module absent from that Go binary; a top-level import caused the whole app to fail before routes loaded.

**How to apply:** Detect `ExecutionEnvironment.StoreClient` before loading notification modules and use a dynamic import only in native installed builds. Push registration is unavailable in Expo Go; verify push behavior in an installed build.

For the SDK 58 mobile app, keep generated API hooks and the root provider on the same `@tanstack/react-query` instance.

**Why:** Moving the app to React 19.3 exposed a peer-specific React Query copy inside the shared workspace library, causing `No QueryClient set` at startup even though the app had a provider.

**How to apply:** Resolve mobile API-client imports through the app's React Query package in Metro, then verify a cold Expo preview loads the dashboard without a query-context error.

Automatically cache photos for listings already loaded into the signed-in agent’s local portfolio; keep private media scoped to that account and separate from unsynced draft files.

**Why:** Agents should be able to reopen already-loaded listings and their photos offline without remembering to save each listing manually.

**How to apply:** Persist cached photos under an account-specific directory, refresh signed URLs before downloading private objects, and evict only older synced media when device storage is low. Never evict local draft media or queued work.

Pin the workspace pnpm version when Expo Launch installs with frozen lockfiles.

**Why:** Expo Launch can use a newer global pnpm than the one used to maintain the workspace lockfile; the newer version may reject the lockfile during iOS export even when the pinned local version installs it cleanly.

**How to apply:** Declare the validated pnpm release in the root `packageManager` field and verify `pnpm install --frozen-lockfile` before retrying Expo Launch.

Keep Sentry runtime event reporting separate from build-time source-map and symbol uploads.

**Why:** Expo Launch's iOS archive fails when Sentry upload scripts lack organization metadata, even though the app's runtime DSN is configured and can still report events.

**How to apply:** If Sentry organization, project, and upload credentials are not configured for release builds, disable the Sentry plugin's automatic uploads rather than inventing account details or disabling runtime Sentry initialization.

On iOS, dismissing Expo's native print sheet rejects with “Printing did not complete”; handle this as user cancellation, not a brochure failure.

**Why:** The print controller reports a rejected promise when the user closes the print options without starting a print job.

**How to apply:** Suppress failure alerts for the `PrintIncompleteException`/`ERR_PRINT_INCOMPLETE` cancellation while still clearing the loading state.

Keep the iOS JSC setting used by the native project even though Expo Doctor flags its app-config placement.

**Why:** Removing the setting makes SDK 58's iOS static export assume Hermes, which conflicts with the native Podfile configured for JSC and fails the export.

**How to apply:** Preserve the current iOS engine setting and `withNoHermes` plugin together unless deliberately migrating the iOS engine and native project; do not remove the field solely to silence Expo Doctor.

When Sentry reports `new NativeEventEmitter()` with a `get PushNotificationIOS` frame on iOS, trace the notification-module import before changing keyboard code.

**Why:** The frame identifies React Native's deprecated iOS push-notification bridge; if `PushNotificationManager` is absent, constructing its emitter throws. The app's notification startup import is the relevant path, while keyboard-controller was only a misleading candidate.

**How to apply:** Confirm the installed Expo Notifications version against Expo's SDK compatibility check and inspect the matching native release. Do not disable iOS push as a workaround; respect the package registry's release-age protection if the expected patch is too new.