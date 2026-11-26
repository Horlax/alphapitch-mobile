import { randomUUID } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { SITE_ORIGIN } from './siteBridge';

export const PUSH_CHANNEL = 'early-projects';
const STORE_KEY = 'alphapitch.push-installation-v1';

type Device = {
  id: string;
  secret: string;
  owner: string | null;
  generation: number;
  enabled: boolean;
  revokePending?: boolean;
};

function readSession(value: string | null | undefined) {
  if (!value) return null;
  const session = JSON.parse(value);
  if (typeof session?.user?.id !== 'string' || typeof session.access_token !== 'string') return null;
  return { id: session.user.id as string, token: session.access_token as string };
}

async function request(action: string, device: Device, bearer?: string, token?: string) {
  const response = await fetch(SITE_ORIGIN + '/api/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
    },
    body: JSON.stringify({ action, id: device.id, secret: device.secret, generation: device.generation, token }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error('Sign in again to update Android alerts.');
    if (response.status === 429) throw new Error('Wait a minute before sending another test.');
    throw new Error('Android alerts are temporarily unavailable. Try again later.');
  }
}

let showInForeground = false;
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: showInForeground,
    shouldShowList: showInForeground,
    shouldPlaySound: showInForeground,
    shouldSetBadge: false,
  }),
});

export function usePushAlerts(rawSession: string | null | undefined) {
  const current = useRef(rawSession);
  current.current = rawSession;
  const pending = useRef(Promise.resolve());
  const deviceRef = useRef<Device | null>(null);
  const [device, setDevice] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const session = readSession(rawSession);
  const enabled = !!session && session.id === device?.owner && device.enabled;
  showInForeground = enabled;

  async function readDevice() {
    if (deviceRef.current) return deviceRef.current;
    const saved = await SecureStore.getItemAsync(STORE_KEY);
    if (!saved) return null;
    const parsed: Device = JSON.parse(saved);
    deviceRef.current = parsed;
    setDevice(parsed);
    return parsed;
  }

  async function saveDevice(next: Device) {
    await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(next));
    deviceRef.current = next;
    setDevice(next);
  }

  async function revoke(existing: Device) {
    const disabled = {
      ...existing,
      owner: null,
      enabled: false,
      revokePending: true,
      generation: existing.revokePending ? existing.generation : existing.generation + 1,
    };
    if (!existing.revokePending) {
      await saveDevice(disabled);
      await Notifications.dismissAllNotificationsAsync().catch(() => undefined);
    }
    await request('revoke', disabled);
    await Notifications.unregisterForNotificationsAsync().catch(() => undefined);
    await saveDevice({ ...disabled, revokePending: false });
  }

  function run(operation: () => Promise<void>, announceErrors = true) {
    const next = pending.current.then(operation);
    pending.current = next.catch((error: unknown) => {
      if (announceErrors) {
        setMessage(error instanceof Error ? error.message : 'Could not update Android alerts.');
      }
    });
    return pending.current;
  }

  async function sync(token?: Notifications.DevicePushToken) {
    if (current.current === undefined) return;
    const signedIn = readSession(current.current);
    const existing = await readDevice();
    if (!existing) return;
    if (existing.revokePending || (existing.enabled && existing.owner !== signedIn?.id)) {
      await revoke(existing);
      return;
    }
    if (!signedIn || !existing.enabled) return;
    if (!(await Notifications.getPermissionsAsync()).granted) {
      await revoke(existing);
      return;
    }

    const push = token ?? await Notifications.getDevicePushTokenAsync();
    if (push.type !== 'android' || typeof push.data !== 'string') return;
    if (readSession(current.current)?.id !== signedIn.id) return;
    await request('register', existing, signedIn.token, push.data);
  }

  useEffect(() => {
    void run(() => sync(), false);
  }, [rawSession]);

  useEffect(() => {
    const state = AppState.addEventListener('change', (status) => {
      if (status === 'active') void run(() => sync(), false);
    });
    const token = Notifications.addPushTokenListener((value) => void run(() => sync(value), false));
    return () => {
      state.remove();
      token.remove();
    };
  }, []);

  function perform(operation: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    void run(operation).finally(() => setBusy(false));
  }

  function toggle() {
    perform(async () => {
      const signedIn = readSession(current.current);
      if (!signedIn) return;
      const existing = await readDevice();
      if (existing?.enabled && existing.owner === signedIn.id) {
        await revoke(existing);
        return;
      }
      if (existing?.enabled || existing?.revokePending) await revoke(existing);

      await Notifications.setNotificationChannelAsync(PUSH_CHANNEL, {
        name: 'Early project alerts',
        importance: Notifications.AndroidImportance.HIGH,
      });
      const permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) {
        setMessage('Allow AlphaPitch notifications in Android settings, then try again.');
        if (!permission.canAskAgain) await Linking.openSettings();
        return;
      }
      const push = await Notifications.getDevicePushTokenAsync();
      if (push.type !== 'android' || typeof push.data !== 'string') {
        throw new Error('An Android device with Google Play services is required.');
      }
      if (readSession(current.current)?.id !== signedIn.id) return;

      const latest = deviceRef.current;
      const next = {
        id: latest?.id ?? randomUUID(),
        secret: latest?.secret ?? randomUUID(),
        owner: signedIn.id,
        generation: (latest?.generation ?? 0) + 1,
        enabled: true,
      };
      // Persist the installation key before the request so a retry can safely revoke it.
      await saveDevice({ ...next, generation: next.generation + 1, enabled: false, revokePending: true });
      await request('register', next, signedIn.token, push.data);
      await saveDevice(next);
    });
  }

  function test() {
    perform(async () => {
      const signedIn = readSession(current.current);
      const existing = await readDevice();
      if (!signedIn || !existing?.enabled || existing.owner !== signedIn.id) return;
      await request('test', existing, signedIn.token);
      setMessage('Test alert requested. Check your notifications.');
    });
  }

  return { signedIn: !!session, enabled, busy, message, toggle, test };
}
