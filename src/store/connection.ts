import { isValidRouterEndpoint } from '../utils/validation';

export interface Connection {
  routerIp: string;
  routerUser: string;
  routerPass: string;
  /** Keep the password on this device, or only until the tab closes. */
  rememberPassword: boolean;
}

const isNativeApp = () =>
  !!(globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();

/** The router itself, when it is the one serving the app. */
const defaultAddress = () =>
  globalThis.location?.pathname?.startsWith('/ezwrt/') ? location.host : '192.168.1.1';

/**
 * There is deliberately no default password: a guess gives drive-by login
 * attempts a free first try. The address and username are not secrets.
 */
export const loadConnection = (): Connection => {
  const address = localStorage.getItem('routerIp');
  const saved = localStorage.getItem('routerPass');
  const remember = localStorage.getItem('routerRemember');
  return {
    routerIp: isValidRouterEndpoint(address) ? address! : defaultAddress(),
    routerUser: localStorage.getItem('routerUser') || 'root',
    routerPass: saved || sessionStorage.getItem('routerPass') || '',
    // A phone is personal and the app would be a chore without it. A browser
    // may be anyone's. Passwords saved before there was a choice stay saved.
    rememberPassword: remember ? remember === '1' : !!saved || isNativeApp(),
  };
};

export const forgetPassword = () => {
  localStorage.removeItem('routerPass');
  sessionStorage.removeItem('routerPass');
};

export const saveConnection = ({ routerIp, routerUser, routerPass, rememberPassword }: Connection) => {
  forgetPassword();
  localStorage.setItem('routerIp', routerIp);
  localStorage.setItem('routerUser', routerUser);
  localStorage.setItem('routerRemember', rememberPassword ? '1' : '0');
  (rememberPassword ? localStorage : sessionStorage).setItem('routerPass', routerPass);
};

/**
 * When the app is served by the router itself, stay on the same origin so the
 * request needs no CORS exemption (and survives an https front-end). Not when
 * that would quietly turn a requested https into plain http, or when another
 * port means another server.
 */
export const ubusUrl = (address: string): string => {
  const https = address.startsWith('https://');
  const url = new URL(https ? address : `http://${address}`);
  const page = globalThis.location;
  const sameOrigin = page?.hostname === url.hostname
    && (!url.port || url.port === page.port)
    && (!https || page.protocol === 'https:');
  return sameOrigin ? '/ubus' : `${url.origin}/ubus`;
};
