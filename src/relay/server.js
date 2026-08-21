import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticateRequest } from './authPet.js';
import { createHandlers } from './handlers.js';
import { openDb, getDbPath, closeDb, db } from './db.js';
import { syncConfigPets } from './registry.js';
import { syncConfigRunners } from './runners.js';
import { resumePending } from './delivery.js';
import { loadSessionMasterKey } from './sessionCrypto.js';
import { createWorkPanelUserAdapter } from './workpanelUserAdapter.js';
import { createUserHandlers } from './userHandlers.js';
import {
  authenticateUserRequest,
  extractUserBearer,
  markUserUpstreamInvalid,
} from './userAuth.js';
import { assertSecureLoginTransport } from './transportGuard.js';
import { serializePersonalError } from './errors.js';
import { createUserMessaging } from './userMessaging.js';
import { startHostJoin, stopHostJoin } from './hostJoin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../..');

export function loadRelayConfig(configPath) {
  const resolved = path.resolve(
    configPath ||
      process.env.CONNECTER_RELAY_CONFIG ||
      path.join(ROOT, 'config', 'relay.json')
  );
  if (!fs.existsSync(resolved)) {
    const example = path.join(ROOT, 'config', 'relay.example.json');
    throw new Error(
      `Relay config missing: ${resolved}\nCopy ${example} → ${resolved}`
    );
  }
  return { path: resolved, config: JSON.parse(fs.readFileSync(resolved, 'utf8')) };
}

function send(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
  });
  res.end(raw);
}

function applyCors(req, res, config) {
  const configured = config.cors?.origins || config.cors?.allowedOrigins || ['*'];
  const origins = Array.isArray(configured) ? configured : [configured];
  const origin = req.headers.origin;
  const allowAll = origins.includes('*');
  if (!allowAll && (!origin || !origins.includes(origin))) return;

  res.setHeader(
    'access-control-allow-origin',
    allowAll ? origin || '*' : origin
  );
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'Authorization, Content-Type, Accept'
  );
  res.setHeader('access-control-max-age', '86400');
  if (origin) res.setHeader('vary', 'Origin');
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  return JSON.parse(text);
}

export async function bootstrapRelay(options = {}) {
  const loaded = options.config
    ? { path: options.configPath || '(inline)', config: options.config }
    : loadRelayConfig(options.configPath);
  const { path: cfgPath, config } = loaded;

  const dbPath = options.dbPath || getDbPath(config, ROOT);
  openDb(dbPath);
  await syncConfigPets(config);
  await syncConfigRunners(config);
  if (options.resume !== false) {
    await resumePending(config);
  }

  return { cfgPath, config, dbPath };
}

export function createRelayServer(options = {}) {
  // bootstrap must be awaited by caller first; allow sync create if already open
  const loaded = options.config
    ? { path: options.configPath || '(inline)', config: options.config }
    : loadRelayConfig(options.configPath);
  const { path: cfgPath, config } = loaded;
  const handlers = createHandlers({ config });
  const personalEnabled = Boolean(config.personalAccess);
  const masterKey = personalEnabled
    ? options.masterKey ||
      loadSessionMasterKey(config.personalAccess.masterKeyEnv || 'CONNECTER_SESSION_MASTER_KEY')
    : null;
  const userAdapter = personalEnabled
    ? options.userAdapter ||
      createWorkPanelUserAdapter({
        environments: config.personalAccess.environments,
        permissionCacheTtlSeconds: config.personalAccess.permissionCacheTtlSeconds,
      })
    : null;
  const userHandlers = personalEnabled
    ? createUserHandlers({
        config,
        database: db(),
        masterKey,
        adapter: userAdapter,
        messaging: createUserMessaging({ database: db(), adapter: userAdapter }),
      })
    : null;

  const server = http.createServer(async (req, res) => {
    let personalRequest = false;
    let personalIdentity = null;
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      applyCors(req, res, config);

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (
        req.method === 'GET' &&
        (pathname === '/v1/health' || pathname === '/health')
      ) {
        const h = handlers.health();
        return send(res, h.status, h.body);
      }

      personalRequest = pathname.startsWith('/v1/user-');
      if (personalEnabled && req.method === 'GET' && pathname === '/v1/user-environments') {
        const h = userHandlers.environments();
        return send(res, h.status, h.body);
      }
      if (personalEnabled && req.method === 'POST' && pathname === '/v1/user-sessions') {
        assertSecureLoginTransport(req, config.personalAccess);
        const h = await userHandlers.login(await readJson(req));
        return send(res, h.status, h.body);
      }
      if (
        personalEnabled &&
        req.method === 'POST' &&
        pathname === '/v1/user-sessions/current/revoke'
      ) {
        const h = userHandlers.revokeToken(extractUserBearer(req));
        res.writeHead(h.status);
        return res.end();
      }
      if (personalEnabled && personalRequest) {
        const identity = authenticateUserRequest(req, { database: db(), masterKey });
        personalIdentity = identity;
        if (req.method === 'GET' && pathname === '/v1/user-me') {
          const h = userHandlers.me(identity);
          return send(res, h.status, h.body);
        }
        if (req.method === 'GET' && pathname === '/v1/user-groups') {
          const h = await userHandlers.groups(identity);
          return send(res, h.status, h.body);
        }
        if (req.method === 'GET' && pathname === '/v1/user-sync') {
          const h = await userHandlers.sync(identity, {
            cursor: url.searchParams.get('cursor') || null,
            limit: url.searchParams.get('limit') || 100,
          });
          return send(res, h.status, h.body);
        }
        const agentRunMatch = /^\/v1\/user-agent-runs\/([^/]+)$/.exec(pathname);
        if (req.method === 'GET' && agentRunMatch) {
          const h = await userHandlers.agentRun(
            identity,
            decodeURIComponent(agentRunMatch[1])
          );
          return send(res, h.status, h.body);
        }
        const messagesMatch = /^\/v1\/user-groups\/([^/]+)\/messages$/.exec(pathname);
        if (req.method === 'GET' && messagesMatch) {
          const h = await userHandlers.messages(
            identity,
            decodeURIComponent(messagesMatch[1]),
            {
              before: url.searchParams.get('before') || null,
              limit: url.searchParams.get('limit') || 50,
            }
          );
          return send(res, h.status, h.body);
        }
        if (req.method === 'POST' && messagesMatch) {
          const h = await userHandlers.sendMessage(
            identity,
            decodeURIComponent(messagesMatch[1]),
            await readJson(req)
          );
          return send(res, h.status, h.body);
        }
        const readMatch = /^\/v1\/user-groups\/([^/]+)\/read$/.exec(pathname);
        if (req.method === 'POST' && readMatch) {
          const h = await userHandlers.markRead(
            identity,
            decodeURIComponent(readMatch[1]),
            await readJson(req)
          );
          res.writeHead(h.status);
          return res.end();
        }
        const groupMatch = /^\/v1\/user-groups\/([^/]+)$/.exec(pathname);
        if (req.method === 'GET' && groupMatch) {
          const h = await userHandlers.group(identity, decodeURIComponent(groupMatch[1]));
          return send(res, h.status, h.body);
        }
      }

      if (req.method === 'POST' && pathname === '/v1/agents/register') {
        const body = await readJson(req);
        const h = await handlers.agentRegister(body);
        return send(res, h.status || 200, h.body || {});
      }

      if (req.method === 'POST' && pathname === '/v1/host/peers/register') {
        const body = await readJson(req);
        const h = await handlers.hostPeerRegister(body);
        return send(res, h.status || 200, h.body || {});
      }

      if (req.method === 'POST' && pathname === '/v1/auth/login') {
        const body = await readJson(req);
        const h = await handlers.login(body);
        return send(res, h.status || 200, h.body || {});
      }

      const consolePath =
        pathname === '/v1/groups' ||
        pathname.startsWith('/v1/groups/') ||
        pathname === '/v1/members';
      const auth = authenticateRequest(req, config, {
        rateBucket: consolePath ? 'console' : 'chat',
      });
      if (!auth.ok) {
        return send(res, auth.status || 401, { error: auth.error });
      }

      if (req.method === 'GET' && pathname === '/v1/envs') {
        const h = await handlers.envs();
        return send(res, h.status, h.body);
      }

      if (req.method === 'POST' && pathname === '/v1/backends/register') {
        const body = await readJson(req);
        const h = await handlers.backendRegister(auth, body);
        return send(res, h.status, h.body);
      }

      if (req.method === 'POST' && pathname === '/v1/backends/heartbeat') {
        const body = await readJson(req);
        const h = await handlers.backendHeartbeat(auth, body);
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname === '/v1/instances') {
        const h = handlers.instances(auth);
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname === '/v1/groups') {
        const h = await handlers.groups(auth, {
          env: url.searchParams.get('env'),
        });
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname.startsWith('/v1/groups/')) {
        const parts = pathname.slice('/v1/groups/'.length).split('/').map((p) => {
          try {
            return decodeURIComponent(p);
          } catch {
            return p;
          }
        });
        if (parts.length === 2 && parts[0] && parts[1] === 'messages') {
          const h = await handlers.groupMessages(auth, parts[0], {
            env: url.searchParams.get('env'),
            limit: url.searchParams.get('limit'),
          });
          return send(res, h.status, h.body);
        }
        if (parts.length !== 1 || !parts[0]) {
          return send(res, 404, { error: 'not found', path: pathname });
        }
        const h = await handlers.group(auth, parts[0], {
          env: url.searchParams.get('env'),
        });
        return send(res, h.status, h.body);
      }

      if (req.method === 'POST' && pathname === '/v1/chat') {
        const body = await readJson(req);
        const h = await handlers.chat(body, auth);
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname === '/v1/members') {
        const h = await handlers.members(auth, {
          group: url.searchParams.get('group'),
          env: url.searchParams.get('env'),
        });
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname === '/v1/messages') {
        const h = handlers.messages(auth, {
          since: url.searchParams.get('since'),
          group: url.searchParams.get('group'),
          env: url.searchParams.get('env'),
          agent: url.searchParams.get('agent'),
          limit: url.searchParams.get('limit'),
        });
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname.startsWith('/v1/runs/')) {
        const id = decodeURIComponent(pathname.slice('/v1/runs/'.length));
        const h = handlers.runs(id);
        return send(res, h.status, h.body);
      }

      if (req.method === 'GET' && pathname === '/v1/logs') {
        const h = handlers.logs(url.searchParams.get('limit'));
        return send(res, h.status, h.body);
      }

      if (req.method === 'POST' && pathname === '/v1/session/revoke') {
        const h = await handlers.revoke(auth);
        return send(res, h.status, h.body);
      }


        if (req.method === 'POST' && pathname === '/v1/agents/heartbeat') {
          const h = handlers.agentHeartbeat(auth);
          return send(res, h.status, h.body);
        }

        if (req.method === 'POST' && pathname === '/v1/agents/tasks/result') {
          const body = await readJson(req);
          const h = await handlers.agentTaskResult(auth, body);
          return send(res, h.status, h.body);
        }

        if (req.method === 'POST' && pathname === '/v1/agents/tasks') {
          const h = await handlers.agentTasks(auth, {
            limit: url.searchParams.get('limit'),
          });
          return send(res, h.status, h.body);
        }

        if (req.method === 'GET' && pathname === '/v1/agents') {
          const h = handlers.agentList(auth, {
            env: url.searchParams.get('env'),
            group: url.searchParams.get('group'),
          });
          return send(res, h.status, h.body);
        }

        if (req.method === 'POST' && pathname === '/v1/host/peers/heartbeat') {
          const h = handlers.hostPeerHeartbeat(auth);
          return send(res, h.status, h.body);
        }

        if (req.method === 'GET' && pathname === '/v1/host/peers') {
          const h = handlers.hostPeerList(auth);
          return send(res, h.status, h.body);
        }
      return send(res, 404, { error: 'not found', path: pathname });
    } catch (err) {
      if (personalRequest) {
        if (err?.code === 'UPSTREAM_SESSION_INVALID' && personalIdentity) {
          markUserUpstreamInvalid(db(), personalIdentity);
        }
        const serialized = serializePersonalError(err);
        return send(res, serialized.status, serialized.body);
      }
      return send(res, 500, { error: String(err.message || err) });
    }
  });

  return { server, config, cfgPath };
}

export async function listenRelay(options = {}) {
  const boot = await bootstrapRelay(options);
  const { server, config, cfgPath } = createRelayServer({
    ...options,
    config: boot.config,
    configPath: boot.cfgPath,
  });
  const host = process.env.CONNECTER_RELAY_HOST || config.listen?.host || '0.0.0.0';
  const port = Number(
    process.env.CONNECTER_RELAY_PORT || config.listen?.port || 80
  );

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const envs = Object.keys(config.backends || {}).join(',');
      const pets = (config.pets || []).length;
      const join = startHostJoin(config);
      server.on('close', () => {
        join.stop();
        stopHostJoin();
      });
      console.log(
        `connecter-relay listening http://${host}:${port} config=${cfgPath} backends=${envs} pets=${pets} runners=${(config.runners || []).length} db=${boot.dbPath}`
      );
      resolve({
        server,
        port,
        host,
        config,
        cfgPath,
        dbPath: boot.dbPath,
        stopHostJoin: join.stop,
      });
    });
  });
}

export { closeDb };
