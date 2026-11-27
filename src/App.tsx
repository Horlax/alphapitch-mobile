import * as Clipboard from 'expo-clipboard';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import * as Sharing from 'expo-sharing';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Image,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type { WebViewMessageEvent } from 'react-native-webview';

import { BACKUP_NAME, createSiteScript, isSiteUrl, isStoredSession, MAX_BACKUP_SIZE, SITE_ORIGIN, SITE_URL } from './siteBridge';

import { usePushAlerts } from './usePushAlerts';

const background = '#0b1016';
const accent = '#73e6bb';
const secureSessionKey = 'alphapitch.web-session';
const siteSource = { uri: SITE_URL };
const loadTimeoutMs = 35_000;
const networkError = 'Check your internet connection and try again.';
const storageError = 'Your saved sign-in could not be read. Try opening AlphaPitch again.';
const webViewError = 'Update Android System WebView in Google Play, then try again.';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="light" />
      <SafeAreaView style={styles.screen} onLayout={() => SplashScreen.hide()}>
        <AlphaPitch />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function AlphaPitch() {
  const webView = useRef<WebView<unknown>>(null);
  const canGoBack = useRef(false);
  const bridgeReady = useRef(false);
  const pendingWrite = useRef(Promise.resolve());
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const pushAlerts = usePushAlerts(session);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const injectedScript = useMemo(() => createSiteScript(session ?? null), [session]);

  useEffect(() => {
    let active = true;

    void pendingWrite.current
      .then(() => SecureStore.getItemAsync(secureSessionKey))
      .then(async (savedSession) => {
        if (savedSession !== null && !isStoredSession(savedSession)) {
          await SecureStore.deleteItemAsync(secureSessionKey);
          return null;
        }
        return savedSession;
      })
      .then((savedSession) => {
        if (active) setSession(savedSession);
      })
      .catch(() => {
        if (active) setError(storageError);
      });

    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (!loading || error) return;
    const timeout = setTimeout(() => {
      webView.current?.stopLoading();
      setError(networkError);
    }, loadTimeoutMs);
    return () => clearTimeout(timeout);
  }, [attempt, error, loading]);

  useEffect(() => {
    if (!documentLoaded || !loading || error) return;

    const timeout = setTimeout(() => setError(webViewError), 2_000);
    return () => clearTimeout(timeout);
  }, [documentLoaded, error, loading]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (error || !canGoBack.current || !webView.current) return false;
      webView.current.goBack();
      return true;
    });

    return () => subscription.remove();
  }, [error]);

  const openExternal = useCallback((url: string) => {
    if (!/^(https?:\/\/|mailto:|tel:|tg:)/i.test(url)) return;
    void Linking.openURL(url).catch(() => {
      Alert.alert('Could not open the link', 'Check that an app is available to open this link.');
    });
  }, []);

  function retry() {
    canGoBack.current = false;
    bridgeReady.current = false;
    setSession(undefined);
    setError(undefined);
    setLoading(true);
    setDocumentLoaded(false);
    setAttempt((previous) => previous + 1);
  }

  async function shareBackup(contents: string) {
    let folder: Directory | undefined;

    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      folder = new Directory(Paths.cache, 'alphapitch-' + Date.now());
      folder.create();
      const file = new File(folder, BACKUP_NAME);
      file.create();
      file.write(contents);
      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: 'Export AlphaPitch leads',
      });
    } catch {
      Alert.alert('Could not export leads', 'Try exporting your backup again.');
      if (folder?.exists) folder.delete();
    }
  }

  function receiveMessage({ nativeEvent }: WebViewMessageEvent) {
    if (!isSiteUrl(nativeEvent.url)) return;

    let message: { type?: unknown; value?: unknown } | null;
    try {
      message = JSON.parse(nativeEvent.data);
    } catch {
      return;
    }

    switch (message?.type) {
      case 'native-settings':
        setSettingsOpen(true);
        break;
      case 'ready':
        bridgeReady.current = true;
        if (documentLoaded) setLoading(false);
        break;
      case 'session': {
        const value = message.value;
        if (value !== null && (typeof value !== 'string' || !isStoredSession(value))) return;
        setSession(value);
        pendingWrite.current = pendingWrite.current
          .then(() => value === null
            ? SecureStore.deleteItemAsync(secureSessionKey)
            : SecureStore.setItemAsync(secureSessionKey, value))
          .catch(() => {
            Alert.alert('Could not update saved sign-in', 'Sign-in may need to be renewed when you reopen AlphaPitch.');
          });
        break;
      }
      case 'backup':
        if (typeof message.value === 'string' && message.value.length <= MAX_BACKUP_SIZE) {
          void shareBackup(message.value);
        }
        break;
      case 'backup-error':
        Alert.alert('Could not export leads', 'Try exporting a smaller backup.');
        break;
      case 'copy':
        if (typeof message.value === 'string' && message.value.length <= 128 * 1024) {
          void Clipboard.setStringAsync(message.value).catch(() => {
            Alert.alert('Could not copy text', 'Try copying the text again.');
          });
        }
        break;
    }
  }

  return (
    <View style={styles.screen}>
      {session !== undefined && !error && (
        <WebView<unknown>
          key={attempt}
          ref={webView}
          source={siteSource}
          style={styles.screen}
          containerStyle={styles.screen}
          originWhitelist={['*']}
          mixedContentMode="never"
          allowFileAccess={false}
          thirdPartyCookiesEnabled={false}
          webviewDebuggingEnabled={false}
          injectedJavaScriptBeforeContentLoaded={injectedScript}
          onMessage={receiveMessage}
          onShouldStartLoadWithRequest={({ url }) => {
            if (isSiteUrl(url)) return true;
            openExternal(url);
            return false;
          }}
          onOpenWindow={({ nativeEvent: { targetUrl } }) => {
            if (isSiteUrl(targetUrl)) {
              webView.current?.injectJavaScript(`
                if (location.origin === ${JSON.stringify(SITE_ORIGIN)}) {
                  location.assign(${JSON.stringify(targetUrl)});
                }
                true;
              `);
            } else {
              openExternal(targetUrl);
            }
          }}
          onNavigationStateChange={(state) => {
            canGoBack.current = state.canGoBack;
          }}
          onLoad={() => {
            setDocumentLoaded(true);
            if (bridgeReady.current) setLoading(false);
          }}
          onError={() => setError(networkError)}
          onHttpError={({ nativeEvent }) => {
            if (nativeEvent.statusCode >= 400) setError('The AlphaPitch website is temporarily unavailable. Try again in a moment.');
          }}
          onRenderProcessGone={() => setError('The page closed unexpectedly. Try opening it again.')}
        />
      )}
      <Modal visible={settingsOpen && !loading && !error} animationType="slide" onRequestClose={() => setSettingsOpen(false)}>
        <SafeAreaView style={styles.settingsScreen}>
          <View style={styles.settingsHeader}>
            <Text style={styles.settingsTitle}>Settings</Text>
            <Pressable accessibilityRole="button" onPress={() => setSettingsOpen(false)} style={styles.alertButton}><Text style={styles.alertButtonLabel}>Done</Text></Pressable>
          </View>
          <Text style={styles.settingsSection}>Notifications</Text>
          {!pushAlerts.signedIn && <Text style={styles.alertMessage}>Sign in to manage Android alerts.</Text>}
          {pushAlerts.signedIn && <View style={styles.alertPreferences}>
          <View style={styles.alertActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: pushAlerts.busy }}
              disabled={pushAlerts.busy}
              onPress={pushAlerts.toggle}
              style={styles.alertButton}
            >
              <Text style={styles.alertButtonLabel}>
                {pushAlerts.enabled ? 'Turn off Android alerts' : 'Turn on Android alerts'}
              </Text>
            </Pressable>
            {pushAlerts.enabled && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: pushAlerts.busy }}
                disabled={pushAlerts.busy}
                onPress={pushAlerts.test}
                style={styles.alertButton}
              >
                <Text style={styles.alertButtonLabel}>Send test alert</Text>
              </Pressable>
            )}
          </View>
          {pushAlerts.message && (
            <Text accessibilityLiveRegion="polite" style={styles.alertMessage}>{pushAlerts.message}</Text>
          )}
        </View>}
        </SafeAreaView>
      </Modal>
      {(loading || error) && (
        <View style={styles.panel} accessibilityLiveRegion="polite">
          <Image source={require('../assets/splash.png')} style={styles.mark} accessibilityIgnoresInvertColors />
          <Text accessibilityRole="header" style={styles.title}>AlphaPitch</Text>
          <Text style={styles.description}>{error || 'Connecting to AlphaPitch…'}</Text>
          {error ? (
            <Pressable accessibilityRole="button" style={styles.button} onPress={retry}>
              <Text style={styles.buttonLabel}>Try again</Text>
            </Pressable>
          ) : (
            <ActivityIndicator color={accent} style={styles.indicator} accessibilityLabel="Loading" />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: background },
  settingsScreen: { flex: 1, backgroundColor: background, padding: 20 },
  settingsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 },
  settingsTitle: { color: '#eaf1f5', fontSize: 26, fontWeight: '700' },
  settingsSection: { color: '#a3b4c1', fontSize: 15, marginBottom: 12 },
  alertPreferences: {
    borderTopColor: '#263b45',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  alertActions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  alertButton: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 6 },
  alertButtonLabel: { color: accent, fontWeight: '600' },
  alertMessage: { color: '#eaf1f5', paddingBottom: 10, paddingHorizontal: 6 },
  panel: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    backgroundColor: background,
  },
  mark: { width: 86, height: 86, marginBottom: 14 },
  title: { color: '#eaf1f5', fontSize: 32, fontWeight: '800', textAlign: 'center' },
  description: { color: '#a3b4c1', fontSize: 16, marginTop: 12, textAlign: 'center' },
  indicator: { marginTop: 22 },
  button: {
    alignItems: 'center',
    backgroundColor: accent,
    borderRadius: 12,
    justifyContent: 'center',
    marginTop: 24,
    minHeight: 48,
    paddingHorizontal: 30,
  },
  buttonLabel: { color: '#09251c', fontSize: 16, fontWeight: '700' },
});
