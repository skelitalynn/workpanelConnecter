import { PersonalApiError } from './errors.js';
import {
  authenticateUserSession,
  invalidateUpstreamSession,
} from './userSessions.js';

export function extractUserBearer(req) {
  const header = String(req?.headers?.authorization || '');
  const match = /^Bearer\s+([^\s]+)$/i.exec(header);
  if (!match) throw new PersonalApiError('SESSION_INVALID');
  return match[1];
}

export function authenticateUserRequest(req, { database, masterKey, now = new Date() }) {
  const connectorToken = extractUserBearer(req);
  return authenticateUserSession({ database, connectorToken, masterKey, now });
}

export function markUserUpstreamInvalid(database, identity) {
  if (!identity?.sessionId || identity.kind !== 'user') {
    throw new PersonalApiError('SESSION_INVALID');
  }
  invalidateUpstreamSession(database, identity.sessionId);
}
