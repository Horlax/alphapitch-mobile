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
