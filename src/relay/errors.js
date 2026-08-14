const DEFINITIONS = Object.freeze({
  BAD_REQUEST: { status: 400, message: 'Request is invalid' },
  SECURE_TRANSPORT_REQUIRED: { status: 400, message: 'Secure login transport is required' },
  INVALID_CREDENTIALS: { status: 401, message: 'Username or password is incorrect' },
  SESSION_INVALID: { status: 401, message: 'Session is invalid or expired' },
  UPSTREAM_SESSION_INVALID: { status: 401, message: 'WorkPanel session is invalid' },
  GROUP_FORBIDDEN: { status: 403, message: 'Group access is forbidden' },
  NOT_FOUND: { status: 404, message: 'Resource was not found' },
  CONFLICT: { status: 409, message: 'Request conflicts with existing state' },
  UPSTREAM_UNAVAILABLE: { status: 502, message: 'WorkPanel is temporarily unavailable' },
  INTERNAL_ERROR: { status: 500, message: 'Internal server error' },
});

export class PersonalApiError extends Error {
  constructor(code, internalMessage, options = {}) {
    const definition = DEFINITIONS[code] || DEFINITIONS.INTERNAL_ERROR;
    super(internalMessage || definition.message, options);
    this.name = 'PersonalApiError';
    this.code = DEFINITIONS[code] ? code : 'INTERNAL_ERROR';
    this.status = definition.status;
  }
}

export function serializePersonalError(error) {
  const code = error instanceof PersonalApiError ? error.code : 'INTERNAL_ERROR';
  const definition = DEFINITIONS[code] || DEFINITIONS.INTERNAL_ERROR;
  return {
    status: definition.status,
    body: {
      error: definition.message,
      code,
    },
  };
}

export function personalError(code, internalMessage, options) {
  return new PersonalApiError(code, internalMessage, options);
}
