type AlertFilters = { cap?: number; liquidity?: number; age?: number; sectors?: string[] };
type Project = { name: string; chain: string; address: string; cap: number; liq: number; created: number };
type PushInstallation = { id: string; user_id: string };
type RegisteredDevice = PushInstallation & { token: string };
type FirebaseAccount = { project_id: string; client_email: string; private_key: string };
type PushDependencies = {
  env: Record<string, string | undefined>;
  auth: (request: Request) => Promise<{ id: string } | null>;
  loadFeed: () => Promise<Response>;
  excludedProject: (project: Project) => boolean;
  contactPaths: (project: Project) => unknown[];
  sectorOf: (project: Project) => string[];
};

const pushPath = '/api/push';
const pushChannel = 'early-projects';
const installationPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const userPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pushTokenPattern = /^[A-Za-z0-9_:.-]{20,4096}$/;
const oauthUrl = 'https://oauth2.googleapis.com/token';
const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
}

function pushJson(data: Record<string, unknown>, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readPushBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('Missing body');
  const decoder = new TextDecoder();
  let size = 0;
  let json = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(json + decoder.decode());
    size += value.byteLength;
    if (size > 6144) {
      await reader.cancel();
      throw new Error('Request too large');
    }
    json += decoder.decode(value, { stream: true });
  }
}

export function createPushAlerts({ env, auth, loadFeed, excludedProject, contactPaths, sectorOf }: PushDependencies) {
  let credential: FirebaseAccount | undefined;
  try {
    const value = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '{}');
    if (value.type === 'service_account' && typeof value.project_id === 'string' &&
        /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value.project_id) &&
        value.project_id === env.FIREBASE_PROJECT_ID &&
        typeof value.client_email === 'string' && typeof value.private_key === 'string') {
      credential = value;
    }
  } catch {
    console.warn('AlphaPitch push credential is invalid');
  }

  let oauth: { token: string; expires: number } | undefined;
  let refreshing: Promise<string> | undefined;
  let signingKey: Promise<CryptoKey> | undefined;
  let scanningPush = false;
  let lastCleanup = 0;

  async function db<T>(route: string, method = 'GET', body?: unknown) {
    const headers = new Headers({
      apikey: env.SUPABASE_SECRET_KEY ?? '',
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    });
    if (env.SUPABASE_SECRET_KEY?.startsWith('eyJ')) {
      headers.set('Authorization', 'Bearer ' + env.SUPABASE_SECRET_KEY);
    }
    const response = await fetch(env.SUPABASE_URL + '/rest/v1/' + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Push database unavailable');
    return (response.status === 204 ? null : await response.json()) as T;
  }

  async function getGoogleToken(account: FirebaseAccount) {
    if (oauth && oauth.expires > Date.now() + 60_000) return oauth.token;
    if (!refreshing) {
      refreshing = (async () => {
        const iat = Math.floor(Date.now() / 1000);
        const encode = (value: object) => base64Url(encoder.encode(JSON.stringify(value)));
        const claims = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
          iss: account.client_email, aud: oauthUrl, iat, exp: iat + 3600,
          scope: 'https://www.googleapis.com/auth/firebase.messaging',
        });
        signingKey ??= crypto.subtle.importKey(
          'pkcs8',
          Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, '')), (byte) => byte.charCodeAt(0)),
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['sign'],
        );
        const signature = base64Url(new Uint8Array(await crypto.subtle.sign(
          'RSASSA-PKCS1-v1_5', await signingKey, encoder.encode(claims),
        )));
        const response = await fetch(oauthUrl, {
          method: 'POST',
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: claims + '.' + signature,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error('Firebase authorization unavailable');
        const { access_token, expires_in } = await response.json();
        if (typeof access_token !== 'string' || !Number.isFinite(expires_in)) {
          throw new Error('Invalid Firebase authorization response');
        }
        oauth = { token: access_token, expires: Date.now() + expires_in * 1000 };
        return access_token as string;
      })().finally(() => { refreshing = undefined; });
    }
    return refreshing;
  }

  async function send(device: RegisteredDevice, kind: 'test' | 'match') {
    if (!credential) throw new Error('Push is unavailable');
    const accessToken = await getGoogleToken(credential);
    const response = await fetch('https://fcm.googleapis.com/v1/projects/' + credential.project_id + '/messages:send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: device.token,
          notification: {
            title: 'AlphaPitch',
            body: kind === 'test' ? 'Your Android alerts are working.' : 'A project matches your alert filters.',
          },
          android: {
            restricted_package_name: 'com.horlax.alphapitch',
            priority: 'HIGH',
            ttl: '1800s',
            notification: { channel_id: pushChannel, visibility: 'PRIVATE' },
          },
        },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) return true;
    const error = await response.json().catch(() => null);
    if (error?.error?.details?.some((detail: { errorCode?: string }) => detail.errorCode === 'UNREGISTERED')) {
      const query = new URLSearchParams({
        id: 'eq.' + device.id,
        user_id: 'eq.' + device.user_id,
        token: 'eq.' + device.token,
      });
      await db('alphapitch_push_devices?' + query, 'PATCH', { expires_at: new Date().toISOString() });
      return false;
    }
    if (response.status === 401) oauth = undefined;
    throw new Error('Firebase delivery unavailable');
  }

  async function handle(req: Request) {
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    let body;
    try {
      body = await readPushBody(req);
    } catch {
      return pushJson({ error: 'Invalid request' }, 400);
    }
    const { action, id, secret, token, generation } = body ?? {};
    if (typeof id !== 'string' || !installationPattern.test(id) ||
        typeof secret !== 'string' || !installationPattern.test(secret) ||
        !Number.isInteger(generation) || generation < 1 || generation > 2147483647) {
      return pushJson({ error: 'Invalid installation' }, 400);
    }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(secret))),
      (byte) => byte.toString(16).padStart(2, '0')).join('');
    const installation = 'alphapitch_push_devices?id=eq.' + id + '&secret_hash=eq.' + hash;
    try {
      if (action === 'revoke') {
        // A device can turn alerts off even after its Supabase session has ended.
        await db(installation + '&generation=lte.' + generation, 'PATCH', {
          user_id: null, token: null, expires_at: null, generation,
        });
        return pushJson({ ok: true });
      }
      if (action !== 'register' && action !== 'test') return pushJson({ error: 'Invalid action' }, 400);
      const user = await auth(req);
      if (!user || !userPattern.test(user.id)) return pushJson({ error: 'Sign in required' }, 401);
      if (!credential || !env.SUPABASE_SECRET_KEY) return pushJson({ error: 'Push service unavailable' }, 503);

      if (action === 'register') {
        if (typeof token !== 'string' || !pushTokenPattern.test(token)) return pushJson({ error: 'Invalid Android token' }, 400);
        const registered = await db<boolean>('rpc/alphapitch_register_push', 'POST', {
          device_id: id, device_secret_hash: hash, owner_id: user.id, fcm_token: token,
          enrollment_generation: generation,
        });
        return registered ? pushJson({ ok: true }) : pushJson({ error: 'Installation conflict or device limit reached' }, 409);
      }

      const active = await db<RegisteredDevice[]>(installation + '&user_id=eq.' + user.id +
        '&generation=eq.' + generation + '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()) + '&select=id,user_id,token');
      if (!active.length) return pushJson({ error: 'Enable alerts on this installation first' }, 404);
      const allowed = await db<boolean>('rpc/alphapitch_claim_push_test', 'POST', { owner_id: user.id });
      if (!allowed) return pushJson({ error: 'Test rate limited' }, 429);
      return await send(active[0], 'test') ? pushJson({ ok: true }) : pushJson({ error: 'Device registration expired' }, 409);
    } catch {
      return pushJson({ error: 'Push service unavailable' }, 503);
    }
  }

  async function scan() {
    if (!credential || !env.SUPABASE_SECRET_KEY || scanningPush) return;
    scanningPush = true;
    try {
      // Use the existing cached market feed, filters, and contact eligibility.
      if (Date.now() - lastCleanup > 86400000) {
        await db('alphapitch_push_deliveries?sent_at=lt.' + encodeURIComponent(new Date(Date.now() - 35 * 86400000).toISOString()), 'DELETE');
        lastCleanup = Date.now();
      }
      let cursor = '';
      let items: Project[] | undefined;
      while (true) {
        const devices = await db<PushInstallation[]>('alphapitch_push_devices?select=id,user_id&order=id&limit=100&expires_at=gt.' +
          encodeURIComponent(new Date().toISOString()) + (cursor ? '&id=gt.' + cursor : ''));
        if (!devices.length) break;
        if (!items) {
          const feed = await loadFeed();
          if (!feed.ok) return;
          const result = await feed.json();
          if (!Array.isArray(result.items)) return;
          items = (result.items as Project[]).filter((p) => !excludedProject(p) && p.cap > 0 &&
            p.created > 0 && p.created <= Date.now() && typeof p.chain === 'string' &&
            typeof p.address === 'string' && contactPaths(p).length > 0);
        }
        const owners = [...new Set(devices.map((device) => device.user_id))].join(',');
        const settings = await db<{ user_id: string; filters: AlertFilters }[]>('alphapitch_alerts?select=user_id,filters&user_id=in.(' + owners + ')');
        const filters = new Map(settings.map((setting) => [setting.user_id, setting.filters]));
        for (const device of devices) {
          try {
            const f = filters.get(device.user_id);
            const recent = await db<{ match_key: string }[]>('alphapitch_push_deliveries?device_id=eq.' + device.id +
              '&select=match_key,sent_at&order=sent_at.desc&limit=2000&sent_at=gt.' +
              encodeURIComponent(new Date(Date.now() - 35 * 86400000).toISOString()));
            const seen = new Set(recent.map((entry) => entry.match_key));
            const project = items.find((p) => p.cap <= (f?.cap ?? 500000) && p.liq >= (f?.liquidity ?? 20000) &&
              Date.now() - p.created <= (f?.age ?? 7) * 86400000 && !seen.has(p.chain + ':' + p.address) &&
              (!f?.sectors?.length || f.sectors.some((sector) => sectorOf(p).includes(sector))));
            if (!project) continue;
            const key = project.chain + ':' + project.address;
            if (key.length > 300) continue;
            const token = await db<string | null>('rpc/alphapitch_claim_push_match', 'POST', {
              installation_id: device.id, expected_owner: device.user_id, project_match: key,
            });
            if (token) await send({ ...device, token }, 'match');
          } catch {
            console.warn('AlphaPitch Android alert could not be delivered');
          }
        }
        if (devices.length < 100) break;
        cursor = devices[devices.length - 1].id;
      }
    } catch {
      console.warn('AlphaPitch Android alert scan failed');
    } finally {
      scanningPush = false;
    }
  }

  return { handle, scan };
}

export { pushPath };
