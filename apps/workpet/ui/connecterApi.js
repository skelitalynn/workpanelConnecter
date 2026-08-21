/* WorkPet → Connecter 客户端 SDK
 * 纯 JS、无依赖、浏览器/Tauri/Node 三端通用（UMD）。
 * 契约见 docs/workconnector-system-design.md §3 与 src/relay/handlers.js。
 */
'use strict';

export function createConnecterClient(cfg) {
    const base = String(cfg.connecterBaseUrl || cfg.baseUrl || '').replace(/\/+$/, '');
    const token = cfg.token || '';
    const fetchImpl = cfg.fetchImpl || globalThis.fetch;
    const defaults = {
      env: cfg.env || 'canary',
      group: cfg.group || '',
      agent: cfg.agent || '',
      petName: cfg.petName || '',
    };
    if (!base) throw new Error('connecterBaseUrl required');
    if (!token) throw new Error('token required');
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');

    async function request(path, opts = {}) {
      const headers = Object.assign(
        { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        opts.headers || {}
      );
      let res;
      try {
        res = await fetchImpl(base + path, Object.assign({}, opts, { headers }));
      } catch (e) {
        const err = new Error('network: ' + e.message);
        err.kind = 'network';
        throw err;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(body.error || 'HTTP ' + res.status);
        err.status = res.status;
        err.body = body;
        err.kind = 'http';
        throw err;
      }
      return body;
    }

    function buildChatBody(prompt, o = {}) {
      const body = {
        id: o.id,
        prompt,
        env: o.env || defaults.env,
        group: o.group || defaults.group,
      };
      const groupOverridden = Boolean(o.group);
      const agent = o.agent || (!groupOverridden ? defaults.agent : '');
      const petName = o.petName || defaults.petName;
      if (agent) body.agent = agent;
      if (petName) body.petName = petName;
      return body;
    }

    function envQuery(o = {}) {
      const q = new URLSearchParams();
      q.set('env', o.env || defaults.env);
      return q;
    }

    return {
      buildChatBody,
      /** GET /v1/health */
      health: () => request('/v1/health'),
      /** GET /v1/envs */
      envs: () => request('/v1/envs'),
      /** GET /v1/instances (pet token) */
      instances: () => request('/v1/instances'),
      /**
       * POST /v1/chat
       * @param {string} prompt
       * @param {{id?:string, group?:string, agent?:string, env?:string}} [o]
       */
      chat: (prompt, o = {}) =>
        request('/v1/chat', {
          method: 'POST',
          body: JSON.stringify(buildChatBody(prompt, o)),
        }),
      groups: (o = {}) => request('/v1/groups?' + envQuery(o).toString()),
      group: (groupId, o = {}) =>
        request('/v1/groups/' + encodeURIComponent(groupId) + '?' + envQuery(o).toString()),
      groupMessages: (groupId, o = {}) => {
        const q = envQuery(o);
        if (o.limit) q.set('limit', String(o.limit));
        return request(
          '/v1/groups/' + encodeURIComponent(groupId) + '/messages?' + q.toString()
        );
      },
      /**
       * GET /v1/messages?since=… （轮询回显，N2）
       * @param {number} since
       */
      messages: (since = 0, o = {}) => {
        const q = new URLSearchParams({
          since: String(since),
          env: o.env || defaults.env,
          group: o.group || defaults.group,
          agent: o.agent || defaults.agent,
        });
        return request('/v1/messages?' + q.toString());
      },
      /** GET /v1/runs/{id} */
      runs: (id) => request('/v1/runs/' + encodeURIComponent(id)),
      /** POST /v1/session/revoke */
      revoke: () => request('/v1/session/revoke', { method: 'POST' }),
    };
}

export function createPersonalConnecterClient(cfg) {
  const base = String(cfg.connecterBaseUrl || cfg.baseUrl || '').replace(/\/+$/, '');
  const fetchImpl = cfg.fetchImpl || globalThis.fetch;
  let token = cfg.token || '';
  if (!base) throw new Error('connecterBaseUrl required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');

  async function request(path, { authenticated = true, tokenOverride = null, ...options } = {}) {
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
    if (authenticated) {
      const requestToken = tokenOverride || token;
      if (!requestToken) throw new Error('personal session token required');
      headers.Authorization = `Bearer ${requestToken}`;
    }
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, { ...options, headers });
    } catch (error) {
      const wrapped = new Error(`network: ${error.message}`);
      wrapped.kind = 'network';
      throw wrapped;
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (authenticated && !tokenOverride && response.status === 401) {
        token = '';
        cfg.onSessionInvalid?.({ type: 'session-invalid', code: body.code || null });
      }
      const error = new Error(body.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.code = body.code;
      error.body = body;
      error.kind = 'http';
      throw error;
    }
    return body;
  }

  return {
    setToken(value) {
      token = value || '';
    },
    clearToken() {
      token = '';
    },
    environments: () => request('/v1/user-environments', { authenticated: false }),
    login: (credentials) =>
      request('/v1/user-sessions', {
        authenticated: false,
        method: 'POST',
        body: JSON.stringify(credentials),
      }),
    me: () => request('/v1/user-me'),
    groups: () => request('/v1/user-groups'),
    group: (groupId) => request(`/v1/user-groups/${encodeURIComponent(groupId)}`),
    messages: (groupId, { before, limit = 50 } = {}) => {
      const query = new URLSearchParams();
      if (before) query.set('before', before);
      query.set('limit', String(limit));
      return request(
        `/v1/user-groups/${encodeURIComponent(groupId)}/messages?${query.toString()}`
      );
    },
    sendMessage: (groupId, outgoing) =>
      request(`/v1/user-groups/${encodeURIComponent(groupId)}/messages`, {
        method: 'POST',
        body: JSON.stringify(outgoing),
      }),
    agentRun: (runId) =>
      request(`/v1/user-agent-runs/${encodeURIComponent(runId)}`),
    sync: ({ cursor, limit = 100 } = {}) => {
      const query = new URLSearchParams();
      if (cursor) query.set('cursor', cursor);
      query.set('limit', String(limit));
      return request(`/v1/user-sync?${query.toString()}`);
    },
    markRead: (groupId, throughMessageId) =>
      request(`/v1/user-groups/${encodeURIComponent(groupId)}/read`, {
        method: 'POST',
        body: JSON.stringify({ throughMessageId }),
      }),
    revoke: () => request('/v1/user-sessions/current/revoke', { method: 'POST' }),
    revokeToken: (value) =>
      request('/v1/user-sessions/current/revoke', {
        method: 'POST',
        tokenOverride: value,
      }),
  };
}
