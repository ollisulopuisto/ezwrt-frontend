import { isValidUciSection } from '../utils/validation';
import {
  hasStatus,
  LoginError,
  UbusError,
  UnreachableError,
  UserError,
  UBUS_STATUS_METHOD_NOT_FOUND,
  UBUS_STATUS_NO_DATA,
  UBUS_STATUS_NOT_FOUND,
  UBUS_STATUS_OK,
  UBUS_STATUS_PERMISSION_DENIED,
  UBUS_STATUS_UNKNOWN,
} from './errors';

/**
 * Wire format of uhttpd-mod-ubus: every request is a JSON-RPC `call` whose
 * params are [session, object, method, args]. ubus-level results arrive in
 * `result` as [status, payload?]; failures in uhttpd itself (dead session,
 * method missing from the ACL, unknown object) arrive in `error` instead.
 * test/router/ runs the real daemons to keep this honest.
 */
interface UbusResponse<T> {
  id: number;
  result?: [number, T?];
  error?: { code: number; message: string };
}

interface QueuedCall {
  params: [session: string, object: string, method: string, args: object];
  resolve: (reply: UbusResponse<never>) => void;
  reject: (err: unknown) => void;
}

const RPC_OBJECT_NOT_FOUND = -32000;
const RPC_ACCESS_DENIED = -32002;

/** The session rpcd grants to anyone; all it may do is log in. */
const NULL_SESSION = '0'.repeat(32);

const REQUEST_TIMEOUT_MS = 20_000;

const NOT_SET_UP = 'Something answered at this address, but not a router that is set up for EZ-WRT. '
  + 'Check the address, and that the installer has been run on the router.';
const EXPIRED = 'The router session expired while saving. Nothing was changed, so please try again.';

// Matches LuCI's default apply-rollback window.
export const APPLY_TIMEOUT_SECONDS = 90;

/**
 * `unchanged`: the router already had these values, so no timer is running.
 * `unanswered`: the connection dropped, as it does when the change reloads the
 * network it travels over. The router has most likely applied it.
 */
export type ApplyResult = 'rollback' | 'committed' | 'unchanged' | 'unanswered';

/** Login, calls, and changes that undo themselves. Knows nothing of features. */
export class UbusSession {
  private baseUrl = '/ubus';
  private username = '';
  private password = '';
  private connection = 0;
  private sessionId: string | null = null;
  private loginInFlight: Promise<string> | null = null;
  private refusal: LoginError | null = null;
  private queue: QueuedCall[] = [];
  // rpcd keeps staged edits per session, so an apply only sees them if it runs
  // in the session that made them.
  private stagedIn: string | null = null;

  /** Starts over with a router: nothing learned from the last one carries on. */
  connect(url: string, username: string, password: string) {
    // What was meant for the last router must not reach the next one.
    this.connection++;
    this.queue.splice(0).forEach(({ reject }) => reject(new UnreachableError('Connected to another router')));
    this.baseUrl = url;
    this.username = username;
    this.password = password;
    this.sessionId = null;
    this.loginInFlight = null;
    this.refusal = null;
    this.stagedIn = null;
  }

  /**
   * Calls made at the same time travel in one request, which is a lot less work
   * for a small router than one each (LuCI does the same).
   */
  private rpc<T>(...params: QueuedCall['params']): Promise<UbusResponse<T>> {
    return new Promise((resolve, reject) => {
      this.queue.push({ params, resolve, reject });
      if (this.queue.length === 1) setTimeout(() => this.flush());
    });
  }

  private async flush() {
    const calls = this.queue.splice(0);
    if (!calls.length) return;
    const requests = calls.map(({ params }, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'call', params }));
    try {
      const reply = await this.post(requests.length === 1 ? requests[0] : requests);
      const replies = [reply].flat() as (UbusResponse<never> | null)[];
      calls.forEach((call, i) => {
        const own = replies.find((r) => r?.id === i + 1);
        if (own) call.resolve(own);
        else call.reject(new UserError(NOT_SET_UP));
      });
    } catch (err) {
      calls.forEach((call) => call.reject(err));
    }
  }

  private async post(body: object): Promise<unknown> {
    let response: Response, text: string;
    try {
      response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        // Security: the body carries the router password (login) or the session
        // token (every other call). fetch follows redirects by default, and a
        // 307 replays the body at whatever address it names, so an endpoint
        // that redirects could harvest them. There is no legitimate redirect.
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (err) {
      throw new UnreachableError(err);
    }
    try {
      if (response.ok) return JSON.parse(text);
    } catch { /* Not JSON, so not ubus. */ }
    throw new UserError(NOT_SET_UP);
  }

  private async login(): Promise<string> {
    // There is no fallback to a guessed password such as root/admin.
    if (!this.username || !this.password) throw new UserError('Enter the username and password of your router.');

    const { result } = await this.rpc<{ ubus_rpc_session: string }>(
      NULL_SESSION, 'session', 'login', { username: this.username, password: this.password }
    );
    const [code, payload] = result ?? [UBUS_STATUS_UNKNOWN];
    if (code === UBUS_STATUS_OK && payload?.ubus_rpc_session) return payload.ubus_rpc_session;
    throw new LoginError(code);
  }

  /** Several calls start at once; they must share one login, not race. */
  private async openSession(): Promise<string> {
    if (this.sessionId) return this.sessionId;
    // Trying a refused password again on every poll helps nobody, and looks
    // like an attack to the router.
    if (this.refusal) throw this.refusal;
    if (!this.loginInFlight) {
      const attempt = this.login();
      this.loginInFlight = attempt;
      // Unless connect() has moved on to another router in the meantime.
      const settle = (update: () => void) => {
        if (this.loginInFlight !== attempt) return;
        this.loginInFlight = null;
        update();
      };
      attempt.then(
        (session) => settle(() => { this.sessionId = session; }),
        (err) => settle(() => {
          if (err instanceof LoginError && err.code === UBUS_STATUS_PERMISSION_DENIED) this.refusal = err;
        })
      );
    }
    return this.loginInFlight;
  }

  /** One call in one specific session, with no renewal. */
  private async invoke<T>(
    session: string, object: string, method: string, args: object
  ): Promise<{ code: number; payload: T; denied: boolean }> {
    const { result, error } = await this.rpc<T>(session, object, method, args);
    if (error) {
      const denied = error.code === RPC_ACCESS_DENIED;
      const code = denied
        ? UBUS_STATUS_PERMISSION_DENIED
        : error.code === RPC_OBJECT_NOT_FOUND ? UBUS_STATUS_METHOD_NOT_FOUND : UBUS_STATUS_UNKNOWN;
      return { code, payload: undefined as T, denied };
    }
    const [code, payload] = result ?? [UBUS_STATUS_UNKNOWN];
    return { code, payload: payload as T, denied: false };
  }

  async call<T>(object: string, method: string, args: object = {}): Promise<T> {
    const { connection } = this;
    const open = async () => {
      const id = await this.openSession();
      if (connection !== this.connection) throw new UnreachableError('Connected to another router');
      return id;
    };
    let session = await open();
    let reply = await this.invoke<T>(session, object, method, args);

    // uhttpd answers an expired session with "access denied"; renew once before
    // giving up so polling survives session timeouts. A status of 6 is different:
    // the session is fine and the ACL withholds that config, so renewing would
    // only throw away whatever the session has staged.
    if (reply.denied) {
      if (this.sessionId === session) this.sessionId = null;
      session = await open();
      reply = await this.invoke<T>(session, object, method, args);
    }

    if (reply.code !== UBUS_STATUS_OK) throw new UbusError(object, method, reply.code);
    return reply.payload;
  }

  /** Every edit goes through here, so nothing else has to check section names. */
  protected async stage(
    method: 'set' | 'add' | 'delete',
    args: { config: string; section?: string; name?: string; type?: string; values?: object }
  ) {
    const section = args.section ?? args.name;
    if (!isValidUciSection(section)) throw new UserError('Invalid section name in the router settings.');
    await this.call('uci', method, args);
    // The earlier edits stayed behind in the old session; applying now would
    // put half a change on the router.
    if (this.stagedIn && this.stagedIn !== this.sessionId) {
      throw new UserError(EXPIRED);
    }
    this.stagedIn = this.sessionId;
  }

  /** For edits to a section that may not exist. */
  protected async stageIfPresent(...args: Parameters<UbusSession['stage']>): Promise<boolean> {
    try {
      await this.stage(...args);
      return true;
    } catch (err) {
      if (hasStatus(err, UBUS_STATUS_NOT_FOUND)) return false;
      throw err;
    }
  }

  /**
   * uci.set only updates options on an existing section, so a section that
   * EZ-WRT owns has to be created with uci.add first.
   */
  protected async upsert(config: string, section: string, type: string, values: object) {
    if (await this.stageIfPresent('set', { config, section, values })) return;
    await this.stage('add', { config, type, name: section, values });
  }

  /**
   * Abandon whatever the session has staged, by abandoning the session. Needed
   * after a change that failed half-way, and after every rollback: rpcd restores
   * the config but stages the rejected edit again, so reads would still show it
   * and the next change would quietly apply it as well.
   */
  discardStaged() {
    this.sessionId = null;
    this.stagedIn = null;
  }

  /**
   * Apply staged changes with a rollback timer: rpcd commits them, reloads the
   * affected services, and restores the previous config unless confirmChanges()
   * arrives within `timeout` seconds. This is what protects a user who locks
   * themselves out with the very change they just made.
   *
   * Changes must NOT be committed beforehand: rpcd applies what is still staged
   * in the session.
   */
  async applyChanges(configs: string[], timeout = APPLY_TIMEOUT_SECONDS): Promise<ApplyResult> {
    let result: ApplyResult = 'rollback';
    try {
      await this.call('uci', 'apply', { rollback: true, timeout });
    } catch (err) {
      if (err instanceof UnreachableError) {
        result = 'unanswered';
      } else if (hasStatus(err, UBUS_STATUS_NO_DATA)) {
        // "No data" means this session has nothing staged. That is fine when the
        // new values equal the old ones, but not when the edits were staged in a
        // session that has since expired.
        if (this.stagedIn !== this.sessionId) throw new UserError(EXPIRED);
        result = 'unchanged';
      } else if (hasStatus(err, UBUS_STATUS_METHOD_NOT_FOUND)) {
        // rpcd without apply support: commit directly, without the safety net.
        for (const config of configs) await this.commitAndReload(config);
        result = 'committed';
      } else {
        throw err;
      }
    }
    this.stagedIn = null;
    return result;
  }

  /**
   * Keep the applied changes and cancel the rollback timer.
   *
   * rpcd takes this only from the session that applied. That still works after
   * a page reload: while an apply is pending, logging in returns that session.
   */
  async confirmChanges() {
    await this.call('uci', 'confirm');
  }

  /** Restore the previous config immediately instead of waiting out the timer. */
  async rollbackChanges() {
    await this.call('uci', 'rollback');
  }

  /**
   * Fallback for routers whose rpcd has no uci.apply. Committing writes
   * /etc/config but changes nothing until the owning service reloads, which
   * procd does on a config.change event.
   */
  private async commitAndReload(config: string) {
    await this.call('uci', 'commit', { config });
    try {
      await this.call('service', 'event', { type: 'config.change', data: { package: config } });
    } catch (err) {
      if (!(err instanceof UbusError)) throw err;
      throw new UserError(
        `Saved, but the router did not reload its ${config} settings. Restart it, or run the EZ-WRT installer again.`
      );
    }
  }
}
