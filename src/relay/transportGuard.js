import { PersonalApiError } from './errors.js';

function isLoopback(address) {
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

export function assertSecureLoginTransport(req, config = {}) {
  const allowInsecure =
    config.allowInsecureLoginForTests === true ||
    config.personalAccess?.allowInsecureLoginForTests === true;
  if (allowInsecure) return;

  const remoteAddress = req?.socket?.remoteAddress;
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!isLoopback(remoteAddress) || forwardedProto !== 'https') {
    throw new PersonalApiError('SECURE_TRANSPORT_REQUIRED');
  }
}
