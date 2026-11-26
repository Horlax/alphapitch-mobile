# AlphaPitch Mobile

AlphaPitch is an Expo React Native Android app for the production AlphaPitch website. The app uses the live site for market research, saved leads, account access and alerts.

## Local checks

Use Node.js 24 and npm.

```sh
npm ci
npm run typecheck
npx expo-doctor
npx expo export --platform android
```

Run `npm run android` with Android Studio and an emulator or an attached device to test the native app. The WebView patch is applied during installation. It runs the session bridge before the site's first script and restricts bridge messages to the production site's main frame. The app stores session tokens in Android Keystore-backed Expo SecureStore and keeps the site's lead storage and backup import intact. The Android share sheet handles lead backup export.

## Signed APK on EAS

The Android application ID in this preparation is `com.horlax.alphapitch`. Confirm it matches any previously distributed APK before building an update. Android requires the same application ID and signing key for in-place updates.

After signing in to Expo as `horlax`, link this checkout to the existing AlphaPitch project's EAS project ID. Confirm the project slug in the Expo dashboard before linking. Commit the resulting project configuration before submitting the build.

```sh
npx eas-cli@27.11.0 project:init --id EXISTING_EAS_PROJECT_ID
npx eas-cli@27.11.0 project:info
git add app.json
git commit -m "Link AlphaPitch to its EAS project"
npx eas-cli@27.11.0 build --platform android --profile android-apk
```

Confirm the account has free Android builds available before submitting. Use the existing Expo-managed Android keystore for an update. Generate an Expo-managed keystore if this is the first release under this application ID. The `android-apk` profile produces a signed internal-distribution APK for direct installation. Its download is available on the completed EAS build page.

On a physical device, check sign-in across an app restart, sign-out across a restart, lead backup export and import, external links, Android Back, and retry after going offline.

## Android push notifications

AlphaPitch uses the Android Firebase Cloud Messaging token from Expo Notifications. The app uses its existing Supabase sign-in when it registers a device with the Railway service. Device settings are opt-in, and alert matching uses the existing account filters. The database stores a hash of the installation secret so the device can switch alerts off after its Supabase session ends. Sign-out schedules revocation and retries when connectivity returns. Lock-screen messages contain no account or project details.

### Deployment

1. In Firebase project `alphapitch-7c428`, register Android package `com.horlax.alphapitch` if it is missing. Use that app's `google-services.json` as a **Secret** environment variable of type **File** named `GOOGLE_SERVICES_JSON` in the Expo project's **production** environment. For local Android development, set `GOOGLE_SERVICES_JSON` to the path of that file.
2. Apply the additive migration in `supabase/migrations` to the production Supabase project used by the Railway service. Only the backend service role can access the three push tables and their functions.
3. Set `FIREBASE_PROJECT_ID=alphapitch-7c428` and a sealed `FIREBASE_SERVICE_ACCOUNT_JSON` on the existing Railway service. Use a Firebase Cloud Messaging service account with message-send access to that project. The service-account JSON belongs in Railway's secured variables.
4. Retrieve the current source of the existing Railway function. Run `node railway/prepare-function.mjs <deployed-function.ts> <output.ts>`, review the generated source, and update that function. The integration adds a push endpoint and runs alongside the existing alert scan.
5. Run the **AlphaPitch Android APK** workflow on `main` with **Submit the signed APK** selected. It uses the configured Free plan checks, version increment and existing Expo-managed signing credentials.

### Delivery test

Install the APK over the previous AlphaPitch build on a physical Android device with Google Play services. Sign in, turn on Android alerts, and allow notifications. Send a test alert and check it in the foreground, then send another after a minute and background the app. Turn off alerts and verify that the test control disappears. Re-enable alerts, sign out, and verify that the previous account's enrollment is revoked. Use a second signed-in device to verify per-device preferences.
