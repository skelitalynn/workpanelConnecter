const DEVICE_ID_KEY = 'workpet.deviceId';
const CREDENTIAL_PREFIX = 'workpet-session';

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

  async function commitLogin({ revoke, ...target }) {
    try {
      await save(target);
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

  return { getDeviceId, account, save, load, delete: remove, commitLogin };
}
