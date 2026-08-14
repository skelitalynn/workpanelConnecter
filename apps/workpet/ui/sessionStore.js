const DEVICE_ID_KEY = 'workpet.deviceId';
const CREDENTIAL_PREFIX = 'workpet-session';
const ACTIVE_ACCOUNT_KEY = 'workpet.activeAccount';

function defaultInvoke(command, args) {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') {
    return Promise.reject(new Error('Tauri credential bridge is unavailable'));
  }
  return invoke(command, args);
}

function normalizeOrigin(value) {
  const url = new URL(value);
  return url.origin.toLowerCase();
}

export function createSessionStore({
  invoke = defaultInvoke,
  storage = globalThis.localStorage,
  randomUuid = () => globalThis.crypto.randomUUID(),
} = {}) {
  function getDeviceId() {
    let deviceId = storage.getItem(DEVICE_ID_KEY);
    if (!deviceId) {
      deviceId = randomUuid();
      storage.setItem(DEVICE_ID_KEY, deviceId);
    }
    return deviceId;
  }

  function account({ connecterBaseUrl, environmentId }) {
    if (!['8080', '8081'].includes(environmentId)) throw new Error('invalid environment');
    return `${CREDENTIAL_PREFIX}|${normalizeOrigin(connecterBaseUrl)}|${environmentId}|${getDeviceId()}`;
  }

  async function save(target) {
    if (!target.token) throw new Error('session token is empty');
    await invoke('save_session_credential', {
      account: account(target),
      token: target.token,
    });
  }

  async function load(target) {
    return invoke('load_session_credential', { account: account(target) });
  }

  async function remove(target) {
    await invoke('delete_session_credential', { account: account(target) });
  }

  function active() {
    try {
      const value = JSON.parse(storage.getItem(ACTIVE_ACCOUNT_KEY) || 'null');
      return value?.connecterBaseUrl && value?.environmentId ? value : null;
    } catch {
      storage.removeItem(ACTIVE_ACCOUNT_KEY);
      return null;
    }
  }

  function remember(target) {
    storage.setItem(
      ACTIVE_ACCOUNT_KEY,
      JSON.stringify({
        connecterBaseUrl: normalizeOrigin(target.connecterBaseUrl),
        environmentId: target.environmentId,
        username: target.username || null,
      })
    );
  }

  function forgetActive(target) {
    const current = active();
    if (current && account(current) === account(target)) storage.removeItem(ACTIVE_ACCOUNT_KEY);
  }

  async function commitLogin({ revoke, revokePrevious, ...target }) {
    const previous = active();
    if (previous) {
      const previousToken = await load(previous).catch(() => null);
      if (previousToken) {
        try {
          await revokePrevious?.(previous, previousToken);
        } finally {
          await remove(previous).catch(() => {});
        }
      }
    }
    try {
      await save(target);
      remember(target);
    } catch (error) {
      try {
        await remove(target);
      } catch {
        // The original save error is the actionable failure.
      }
      try {
        await revoke?.();
      } catch {
        // The caller still needs the credential-store failure to force logout.
      }
      throw error;
    }
  }

  async function forget(target) {
    await remove(target);
    forgetActive(target);
  }

  async function logout({ target, revoke }) {
    try {
      await revoke?.();
    } catch {
      // Local logout must succeed even when Connecter is unreachable.
    } finally {
      await forget(target).catch(() => {
        forgetActive(target);
      });
    }
  }

  return {
    getDeviceId,
    account,
    active,
    save,
    load,
    delete: remove,
    forget,
    logout,
    commitLogin,
  };
}
