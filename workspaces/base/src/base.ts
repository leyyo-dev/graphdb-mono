import {
  BaseError,
  config,
  type ConnectionDirection,
  connections,
  DeveloperError,
  logger,
  sourceHookTool,
  type HookSet,
  sourceSettings,
  timeLimits,
  type SourceSettings,
  transportPolicy,
  type TransportInsecure,
  type TransportTls,
} from '@leyyo/core';
import { GraphConflictError } from './graph-conflict.error.ts';
import { GraphConstraintError } from './graph-constraint.error.ts';
import { GraphDatabaseError } from './graph-database.error.ts';
import { GraphUnavailableError } from './graph-unavailable.error.ts';
import { GraphdbConfig } from './config/graphdb.config.ts';
import type { GraphdbConnectionScope } from './graphdb-connection-scope.ts';
import { graphdbHooks, type GraphdbHook } from './hooks.ts';
import { graphHttp } from './http.ts';
import { graphdbMetrics, type GraphOperation } from './metrics.ts';
import type { GraphAuthenticationError } from './graph-authentication.error.ts';
import { GraphTimeoutError } from './graph-timeout.error.ts';
import type { GraphQuotaError } from './graph-quota.error.ts';
import type { GraphQueryError } from './graph-query.error.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('GraphdbBase'));

/** One of the error classes of the package; a driver maps the errors of its library to them. */
export type GraphErrorClass =
  | typeof GraphUnavailableError
  | typeof GraphAuthenticationError
  | typeof GraphTimeoutError
  | typeof GraphQuotaError
  | typeof GraphConstraintError
  | typeof GraphConflictError
  | typeof GraphQueryError
  | typeof GraphDatabaseError;

/**
 * The parameters of a query, by name, written in the query as the database writes them: `$name`
 * (Cypher, DQL), `@name` (AQL), `:name` (ArcadeDB SQL), a binding (Gremlin).
 */
export type GraphParams = Readonly<Record<string, unknown>>;

/** What `execute` gives back, the same for every driver. */
export interface GraphResult<R = Record<string, unknown>> {
  /** The rows of the answer; what a row is depends on the driver (see its README). */
  readonly rows: R[];
}

/** What runs queries: a connection, or a transaction of one. */
export interface GraphExecutor {
  /**
   * Runs one query in the database's own language with its parameters.
   * @throws {GraphUnavailableError} and the other error classes, mapped from the library's error.
   */
  execute<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
  ): Promise<GraphResult<R>>;
  /**
   * The rows of a query as they come, for an answer too large to hold at once: the driver reads
   * them from the server in batches of `streamBatchRows` and asks for the next batch only when the
   * loop wants more. Breaking off the loop (or an error in it) ends the query and gives its session
   * or cursor back. Nothing runs before the first row is asked for. A driver whose database answers
   * whole reads it whole and gives its rows one by one (see its README).
   * @throws {GraphUnavailableError} and the other error classes, while reading too.
   */
  stream<R = Record<string, unknown>>(query: string, params?: GraphParams): AsyncIterable<R>;
}

/** A transaction: its queries are committed together, or rolled back together. */
export type GraphTransaction = GraphExecutor;

/** Options of `transaction`. */
export interface GraphTransactionOptions {
  /**
   * The collections the transaction writes (ArangoDB declares them when it begins one); the other
   * drivers need none.
   */
  readonly write?: readonly string[];
  /** The collections it only reads (ArangoDB); others are read implicitly. */
  readonly read?: readonly string[];
}

/**
 * A transaction as a driver runs it.
 * @internal
 */
export interface GraphNativeTransaction {
  /** Runs one query in the transaction and gives its rows. */
  run<R>(query: string, params?: GraphParams): Promise<R[]>;
  /**
   * The rows of a query of the transaction as they come, in batches of `streamBatchRowsOf(...)`;
   * read whole through `run` without it.
   */
  stream?<R>(query: string, params?: GraphParams): AsyncIterable<R>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** The name of a graph connection created without one. */
export const GRAPHDB_DEFAULT_NAME = 'main';

/**
 * The default of `queryTimeoutMs`: 5 minutes, a ceiling that only stops a query from waiting
 * forever (dsr.10.3); a longer one gives its own, `0` turns it off.
 */
export const GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS = 300_000;

/**
 * The default of `streamBatchRows`: a stream reads 1000 rows from the server at a time (the default
 * fetch size of neo4j-driver and the default batch size of an ArangoDB cursor).
 */
export const GRAPHDB_DEFAULT_STREAM_BATCH_ROWS = 1000;

/** The most rows of a batch of a stream (`streamBatchRows`). */
const MAX_STREAM_BATCH_ROWS = 1_000_000;

/**
 * The default of `streamIdleTimeoutMs`: a stream whose reader takes no row for a minute ends and
 * gives its session back (the same default as a stream of leyyo/sql-mono).
 */
export const GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;

/** The options of a stream, read from the options of every driver and of the memory graph. */
export interface GraphdbStreamOptions {
  /**
   * How many rows a stream reads from the server at a time, so at most that many wait in memory:
   * `GRAPHDB_DEFAULT_STREAM_BATCH_ROWS` (1000) when missing; `0` leaves it to the library.
   */
  readonly streamBatchRows?: number | undefined;
  /**
   * How long a stream waits for its reader to take the next row, in milliseconds, before it ends
   * and gives its session back; the reader's next read is then a `GraphTimeoutError`.
   * `GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS` (60 seconds) when missing, `0` turns it off.
   */
  readonly streamIdleTimeoutMs?: number | undefined;
}

/**
 * Where a connection takes its settings from, given by its setup: the options themselves, or the
 * config section to read them from at bootstrap (`SourceSettings` of `@leyyo/core`).
 */
export type GraphdbSettings<O extends object, C extends object> = SourceSettings<O, C>;

/**
 * When a graph connection opens and how long its client lives; the options of every driver and of
 * the memory graph extend it.
 */
export interface GraphdbOpenOptions extends GraphdbStreamOptions {
  /**
   * Whether the connection opens at start. Off by default (on for the memory graph): a graph
   * database only takes the application's calls, so it opens on its first call (a query, a
   * transaction, a record, a ping), where the driver loads its library and makes its client, and a
   * wrong secret shows there. Its config is still read and checked at start. `GRAPHDB_EAGER` wins
   * over it.
   */
  readonly eager?: boolean | undefined;
  /**
   * How long the client of the connection lives: `process` (default), one client for the process;
   * `request`, one client per request, only on a driver that runs per request
   * (`connectionScopes`), else a developer error (`leyyo.graphdb.unsupported-scope`). Given in code
   * only: no driver config reads it, as it follows the runtime, not the deployment.
   * It never opens at start: with `eager: true` or `GRAPHDB_EAGER=true` the request scope is a
   * developer error (`leyyo.graphdb.eager-request`).
   */
  readonly connectionScope?: GraphdbConnectionScope | undefined;
}

/**
 * What only the packages of leyyo use of a connection (`nam.1.6`).
 * @internal
 */
export interface GraphdbBaseLeyyo<O> {
  /** The options of the connection, read from its config on the first call (after the load). */
  options(): O;
  /** What `.native(...)` gave the driver; `undefined` without it. */
  readonly library: unknown;
  /**
   * Whether the connection opens at start: `GRAPHDB_EAGER`, else its own `eager`, else the
   * driver's `defaultEager`. Reads its options (after the config load).
   */
  isEager(): boolean;
}

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The longest time `setTimeout` waits (about 24.8 days); a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** The scopes of a driver that opens one client for the process. */
const PROCESS_SCOPE: readonly GraphdbConnectionScope[] = Object.freeze(['process']);

/**
 * A named connection to a graph database. Drivers extend it; it opens on its first call (at
 * bootstrap when it is eager) and the lifecycle closes it at shutdown.
 */
export abstract class GraphdbBase<N = unknown, O extends object = object, C extends object = O> {
  /**
   * The setup of the connection `main`, configured: `{Driver}.configure({ ... })`. The steps after
   * it (`.native(...)`, `.hook(...)`) chain; `.attach()` is optional: it builds the connection there
   * and returns it, else the connection is built when the application starts.
   */
  static configure<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    value: Parameters<S['configure']>[0],
  ): S {
    return this.create().configure(value);
  }

  /** The setup of a connection with a name, configured next: `{Driver}.named('reports').configure({ ... })`. */
  static named<S extends { configure(value: never): S }>(
    this: { create(name?: string): S },
    name: string,
  ): Pick<S, 'configure'> {
    const setup = this.create(name);
    return { configure: (value) => setup.configure(value) };
  }

  /**
   * What the driver does with its server: `outbound` for a graph database (it only takes the
   * application's calls; nothing inbound is mounted on it). Read by `GraphHost` to decide when the
   * connection opens (`connections.start` of `@leyyo/core`).
   */
  static direction: ConnectionDirection = 'outbound';

  /**
   * Whether a connection of the driver opens at start when neither its own `eager` (option or key)
   * nor `GRAPHDB_EAGER` says: off, so it opens on its first call. The memory graph says `true`: it
   * loads no library and opens nothing real, so its `native` reads right after the start;
   * `eager: false` still makes it open on its first call.
   */
  static defaultEager = false;

  /** The name of the connection, unique among the graph connections of the process. */
  readonly name: string;
  /** The driver, e.g. `neo4j`. */
  readonly tech: string;
  /** The client whose store of records is prepared. */
  private _recordsReady: N | undefined;
  private readonly _graphdbSettings: GraphdbSettings<O, C>;
  private readonly _graphdbLibrary: unknown;
  private readonly _graphdbOwnHooks: HookSet<GraphdbHook> | undefined;
  private _graphdbResolved: O | undefined;
  private _graphdbLeyyo: GraphdbBaseLeyyo<O> | undefined;
  private _native: N | undefined;
  private _graphdbOpenedAt = 0;
  /** The open in flight, so a second `connect` shares it and `close` waits for it. */
  private _connecting: Promise<void> | undefined;
  private _openAbort: AbortController | undefined;
  private _closing: Promise<void> | undefined;
  private _shutting: Promise<void> | undefined;

  /**
   * Takes the driver, the name, where the settings come from, what `.native(...)` gave and the
   * connection's own hooks (`.hook(...)` of its setup). Options given in code are checked here; a
   * config when it is read.
   * @throws {DeveloperError} `leyyo.graphdb.invalid-name`, `leyyo.graphdb.unsupported-scope`,
   * `leyyo.graphdb.eager-request`.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    settings: GraphdbSettings<O, C>,
    library?: unknown,
    hooks?: HookSet<GraphdbHook>,
  ) {
    const given = name ?? GRAPHDB_DEFAULT_NAME;
    if (!NAME.test(given)) {
      throw new DeveloperError(
        'leyyo.graphdb.invalid-name',
        'A graph connection name is kebab-case',
        {
          name: given,
          hint: 'A connection name is a lookup key (graphs.get(name)), a config prefix part and a metric label; kebab-case keeps it one form everywhere.',
          fix: `Give the setup a kebab-case name: ${this.constructor.name}.named('social').configure({ ... }), or ${this.constructor.name}.configure({ ... }) for main.`,
        },
      );
    }
    this.tech = tech;
    this.name = given;
    this._graphdbSettings = settings;
    this._graphdbLibrary = library;
    this._graphdbOwnHooks = hooks;
    if ('options' in settings) {
      this._checkScope(settings.options);
    }
  }

  /**
   * The view of the connection for the packages of leyyo.
   * @internal
   */
  get $leyyo(): GraphdbBaseLeyyo<O> {
    this._graphdbLeyyo ??= {
      options: () => this.resolved(),
      library: this._graphdbLibrary,
      isEager: () =>
        !this._isPerRequest(this._areaSettings()?.eager) &&
        (this._areaSettings()?.eager ??
          ((this.resolved() as GraphdbOpenOptions).eager ??
            (this.constructor as { defaultEager?: boolean }).defaultEager) === true),
    };
    return this._graphdbLeyyo;
  }

  /** What the driver does with its server: the `static direction` of its class. */
  get direction(): ConnectionDirection {
    return (this.constructor as { direction?: ConnectionDirection }).direction ?? 'outbound';
  }

  /**
   * The time limit of a query: `queryTimeoutMs` of the options, `GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS`
   * when missing, `undefined` when `0` turns it off.
   */
  protected queryTimeoutOf(options: {
    readonly queryTimeoutMs?: number | undefined;
  }): number | undefined {
    const timeoutMs = options.queryTimeoutMs ?? GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS;
    return timeoutMs > 0 ? timeoutMs : undefined;
  }

  /**
   * How long the client waits for a query whose server stops it after `timeoutMs`: the time limit
   * and a grace (5 % of it, at least 1 second) for the server's own timeout to come back first, so
   * the client gives up only on a server that no longer answers; at most the longest timer of Node.
   * A driver whose server checks its time limits only now and then gives a longer `minGraceMs`.
   */
  protected clientTimeoutOf(timeoutMs: number, minGraceMs = 1000): number {
    return Math.min(MAX_TIMER_MS, timeoutMs + Math.max(minGraceMs, Math.ceil(timeoutMs * 0.05)));
  }

  /**
   * The user and the password a driver logs in with; `undefined` without a user. An empty password
   * is one only when it was given on purpose, as an option in code: some servers have users without
   * one (`root` of a new ArangoDB, `CREATE USER` of Memgraph).
   * @throws {DeveloperError} `leyyo.graphdb.missing-password` for a user without a password.
   */
  protected loginOf(options: {
    readonly user?: string | undefined;
    readonly password?: string | undefined;
  }): { readonly user: string; readonly password: string } | undefined {
    const { user, password } = options;
    if (user === undefined) {
      return undefined;
    }
    if (password === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.missing-password',
        'A graph connection with a user needs its password',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'Without one the driver would send an empty password, which the server answers as a wrong one, or takes for a user that has none.',
          fix: `Set password (GRAPHDB_${this.tech.toUpperCase()}_PASSWORD) next to user, or leave user out. Where the server has users with an empty password, give password: '' in the options in code; an empty variable counts as missing.`,
        },
      );
    }
    return { user, password };
  }

  /**
   * The options, resolved once: those given in code, or the values of the config, read after the
   * config is loaded. Drivers read them when they open. The time limits are checked here.
   * @throws {ConfigLoadError}, {DeveloperError} `leyyo.core.config.wrong-config`,
   * `leyyo.graphdb.invalid-option`, `leyyo.graphdb.unsupported-scope`,
   * `leyyo.graphdb.eager-request`.
   */
  protected resolved(): O {
    if (this._graphdbResolved === undefined) {
      const read = sourceSettings.read(this._graphdbSettings, { area: 'graphdb', name: this.name });
      const options = 'options' in read ? read.options : this.toOptions(read.config);
      const limits = options as {
        readonly queryTimeoutMs?: unknown;
        readonly connectTimeoutMs?: unknown;
        readonly streamBatchRows?: unknown;
        readonly streamIdleTimeoutMs?: unknown;
      };
      this.checkLimitOption('queryTimeoutMs', limits.queryTimeoutMs);
      this.checkLimitOption('connectTimeoutMs', limits.connectTimeoutMs);
      this.checkLimitOption('streamBatchRows', limits.streamBatchRows, MAX_STREAM_BATCH_ROWS);
      this.checkLimitOption('streamIdleTimeoutMs', limits.streamIdleTimeoutMs);
      if (!('options' in read)) {
        // Options in code were checked at attach; a driver may turn the config's values.
        this._checkScope(options);
      }
      this._graphdbResolved = options;
    }
    return this._graphdbResolved;
  }

  /**
   * Refuses a `connectionScope` the driver does not run, and `eager: true` with the request scope.
   * @throws {DeveloperError} `leyyo.graphdb.unsupported-scope`, `leyyo.graphdb.eager-request`.
   */
  private _checkScope(options: O): void {
    const scope = this._scopeOf(options);
    if (this.connectionScopes.includes(scope)) {
      if (scope === 'request' && (options as { readonly eager?: boolean }).eager === true) {
        this._refuseEagerRequest('eager: true');
      }
      return;
    }
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.graphdb.unsupported-scope',
      `${driver} (${this.name}) does not run with the connection scope ${scope}`,
      {
        connection: this.name,
        driver: this.tech,
        scope,
        scopes: [...this.connectionScopes],
        hint: 'A client per request is for runtimes that forbid reusing a socket across requests (Cloudflare Workers); the drivers of Node.js open one client for the process.',
        fix: `Leave connectionScope out of the options of ${driver} (process), or use a driver that runs per request.`,
      },
    );
  }

  /** The `connectionScope` of the options; `process` without it. */
  private _scopeOf(options: O): GraphdbConnectionScope {
    return (options as GraphdbOpenOptions).connectionScope ?? 'process';
  }

  /**
   * Whether the connection has the request scope, so nothing opens it at start: its client opens
   * per request.
   * @throws {DeveloperError} `leyyo.graphdb.eager-request` when `GRAPHDB_EAGER` (`area`) turns it
   * on.
   */
  private _isPerRequest(area: boolean | undefined): boolean {
    if (this._scopeOf(this.resolved()) !== 'request') {
      return false;
    }
    if (area === true) {
      this._refuseEagerRequest('GRAPHDB_EAGER=true');
    }
    return true;
  }

  /**
   * Refuses to open a connection with the request scope at start.
   * @throws {DeveloperError} `leyyo.graphdb.eager-request`.
   */
  private _refuseEagerRequest(given: string): never {
    const driver = this.constructor.name;
    throw new DeveloperError(
      'leyyo.graphdb.eager-request',
      `${driver} (${this.name}) opens a client per request and cannot open at start (${given})`,
      {
        connection: this.name,
        driver: this.tech,
        given,
        hint: 'With connectionScope request the client opens for each request and closes after it; at start there is no request, so the connection cannot be eager.',
        fix: `Leave eager out of the options of the "${this.name}" connection (or set it false) and unset GRAPHDB_EAGER and GRAPHDB_<DRIVER>_EAGER, or use connectionScope process.`,
      },
    );
  }

  /**
   * Checks a limit of the options: missing, or a whole number from `0` (no limit) to `max`
   * (2147483647 by default, the longest timer of Node: a longer one fires at once). A driver checks
   * its own limits with it when it opens.
   * @throws {DeveloperError} `leyyo.graphdb.invalid-option`.
   */
  protected checkLimitOption(field: string, value: unknown, max: number = MAX_TIMER_MS): void {
    if (
      value === undefined ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max)
    ) {
      return;
    }
    throw new DeveloperError(
      'leyyo.graphdb.invalid-option',
      'A limit of a graph connection is a whole number from 0 to its maximum',
      {
        connection: this.name,
        driver: this.tech,
        field,
        value: typeof value === 'number' ? String(value) : typeof value,
        max,
        hint: 'A limit is a whole number (of milliseconds, or of rows for streamBatchRows); 0 turns it off. A negative, a fraction, NaN or Infinity cannot be honoured, and a time above 2147483647 ms would fire at once in Node.',
        fix: `Give ${field} a whole number from 0 to ${String(max)} in the options or the config, or leave it out for the default.`,
      },
    );
  }

  /**
   * Warns that the options win over what `.native(...)` gave for the same settings.
   * @param native the library's options given to `.native(...)`.
   * @param leyyo the library's options made from the options; only set ones count.
   */
  protected warnOverridden(native: object, leyyo: object): void {
    const given = native as Readonly<Record<string, unknown>>;
    const overridden = Object.entries(leyyo)
      .filter(([k, v]) => v !== undefined && given[k] !== undefined)
      .map(([k]) => k);
    if (overridden.length > 0) {
      log.warn('Options of .native(...) are overridden by the options', {
        database: this.name,
        driver: this.tech,
        options: overridden,
      });
    }
  }

  /** Warns that the driver's library has no pool and no connect timeout to take them. */
  protected warnPoolUnused(options: { pool?: unknown; connectTimeoutMs?: unknown }): void {
    if (options.pool !== undefined || options.connectTimeoutMs !== undefined) {
      log.warn('This driver does not use pool and connectTimeoutMs of the options', {
        database: this.name,
        driver: this.tech,
      });
    }
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660), under the
   * driver's `tech`: off loopback it goes with TLS and the certificate verified unless the options
   * have `insecure: { reason }` (`<PREFIX>_INSECURE_REASON`). A driver calls it with options given
   * in code at attach and with a config's in `toOptions`, after its defaults and `.native(...)`.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected checkTransport(
    options: { readonly url: string; readonly insecure?: TransportInsecure | undefined },
    report: {
      readonly tls: TransportTls;
      readonly hasCredentials: boolean;
      readonly setting: string;
    },
  ): void {
    transportPolicy.check({
      kind: this.tech,
      name: this.name,
      address: options.url,
      tls: report.tls,
      hasCredentials: report.hasCredentials,
      insecure: options.insecure,
      setting: report.setting,
    });
  }

  /**
   * The options of a config: the config itself by default, since the config class implements the
   * options interface (`C` = `O`). A driver whose config differs (`dsr.3.5`) turns it here.
   */
  protected toOptions(values: C): O {
    return values as unknown as O;
  }

  /**
   * The client of the driver's library, for what Leyyo does not offer. With `connectionScope`
   * `process` it is one object for the process; with `request` it may be the client of the
   * current request only: read it where it is used, never keep it in a field or across requests
   * (Workers refuse a socket of another request).
   * @throws {DeveloperError} `leyyo.graphdb.not-open` before `connect`.
   */
  get native(): N {
    if (this._native === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.not-open',
        'The native client exists once the connection is open',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'The client of the library is created when the connection opens: on its first call, or at bootstrap (GraphHost) for an eager one; before that there is none.',
          fix: `Await connect() of the "${this.name}" connection before reading native, read it after a call, or open it at start with .configure({ eager: true }) (GRAPHDB_<DRIVER>_EAGER=true, GRAPHDB_EAGER=true).`,
        },
      );
    }
    return this._native;
  }

  /**
   * Puts `next` in the place of `old`, a client the driver gave up on (a socket that stopped
   * answering); later operations use `next`. Does nothing, and answers `false`, when `old` is no
   * longer the client (closed or replaced meanwhile); the driver closes `next` then.
   */
  protected replaceNative(old: N, next: N): boolean {
    if (this._native !== old) {
      return false;
    }
    this._native = next;
    return true;
  }

  /**
   * How long the client of the connection lives: `process` (default), one client opened once and
   * shared by every call until shutdown, so `native` is the same object for every call; `request`,
   * one client per request (an edge driver), so `native` belongs to the request that reads it and
   * is never kept beyond it. Read from the options, so after the config is loaded for a config
   * source.
   */
  get connectionScope(): GraphdbConnectionScope {
    return this._scopeOf(this.resolved());
  }

  /**
   * The connection scopes the driver runs: `process` only; a driver that opens a client per
   * request adds `request`. Asked while the connection is built, so a getter, never a field.
   */
  protected get connectionScopes(): readonly GraphdbConnectionScope[] {
    return PROCESS_SCOPE;
  }

  /** Whether the connection is open. */
  get isConnected(): boolean {
    return this._native !== undefined;
  }

  /**
   * Opens the connection: `GraphHost` calls it at bootstrap for an eager connection, else its first
   * call does, after the config is loaded. Does nothing when it is open; a second call while one is in flight shares it. Opening takes at most
   * the query ceiling (`queryTimeoutMs`, 5 minutes by default, `0` turns it off), since it ends with
   * a check of the database; a client that opens later is closed. Once open, the hooks are told
   * (`opened`): the connection's own, else those of `graphs.hook(...)` and `sourceHooks`.
   * @throws {GraphUnavailableError}, {GraphTimeoutError} and the other error classes, mapped from
   * the library's error.
   * @param signal aborts the open (the deadline of a shared first open, `CONNECTIONS_OPEN_TIMEOUT_MS`
   * of `@leyyo/core`): it fails at once, so the next call opens again, and a client that opens
   * anyway is closed.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this._closing !== undefined || this._shutting !== undefined) {
      throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' });
    }
    if (this._native !== undefined) {
      return;
    }
    if (this._connecting !== undefined) {
      return this._connecting;
    }
    // A missing or wrong config is the config's error, never one of the database.
    this.resolved();
    if (signal?.aborted === true) {
      throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' });
    }
    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    signal?.addEventListener('abort', abort, { once: true });
    this._openAbort = controller;
    const connecting = this._open(controller.signal);
    this._connecting = connecting;
    try {
      await connecting;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (this._connecting === connecting) {
        this._connecting = undefined;
        this._openAbort = undefined;
      }
    }
  }

  /** Opens the client within its ceiling, then tells the hooks; `connect` keeps it in flight. */
  private async _open(signal: AbortSignal): Promise<void> {
    await this._measureOperation('connect', async () => {
      try {
        this._native = await this._openWithin(signal);
      } catch (e) {
        throw this.mapError(e, 'connect');
      }
    });
    this._graphdbOpenedAt = Date.now();
    sourceHookTool.opened(graphdbHooks, {
      area: 'graphdb',
      tech: this.tech,
      name: this.name,
      driver: this,
      settings: this._graphdbSettings,
      options: this.resolved(),
      library: this._graphdbLibrary,
      own: this._graphdbOwnHooks,
    });
  }

  /**
   * The client of `open`, or a `GraphTimeoutError` when it takes longer than the query ceiling;
   * a client that arrives after it is closed, and its failure dropped.
   */
  private async _openWithin(signal: AbortSignal): Promise<N> {
    const driverAbort = new AbortController();
    const timeoutMs = this.queryTimeoutOf(this.resolved());
    let isLate = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ceiling = Promise.withResolvers<never>();
    const expire = (error: GraphUnavailableError | GraphTimeoutError): void => {
      isLate = true;
      ceiling.reject(error);
      driverAbort.abort(error);
    };
    const cancelOpen = (): void => {
      expire(
        new GraphUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
      );
    };
    const opening = this.open(driverAbort.signal);
    signal.addEventListener('abort', cancelOpen, { once: true });
    if (signal.aborted) {
      cancelOpen();
    }
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        expire(new GraphTimeoutError({ connection: this.name, driver: this.tech, op: 'connect' }));
      }, timeoutMs);
    }
    // A client that arrives after the ceiling is closed; a late failure has nobody to tell.
    void opening.then(
      (native) => {
        if (isLate) {
          // A `shut` that throws at once lands in the catch too, never in the process.
          Promise.resolve()
            .then(() => this.shut(native))
            .catch((e: unknown) => {
              log.warn('A graph client that opened too late failed to close', e, {
                database: this.name,
                driver: this.tech,
              });
            });
        }
      },
      () => undefined,
    );
    try {
      return await Promise.race([opening, ceiling.promise]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancelOpen);
    }
  }

  /**
   * Closes the connection; the lifecycle calls it at shutdown with its budget. Does nothing when it
   * is closed. Without `timeoutMs`, an open still in flight is waited for within its own ceiling
   * (`queryTimeoutMs`) and the library's close is waited for. With it, each phase (the open, then
   * the library's close) takes at most half of it: an open that outlasts its phase is canceled,
   * and a library close that outlasts its phase is given up, so a later `connect` opens a new
   * client. A `connect` while the close runs is refused with `GraphUnavailableError`. The hooks are
   * told (`closed`), also when the library fails to close it.
   * @throws {GraphDatabaseError} and the other error classes, mapped from the library's error.
   */
  async close(timeoutMs?: number): Promise<void> {
    this._closing ??= this._closeWithin(timeoutMs).finally(() => {
      this._closing = undefined;
    });
    await this._closing;
  }

  private async _closeWithin(timeoutMs: number | undefined): Promise<void> {
    const phaseMs = timeoutMs === undefined ? undefined : Math.max(1, Math.floor(timeoutMs / 2));
    const connecting = this._connecting;
    if (connecting !== undefined) {
      if (phaseMs === undefined) {
        // Its failure belongs to the caller of `connect`; the open's own ceiling bounds it.
        await connecting.catch(() => undefined);
      } else if (await timeLimits.outlasts(connecting, phaseMs)) {
        this._openAbort?.abort();
        log.warn('A graph connection was still opening at shutdown', { database: this.name });
      }
    }
    const native = this._native;
    if (native === undefined) {
      return;
    }
    this._native = undefined;
    // `shutting` is the token of this close: a late end of a close that was given up clears
    // nothing of a newer one.
    const shutting: Promise<void> = Promise.resolve()
      .then(() => this.shut(native))
      .finally(() => {
        if (this._shutting === shutting) {
          this._shutting = undefined;
        }
      });
    this._shutting = shutting;
    try {
      if (phaseMs === undefined) {
        await shutting;
      } else if (await timeLimits.outlasts(shutting, phaseMs)) {
        // The old client is given up: a later `connect` opens a new one.
        this._shutting = undefined;
        void shutting.catch((e: unknown) => {
          log.warn('A graph client that was given up at shutdown failed to close', e, {
            database: this.name,
          });
        });
        log.warn('A graph connection did not close in time', { database: this.name, phaseMs });
      } else {
        await shutting;
      }
    } catch (e) {
      throw this.mapError(e, 'close');
    } finally {
      sourceHookTool.closed(graphdbHooks, {
        area: 'graphdb',
        tech: this.tech,
        name: this.name,
        openedAt: this._graphdbOpenedAt,
        own: this._graphdbOwnHooks,
      });
    }
  }

  /**
   * Runs one query in the database's own language with its parameters.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or is closed, and the other error classes,
   * mapped from the library's error.
   */
  execute<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
  ): Promise<GraphResult<R>> {
    return this._measureOperation('execute', () => this._runQuery<R>(query, params, 'execute'));
  }

  /**
   * The rows of a query as they come, in the database's own language with its parameters, for an
   * answer too large to hold at once. The driver reads `streamBatchRows` rows at a time and asks for
   * more only when the loop does; breaking off the loop, an error in it or the end of the rows
   * gives the session or cursor back. A reader that takes no row for `streamIdleTimeoutMs` loses the
   * stream (`GraphTimeoutError` on its next read). Measured as one operation, `stream`, from the
   * first row asked for to the end of the loop, however many rows it read; a loop broken off counts
   * as `ok`. Nothing runs before the first row is asked for.
   * @yields {R} Each row as it comes.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or
   * is closed, and the other error classes, mapped from the library's error, while reading too.
   */
  async *stream<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    const connection = connections.find('graphdb', this.name);
    connection?.assertUp();
    const startedAt = performance.now();
    let failure: { readonly error: unknown } | undefined;
    // Written by `_idleBounded` when the reader, not the database, ended the stream.
    const idle: { error?: GraphTimeoutError } = {};
    try {
      await this.openOnFirstUse();
      const native = this._native;
      if (native === undefined) {
        throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op: 'stream' });
      }
      const rows = this._idleBounded(
        this.streamRows<R>(native, query, params),
        this.streamIdleTimeoutOf(this.resolved()),
        idle,
      );
      try {
        yield* rows;
      } catch (e) {
        throw this.mapError(e, 'stream');
      }
    } catch (e) {
      failure = { error: e };
      throw e;
    } finally {
      const seconds = (performance.now() - startedAt) / 1000;
      if (failure === undefined) {
        // Read to its end, or broken off by the reader: the database answered.
        graphdbMetrics.measured(this.name, 'stream', 'ok', seconds);
        connection?.report();
      } else {
        const e = failure.error;
        if (e !== idle.error) {
          // A reader that stopped says nothing of the database's state.
          connection?.report(e);
        }
        const result =
          e instanceof GraphConflictError || e instanceof GraphConstraintError
            ? 'conflict'
            : 'error';
        graphdbMetrics.measured(this.name, 'stream', result, seconds);
      }
    }
  }

  /**
   * How many rows a stream reads at a time: `streamBatchRows` of the options,
   * `GRAPHDB_DEFAULT_STREAM_BATCH_ROWS` when missing, `undefined` when `0` leaves it to the library.
   */
  protected streamBatchRowsOf(options: O): number | undefined {
    const given = (options as GraphdbStreamOptions).streamBatchRows;
    const rows = given ?? GRAPHDB_DEFAULT_STREAM_BATCH_ROWS;
    return rows > 0 ? rows : undefined;
  }

  /**
   * How long a stream waits for its reader to take the next row: `streamIdleTimeoutMs` of the
   * options, `GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS` when missing; `0` turns it off.
   */
  protected streamIdleTimeoutOf(options: O): number {
    return (
      (options as GraphdbStreamOptions).streamIdleTimeoutMs ??
      GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS
    );
  }

  /**
   * The rows of a driver's stream, ended when the reader takes no row for `idleMs`: a reader that
   * just stops (an aborted response whose writer never ends the loop) would hold the session of the
   * stream forever. The stream ends then, its session goes back at once, and the reader's next read
   * throws `GraphTimeoutError`.
   * @yields {R} Each row as it comes.
   */
  private async *_idleBounded<R>(
    rows: AsyncGenerator<R>,
    idleMs: number,
    idle: { error?: GraphTimeoutError },
  ): AsyncGenerator<R> {
    let timer: NodeJS.Timeout | undefined;
    let ended: Promise<unknown> | undefined;
    let isDone = false;
    try {
      for (;;) {
        const next = await rows.next();
        if (next.done === true) {
          isDone = true;
          return;
        }
        if (idleMs > 0) {
          timer = setTimeout(() => {
            // The driver's stream is paused at a row: ending it now runs its cleanup.
            ended = rows.return(undefined).catch(() => undefined);
          }, idleMs);
          timer.unref();
        }
        yield next.value;
        clearTimeout(timer);
        if (ended !== undefined) {
          await ended;
          idle.error = new GraphTimeoutError({
            connection: this.name,
            driver: this.tech,
            op: 'stream',
            streamIdleTimeoutMs: idleMs,
          });
          throw idle.error;
        }
      }
    } finally {
      clearTimeout(timer);
      if (ended !== undefined) {
        await ended;
      } else if (!isDone) {
        // Broken off by the reader, or failed: the driver's stream ends and cleans up.
        await rows.return(undefined).catch(() => undefined);
      }
    }
  }

  /**
   * The value of a record: a small keyed text kept by the driver in the database itself (a
   * `LeyyoRecord` node, a `leyyo_graphdb_records` document), for leases and locks across processes
   * (`@leyyo/graphdb-migrate`); `undefined` when there is none.
   * @throws {DeveloperError} `leyyo.graphdb.invalid-record-key`,
   * `leyyo.graphdb.no-compare-and-set` for a database that cannot write a record atomically.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or is closed, and the other error classes,
   * mapped from the library's error.
   */
  getRecord(key: string): Promise<string | undefined> {
    return this._measureOperation('get-record', async () => {
      this._checkRecordKey(key);
      const native = await this._recordNative('get-record');
      try {
        return await this.readRecord(native, key);
      } catch (e) {
        throw this.mapError(e, 'get-record');
      }
    });
  }

  /**
   * Writes a record only while it holds `expected` (`undefined`: while it is missing), atomically:
   * two processes that read the same value never both write. `next` `undefined` removes it. A
   * conflict of the database (another writer at the same time) is `false`, as a value that
   * differs is.
   * @returns Whether it was written.
   * @throws {DeveloperError} `leyyo.graphdb.invalid-record-key`, `leyyo.graphdb.no-compare-and-set`.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or is closed, and the other error classes,
   * mapped from the library's error.
   */
  setRecordIf(
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    return this._measureOperation('set-record', async () => {
      this._checkRecordKey(key);
      const native = await this._recordNative('set-record');
      try {
        return await this.writeRecordIf(native, key, expected, next);
      } catch (e) {
        const error = this.mapError(e, 'set-record');
        if (error instanceof GraphConflictError) {
          // Another writer of the record at the same time: the value is not ours to write.
          return false;
        }
        throw error;
      }
    });
  }

  /**
   * The open client, with the store of the records prepared once per client.
   * @throws {GraphUnavailableError} when the connection is not open.
   */
  private async _recordNative(op: GraphOperation): Promise<N> {
    const native = this._native;
    if (native === undefined) {
      throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    if (this._recordsReady !== native) {
      try {
        await this.prepareRecords?.(native);
      } catch (e) {
        throw this.mapError(e, op);
      }
      this._recordsReady = native;
    }
    return native;
  }

  /**
   * A record key: letters, digits and `:._-`, at most 200 characters.
   * @throws {DeveloperError} `leyyo.graphdb.invalid-record-key`.
   */
  private _checkRecordKey(key: string): void {
    if (!/^[A-Za-z0-9:._-]{1,200}$/.test(key)) {
      throw new DeveloperError('leyyo.graphdb.invalid-record-key', `Invalid record key: ${key}`, {
        connection: this.name,
        driver: this.tech,
        key,
        hint: 'A record key is kept as a property of a node or a document key in every database, so it is plain text: letters, digits and :._- only.',
        fix: "Give a key such as 'lease:migrate' or 'history'.",
      });
    }
  }

  /**
   * Runs `work` in a transaction: its queries (`tx.execute`) are committed when it ends, rolled back
   * when it throws, which `transaction` throws again as it is. Measured as `transaction`; only the
   * database's own failures (begin, a query, commit) tell the state of an optional connection, never
   * an error of the work itself.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or is closed, and the other error classes,
   * mapped from the library's error.
   * @throws {DeveloperError} `leyyo.graphdb.no-transactions` for a database without them.
   */
  transaction<T>(
    work: (tx: GraphTransaction) => Promise<T>,
    options: GraphTransactionOptions = {},
  ): Promise<T> {
    // Only the database's own failures (begin, a query of tx.execute, commit) tell the connection's
    // state; an error of the work itself (a call to another service) never marks it down.
    const failures = new WeakSet<object>();
    const fail = (e: unknown): BaseError => {
      const error = this.mapError(e, 'transaction');
      failures.add(error);
      return error;
    };
    return this._measureOperation(
      'transaction',
      async () => {
        const native = this._native;
        if (native === undefined) {
          throw fail(
            new GraphUnavailableError({
              connection: this.name,
              driver: this.tech,
              op: 'transaction',
            }),
          );
        }
        if (this.begin === undefined) {
          throw new DeveloperError(
            'leyyo.graphdb.no-transactions',
            `${this.tech} (${this.name}) runs no transactions`,
            {
              connection: this.name,
              driver: this.tech,
              hint: 'The database, or the way the driver talks to it, has no transaction that spans several queries.',
              fix: 'Run the queries one by one with execute, or write them as one query; use a database with transactions when they must be all or nothing.',
            },
          );
        }
        let tx: GraphNativeTransaction;
        try {
          tx = await this.begin(native, options);
        } catch (e) {
          throw fail(e);
        }
        let isOpen = true;
        const assertOpen = (): void => {
          if (!isOpen) {
            throw new DeveloperError(
              'leyyo.graphdb.transaction-ended',
              `A query ran after the transaction of ${this.name} ended`,
              {
                connection: this.name,
                driver: this.tech,
                hint: 'A transaction ends when its work ends: it is committed or rolled back then, and runs nothing more.',
                fix: 'Await every tx.execute and read every tx.stream inside the work of transaction(...), and never keep tx for later.',
              },
            );
          }
        };
        // The rows of a query of the transaction as they come; a read after its end is refused.
        const streamOf = async function* <R>(
          query: string,
          params: GraphParams | undefined,
        ): AsyncGenerator<R, void, undefined> {
          assertOpen();
          let rows: Iterator<R> | AsyncIterator<R> | undefined;
          // Whether the driver's stream ended on its own (its last row, or its failure).
          let isDone = false;
          try {
            for (;;) {
              let next: IteratorResult<R>;
              try {
                rows ??=
                  tx.stream === undefined
                    ? (await tx.run<R>(query, params))[Symbol.iterator]()
                    : tx.stream<R>(query, params)[Symbol.asyncIterator]();
                next = await rows.next();
              } catch (e) {
                isDone = true;
                throw fail(e);
              }
              if (next.done === true) {
                isDone = true;
                return;
              }
              yield next.value;
              assertOpen();
            }
          } finally {
            if (!isDone) {
              // Broken off by the reader, or read after the end: the driver's stream cleans up.
              await Promise.resolve()
                .then(() => rows?.return?.())
                .catch(() => undefined);
            }
          }
        };
        const facade: GraphTransaction = {
          execute: async <R>(query: string, params?: GraphParams): Promise<GraphResult<R>> => {
            assertOpen();
            try {
              return { rows: await tx.run<R>(query, params) };
            } catch (e) {
              throw fail(e);
            }
          },
          stream: <R>(query: string, params?: GraphParams): AsyncIterable<R> =>
            streamOf<R>(query, params),
        };
        let result: T;
        try {
          result = await work(facade);
        } catch (e) {
          isOpen = false;
          // The work's error is what the caller hears, as it is; a failed rollback only ends the
          // transaction.
          await tx.rollback().catch(() => undefined);
          throw e;
        }
        isOpen = false;
        try {
          await tx.commit();
        } catch (e) {
          await tx.rollback().catch(() => undefined);
          throw fail(e);
        }
        return result;
      },
      (e) => typeof e === 'object' && e !== null && failures.has(e),
    );
  }

  /**
   * The health check of the database: runs `pingQuery`, measured as `ping`, not as `execute`.
   * @throws {GraphUnavailableError} when the connection cannot open (it opens on its first call) or is closed, and the other error classes,
   * mapped from the library's error.
   */
  async ping(): Promise<void> {
    await this._measureOperation('ping', () => this._runQuery(this.pingQuery, undefined, 'ping'));
  }

  /**
   * Turns an error of the library into an error class of the package, the original as its cause;
   * for errors of the native client. An error of the platform comes back as it is, but for the
   * failures of the `http-client` provider (`graphHttp.errorClassOf`): a timeout is
   * `GraphTimeoutError`, a failed or broken connection `GraphUnavailableError`.
   */
  mapError(e: unknown, op = 'execute'): BaseError {
    // A failure of the http-client provider (ArcadeDB, Neptune) is mapped like a native error.
    const transport = graphHttp.errorClassOf(e);
    if (e instanceof BaseError && transport === undefined) {
      return e;
    }
    const cls = transport ?? this.errorClassOf(e) ?? GraphDatabaseError;
    const constraint = this.constraintOf(e);
    return cls.from(e, {
      connection: this.name,
      driver: this.tech,
      op,
      ...(constraint === undefined ? {} : { constraint }),
    });
  }

  /**
   * The constraint that failed, when the library tells it; the `constraint` field of the error by
   * default.
   */
  protected constraintOf(e: unknown): string | undefined {
    if (typeof e !== 'object' || e === null || !('constraint' in e)) {
      return undefined;
    }
    return typeof e.constraint === 'string' ? e.constraint : undefined;
  }

  /** The query of `ping`, in the database's own language. */
  protected abstract readonly pingQuery: string;
  /**
   * Creates the client of the library and checks that the database answers. A driver loads its
   * library here (`await import(...)`, types with `import type`), so an application whose
   * connection never opens never loads it. The signal requests cleanup of a partially opened client.
   */
  protected abstract open(signal?: AbortSignal): Promise<N>;
  /** Closes the client of the library. */
  protected abstract shut(native: N): Promise<void>;
  /** Runs one query and gives its rows. */
  protected abstract run<R>(native: N, query: string, params?: GraphParams): Promise<R[]>;
  /**
   * The rows of a query as they come; by default read whole through `run`. A driver whose library
   * reads rows as they come overrides it, reads `streamBatchRowsOf(...)` rows from the server at a
   * time and gives its session or cursor back in a `finally`, which runs when the rows end, the
   * reader breaks off or a read fails.
   * @yields {R} Each row.
   */
  protected async *streamRows<R>(
    native: N,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    yield* await this.run<R>(native, query, params);
  }

  /** The error class of a library error; `undefined` for `GraphDatabaseError`. */
  protected abstract errorClassOf(e: unknown): GraphErrorClass | undefined;

  /** Begins a transaction of the library; only a driver whose database has them gives it. */
  protected begin?(native: N, options: GraphTransactionOptions): Promise<GraphNativeTransaction>;

  /**
   * Prepares the store of the records once per client (a unique constraint, a collection, a
   * schema); nothing where it needs none.
   */
  protected prepareRecords?(native: N): Promise<void>;
  /** The value of a record; `undefined` when there is none. */
  protected abstract readRecord(native: N, key: string): Promise<string | undefined>;
  /**
   * Writes (or with `next` `undefined` removes) a record only while it holds `expected`
   * (`undefined`: while it is missing), atomically; a conflict of the database may be thrown (it is
   * `false` then).
   * @throws {DeveloperError} `leyyo.graphdb.no-compare-and-set` where the database cannot.
   */
  protected abstract writeRecordIf(
    native: N,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean>;

  /** Runs one query: the work of `execute` and `ping`. */
  private async _runQuery<R>(
    query: string,
    params: GraphParams | undefined,
    op: GraphOperation,
  ): Promise<GraphResult<R>> {
    const native = this._native;
    if (native === undefined) {
      throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    try {
      return { rows: await this.run<R>(native, query, params) };
    } catch (e) {
      throw this.mapError(e, op);
    }
  }

  /**
   * Opens a connection left for its first call, through its entry in `connections` of
   * `@leyyo/core` (`ensureOpen`): concurrent first calls share one open, and an optional one known
   * to be down fails at once. Does nothing when it is open, or when no host registered it (the
   * operation then fails with `GraphUnavailableError`).
   * @throws {BaseError} what the open throws, or `GraphUnavailableError` once the host stopped.
   */
  protected async openOnFirstUse(): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    await connections.find('graphdb', this.name)?.ensureOpen();
  }

  /** `GRAPHDB_EAGER`, once the config is loaded. */
  private _areaSettings(): GraphdbConfig | undefined {
    return config.isLoaded ? config.get(GraphdbConfig) : undefined;
  }

  /**
   * Runs an operation and measures it for `graphdbMetrics`: its count by result and its duration.
   * The labels are the connection and the operation, never the query, its parameters, node ids or
   * graph labels.
   */
  private async _measureOperation<T>(
    op: GraphOperation,
    work: () => Promise<T>,
    isOwnFailure: (e: unknown) => boolean = () => true,
  ): Promise<T> {
    // The state of an optional connection: down, its operations fail at once (not the ping, which
    // tells whether it is back, nor the open of the host).
    const connection = op === 'connect' ? undefined : connections.find('graphdb', this.name);
    if (op !== 'ping') {
      connection?.assertUp();
    }
    const startedAt = performance.now();
    try {
      if (op !== 'connect') {
        await this.openOnFirstUse();
      }
      const result = await work();
      graphdbMetrics.measured(this.name, op, 'ok', (performance.now() - startedAt) / 1000);
      connection?.report();
      return result;
    } catch (e) {
      // An error that is not the database's own (the work of a transaction) leaves the state as it is.
      if (isOwnFailure(e)) {
        connection?.report(e);
      }
      const result =
        e instanceof GraphConflictError || e instanceof GraphConstraintError ? 'conflict' : 'error';
      graphdbMetrics.measured(this.name, op, result, (performance.now() - startedAt) / 1000);
      throw e;
    }
  }
}
