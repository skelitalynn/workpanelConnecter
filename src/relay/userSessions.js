import crypto from 'node:crypto';
import { decryptUpstreamToken, encryptUpstreamToken } from './sessionCrypto.js';
import { PersonalApiError } from './errors.js';

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashConnectorToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

export function createUserSession({
  database,
  identity,
  deviceId,
  masterKey,
  now = new Date(),
  ttlMs = DEFAULT_TTL_MS,
  connectorToken = crypto.randomBytes(32).toString('base64url'),
}) {
  if (!database || !identity?.wpUserId || !identity?.upstreamToken || !deviceId) {
    throw new PersonalApiError('BAD_REQUEST', 'Incomplete session identity');
  }
  if (!['8080', '8081'].includes(identity.environmentId)) {
    throw new PersonalApiError('BAD_REQUEST', 'Unknown environment');
  }

  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  const userId = `wpusr_${crypto.randomUUID()}`;
  const sessionId = `usess_${crypto.randomUUID()}`;
  const encrypted = encryptUpstreamToken(identity.upstreamToken, masterKey);

  database.exec('BEGIN IMMEDIATE');
  try {
    database
      .prepare(
        `INSERT INTO workpanel_users
         (id, environment_id, wp_user_id, username, display_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(environment_id, wp_user_id) DO UPDATE SET
           username = excluded.username,
           display_name = excluded.display_name,
           updated_at = excluded.updated_at`
      )
      .run(
        userId,
        identity.environmentId,
        String(identity.wpUserId),
        String(identity.username || identity.wpUserId),
        identity.displayName || null,
        createdAt,
        createdAt
      );
    const user = database
      .prepare('SELECT id FROM workpanel_users WHERE environment_id = ? AND wp_user_id = ?')
      .get(identity.environmentId, String(identity.wpUserId));
    database
      .prepare(
        `INSERT INTO user_sessions
         (id, user_id, device_id, environment_id, connector_token_hash,
          upstream_token_ciphertext, upstream_token_nonce, upstream_token_tag,
          status, expires_at, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
      .run(
        sessionId,
        user.id,
        String(deviceId),
        identity.environmentId,
        hashConnectorToken(connectorToken),
        encrypted.ciphertext,
        encrypted.nonce,
        encrypted.tag,
        expiresAt,
        createdAt,
        createdAt
      );
    database.exec('COMMIT');
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // Keep the original failure.
    }
    throw error;
  }

  return {
    id: sessionId,
    connectorToken,
    environmentId: identity.environmentId,
    expiresAt,
    user: {
      id: String(identity.wpUserId),
      username: String(identity.username || identity.wpUserId),
      displayName: identity.displayName || identity.username || identity.wpUserId,
    },
  };
}

export function authenticateUserSession({ database, connectorToken, masterKey, now = new Date() }) {
  if (!connectorToken) throw new PersonalApiError('SESSION_INVALID');
  const row = database
    .prepare(
      `SELECT s.*, u.wp_user_id, u.username, u.display_name
       FROM user_sessions s
       JOIN workpanel_users u ON u.id = s.user_id
       WHERE s.connector_token_hash = ?`
    )
    .get(hashConnectorToken(connectorToken));
  if (!row || row.status !== 'active') throw new PersonalApiError('SESSION_INVALID');
  if (Date.parse(row.expires_at) <= now.getTime()) {
    database.prepare("UPDATE user_sessions SET status = 'expired' WHERE id = ?").run(row.id);
    throw new PersonalApiError('SESSION_INVALID');
  }

  let upstreamToken;
  try {
    upstreamToken = decryptUpstreamToken(
      {
        ciphertext: row.upstream_token_ciphertext,
        nonce: row.upstream_token_nonce,
        tag: row.upstream_token_tag,
      },
      masterKey
    );
  } catch {
    database
      .prepare("UPDATE user_sessions SET status = 'upstream_invalid' WHERE id = ?")
      .run(row.id);
    throw new PersonalApiError('UPSTREAM_SESSION_INVALID');
  }
  database
    .prepare('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?')
    .run(now.toISOString(), row.id);
  return {
    kind: 'user',
    sessionId: row.id,
    environmentId: row.environment_id,
    wpUserId: row.wp_user_id,
    username: row.username,
    displayName: row.display_name || row.username,
    deviceId: row.device_id,
    upstreamToken,
    expiresAt: row.expires_at,
  };
}

export function revokeUserSession(database, sessionId, now = new Date()) {
  database
    .prepare(
      `UPDATE user_sessions
       SET status = 'revoked', revoked_at = ?
       WHERE id = ? AND status = 'active'`
    )
    .run(now.toISOString(), sessionId);
}

export function revokeUserSessionByToken(database, connectorToken, now = new Date()) {
  if (!connectorToken) throw new PersonalApiError('SESSION_INVALID');
  database
    .prepare(
      `UPDATE user_sessions
       SET status = 'revoked', revoked_at = COALESCE(revoked_at, ?)
       WHERE connector_token_hash = ? AND status = 'active'`
    )
    .run(now.toISOString(), hashConnectorToken(connectorToken));
}

export function cleanupUserSessions(
  database,
  now = new Date(),
  terminalRetentionMs = 30 * 24 * 60 * 60 * 1000
) {
  const nowIso = now.toISOString();
  const expired = database
    .prepare("UPDATE user_sessions SET status = 'expired' WHERE status = 'active' AND expires_at <= ?")
    .run(nowIso).changes;
  const cutoff = new Date(now.getTime() - terminalRetentionMs).toISOString();
  const removed = database
    .prepare(
      `DELETE FROM user_sessions
       WHERE status != 'active'
         AND COALESCE(revoked_at, expires_at, last_seen_at, created_at) <= ?`
    )
    .run(cutoff).changes;
  return { expired, removed };
}

export function invalidateUpstreamSession(database, sessionId) {
  database
    .prepare("UPDATE user_sessions SET status = 'upstream_invalid' WHERE id = ?")
    .run(sessionId);
}
