import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const AAD = Buffer.from('workconnector:user-session:v1', 'utf8');

function secretError(message = 'Stored session secret is invalid') {
  const error = new Error(message);
  error.code = 'SESSION_SECRET_INVALID';
  return error;
}

export function loadSessionMasterKey(envName, environment = process.env) {
  const encoded = environment?.[envName];
  if (!encoded) {
    throw secretError(`Session master key ${envName} must be configured as a 32-byte base64 value`);
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) {
    throw secretError('Session master key must decode to exactly 32-byte');
  }
  return key;
}

export function encryptUpstreamToken(token, masterKey) {
  if (typeof token !== 'string' || token.length === 0 || !Buffer.isBuffer(masterKey)) {
    throw secretError();
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, masterKey, nonce);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString('base64'),
    nonce: nonce.toString('base64'),
    tag: tag.toString('base64'),
  };
}

export function decryptUpstreamToken(encrypted, masterKey) {
  try {
    if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) throw new Error('bad key');
    const ciphertext = Buffer.from(encrypted?.ciphertext || '', 'base64');
    const nonce = Buffer.from(encrypted?.nonce || '', 'base64');
    const tag = Buffer.from(encrypted?.tag || '', 'base64');
    if (!ciphertext.length || nonce.length !== 12 || tag.length !== 16) {
      throw new Error('bad envelope');
    }
    const decipher = crypto.createDecipheriv(ALGORITHM, masterKey, nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw secretError();
  }
}
