// Subset of the ubus status codes we act on.
export const UBUS_STATUS_OK = 0;
export const UBUS_STATUS_METHOD_NOT_FOUND = 3;
export const UBUS_STATUS_NOT_FOUND = 4;
export const UBUS_STATUS_NO_DATA = 5;
export const UBUS_STATUS_PERMISSION_DENIED = 6;
export const UBUS_STATUS_UNKNOWN = 9;

const STATUS_TEXT: Record<number, string> = {
  1: 'invalid command',
  2: 'invalid argument',
  3: 'method not found',
  4: 'not found',
  5: 'no data',
  6: 'permission denied',
  7: 'timeout',
  8: 'not supported',
  9: 'unknown error',
  10: 'connection failed',
};

const statusText = (code: number) => STATUS_TEXT[code] || `code ${code}`;

/** The router answered, and refused. */
export class UbusError extends Error {
  code: number;

  constructor(object: string, method: string, code: number) {
    super(`RPC error: ${object}.${method} (${statusText(code)})`);
    this.name = 'UbusError';
    this.code = code;
  }
}

export class LoginError extends Error {
  code: number;

  constructor(code: number) {
    super(`Login failed (${statusText(code)})`);
    this.name = 'LoginError';
    this.code = code;
  }
}

/** No answer. The request may or may not have reached the router. */
export class UnreachableError extends Error {
  constructor(cause: unknown) {
    super('No answer from the router', { cause });
    this.name = 'UnreachableError';
  }
}

/** Something the user can fix; the message is written for them. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

export const hasStatus = (err: unknown, code: number): err is UbusError =>
  err instanceof UbusError && err.code === code;

/**
 * What to show for a failure. The text of any other error names router objects,
 * methods and codes, which does not help the user and does not belong in a
 * screenshot.
 */
export const errorMessage = (err: unknown): string => {
  if (err instanceof UserError) return err.message;
  if (err instanceof LoginError) {
    return err.code === UBUS_STATUS_PERMISSION_DENIED
      ? 'The router did not accept that username and password.'
      : 'The router could not log you in right now. Try again in a moment.';
  }
  if (err instanceof UbusError) {
    return `The router rejected the request (${statusText(err.code)}). Try again or restore the previous settings.`;
  }
  // fetch() uses redirect: 'error', so an HTTP-to-HTTPS redirect also lands here.
  return 'Could not reach the router. Check the connection and try again. If the router redirects HTTP to HTTPS, enter an https:// address.';
};
