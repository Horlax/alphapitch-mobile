export const SITE_ORIGIN = 'https://alphapitch-web-production.up.railway.app';
export const SITE_URL = SITE_ORIGIN + '/';
export const SESSION_KEY = 'ap-auth-v1';
export const BACKUP_NAME = 'alphapitch-leads.json';
export const MAX_BACKUP_SIZE = 16 * 1024 * 1024;

export function isSiteUrl(url: string): boolean {
  return /^https:\/\/alphapitch-web-production\.up\.railway\.app(?::443)?(?:[/?#]|$)/i.test(url);
}

export function isStoredSession(value: string): boolean {
  if (value.length > 128 * 1024) return false;

  try {
    const session = JSON.parse(value);
    return (
      typeof session?.access_token === 'string' &&
      session.access_token.length > 0 &&
      typeof session?.refresh_token === 'string' &&
      session.refresh_token.length > 0
    );
  } catch {
    return false;
  }
}

export function createSiteScript(initialSession: string | null): string {
  return `
    (() => {
      if (location.origin !== ${JSON.stringify(SITE_ORIGIN)} || window !== window.top) return;

      const key = ${JSON.stringify(SESSION_KEY)};
      const storage = window.localStorage;
      const original = Storage.prototype;
      const getItem = original.getItem;
      const setItem = original.setItem;
      const removeItem = original.removeItem;
      const clear = original.clear;
      const post = (type, value) => window.ReactNativeWebView.postMessage(JSON.stringify({ type, value }));
      let session = ${JSON.stringify(initialSession)};
      removeItem.call(storage, key);

      // The production page uses these synchronous methods before its first network request.
      original.getItem = function (name) {
        return this === storage && String(name) === key ? session : getItem.apply(this, arguments);
      };
      original.setItem = function (name, value) {
        if (this !== storage || String(name) !== key) return setItem.apply(this, arguments);
        const next = String(value);
        if (session === next) return;
        session = next;
        post('session', session);
      };
      original.removeItem = function (name) {
        if (this !== storage || String(name) !== key) return removeItem.apply(this, arguments);
        session = null;
        post('session', null);
      };
      original.clear = function () {
        clear.apply(this, arguments);
        if (this === storage) {
          session = null;
          post('session', null);
        }
      };

      // Capture the Blob before the website revokes its URL after clicking the download link.
      const backups = new Map();
      const createObjectURL = URL.createObjectURL;
      const revokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = function (blob) {
        const url = createObjectURL.call(this, blob);
        if (blob instanceof Blob && blob.type === 'application/json') backups.set(url, blob);
        return url;
      };
      URL.revokeObjectURL = function (url) {
        backups.delete(url);
        return revokeObjectURL.call(this, url);
      };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        const blob = backups.get(this.href);
        if (!blob || this.download !== ${JSON.stringify(BACKUP_NAME)}) return click.apply(this, arguments);
        if (blob.size > ${MAX_BACKUP_SIZE}) {
          post('backup-error');
          return;
        }
        blob.text().then(text => post('backup', text), () => post('backup-error'));
      };

      if (!navigator.clipboard?.writeText) {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async writeText(value) {
              if (!navigator.userActivation?.isActive) throw new Error('Copy requires a tap.');
              post('copy', String(value));
            },
          },
        });
      }
      window.addEventListener('DOMContentLoaded', () => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', 'Android notification settings');
        button.textContent = '⚙';
        button.style.cssText = 'min-width:44px;min-height:44px;border:0;background:transparent;color:inherit;font-size:23px;cursor:pointer';
        button.addEventListener('click', () => post('native-settings'));
        const header = document.querySelector('header');
        if (header) header.appendChild(button);
        else {
          button.style.cssText += ';position:fixed;right:8px;top:8px;z-index:9999;background:#152029;border-radius:12px;color:#73e6bb';
          document.body.appendChild(button);
        }
      }, { once: true });
      post('ready');
    })();
    true;
  `;
}
