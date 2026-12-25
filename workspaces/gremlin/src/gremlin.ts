import { randomUUID } from 'node:crypto';
import {
  Agent as HttpAgent,
  globalAgent as httpAgent,
  type ClientRequest,
  type RequestOptions,
} from 'node:http';
import { Agent as HttpsAgent, globalAgent as httpsAgent } from 'node:https';
import { closing, DeveloperError, type HookSet, logger, networkErrors } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphNativeTransaction,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import {
  GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS,
  GraphdbGremlinConfig,
  type GraphdbGremlinOptions,
} from './config/gremlin.config.ts';
import type gremlin from 'gremlin';
import { gremlinLibrary } from './gremlin-library.ts';

/** The client of gremlin. */
type GremlinClient = gremlin.driver.Client;

/** The stream of `client.stream`: a readable of result sets, one per batch of the server. */
interface GremlinReadable extends AsyncIterable<gremlin.driver.ResultSet> {
  on(event: 'error', listener: (e: unknown) => void): this;
  destroy(): void;
}

/** The options of gremlin's `Client`, as far as Leyyo knows them; others pass through. */
export interface GremlinClientOptions {
  /** The traversal source on the server; `g` when missing. */
  readonly traversalSource?: string;
  /** The MIME type of the serializer, e.g. `application/vnd.graphbinary-v1.0`. */
  readonly mimeType?: string;
  /** Whether a TLS certificate must be valid. */
  readonly rejectUnauthorized?: boolean;
  /** Headers of the WebSocket handshake. */
  readonly headers?: Readonly<Record<string, string>>;
  /** An authenticator of gremlin; a plain-text SASL one is made from `user` and `password`. */
  readonly authenticator?: gremlin.driver.auth.Authenticator;
  /** Anything else gremlin's `Client` takes. */
  readonly [key: string]: unknown;
}

/**
 * The setup of `GraphdbGremlin`: `.configure(...)`, `.native(...)` with the options of gremlin's
 * `Client` (`mimeType`, `headers`, an `authenticator`, ...; where the options set the same thing,
 * they win), `.attach()`.
 */
export class GraphdbGremlinSetup extends GraphdbSetup<
  GraphdbGremlin,
  GraphdbGremlinOptions,
  GraphdbGremlinOptions,
  GremlinClientOptions
> {}

/**
 * Status codes of a Gremlin Server answer that tell the kind alone; their message is never read.
 * A throttled request (429) or an evaluation over its timeout (598) fails that call only.
 */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  407: GraphAuthenticationError,
  429: GraphQuotaError,
  497: GraphQueryError,
  498: GraphQueryError,
  499: GraphQueryError,
  598: GraphTimeoutError,
};

/**
 * Server errors whose message carries the exception of the provider (500, 596, 597): read by
 * `MESSAGES` first, then the class here; a script error (597) without one is a query error.
 */
const SERVER_STATUSES: Readonly<Record<number, GraphErrorClass | undefined>> = {
  500: undefined,
  596: undefined,
  597: GraphQueryError,
};

/** Exceptions of the providers, named precisely: a word like `lock` in a script error is not one. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [
    /already exists|uniqueness constraint|SchemaViolation|ConstraintViolation|duplicate (key|value|entry)/i,
    GraphConstraintError,
  ],
  [
    /ConcurrentModification|LockingException|modified in another transaction|TransactionConflict/i,
    GraphConflictError,
  ],
];

/** The label of the vertices of the records (`getRecord`, `setRecordIf`). */
const RECORD_LABEL = 'LeyyoRecord';

/**
 * The key of the guard: a `LeyyoRecord` vertex that every write of a record changes first, in its
 * transaction. A graph finds the conflict of two transactions that change one element, never of
 * two that each add a vertex (TinkerTransactionGraph adds both), so two writers of a missing record
 * always meet on the guard. `#` is no letter of a record key, so it never names a record.
 */
const RECORD_GUARD_KEY = '#guard';

/** Adds the guard when the graph has none; two processes at once may add two, which is fine. */
const RECORD_GUARD_SCRIPT = `g.V().has('${RECORD_LABEL}', 'key', gk).fold().coalesce(unfold(), addV('${RECORD_LABEL}').property('key', gk)).count()`;

/**
 * Changes every guard, then reads the record; each script goes on from here and gives `true` when
 * it wrote. No row at all: there is no guard. The read is a `map`, never a `fold` after the
 * filter: a `fold` gives an empty list also when no guard passed, and the write would go on
 * without one.
 */
const RECORD_GUARD_THEN_READ = `g.V().has('${RECORD_LABEL}', 'key', gk).property(single, 'stamp', st).fold().where(unfold()).map(V().has('${RECORD_LABEL}', 'key', k).fold())`;

/** What the request timeout leaves over `queryTimeoutMs`, for the answer to travel back. */
const QUERY_TIMEOUT_GRACE_MS = 5000;

/** The longest time `setTimeout` waits; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

const log = logger.named('leyyo.graphdb.GraphdbGremlin');

/**
 * A database behind a Gremlin Server (JanusGraph, TinkerGraph, Cosmos DB, Neptune) through
 * gremlin: `GraphdbGremlin.create().configure(GRAPHDB_GREMLIN_CONFIG).attach()` reads
 * `GRAPHDB_GREMLIN_*`, `.configure({ url: 'wss://db:8182/gremlin' })` takes the options.
 * `execute` submits a Gremlin script with its parameters as bindings; the rows are the items of
 * the result set, as gremlin gives them (a `Map` for `valueMap()` and `project()`). The client
 * has one WebSocket connection, so `pool` and `connectTimeoutMs` are not used. A `transaction`
 * runs in a session of its own on a graph that has them (see `begin`).
 */
export class GraphdbGremlin extends GraphdbBase<GremlinClient, GraphdbGremlinOptions> {
  protected readonly pingQuery: string = 'g.inject(1)';
  private readonly _library: GremlinClientOptions;
  /** Whether the graph has transactions, asked once per client (`supportsTransactions`). */
  private readonly _hasTransactions = new WeakMap<GremlinClient, Promise<boolean>>();

  /** The setup of a Gremlin database. */
  static create(name?: string): GraphdbGremlinSetup {
    return new GraphdbGremlinSetup(
      name,
      (settings, n, library, hooks) => new GraphdbGremlin(n, settings, library, hooks),
      GraphdbGremlinConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbGremlinOptions, GraphdbGremlinOptions>,
    library: GremlinClientOptions | undefined,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('gremlin', name, settings, library, hooks);
    this._library = library ?? {};
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: GraphdbGremlinOptions): GraphdbGremlinOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes over `wss://` with the certificate verified (the plain-text SASL authenticator sends the
   * password as it is), unless it has an exception (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: GraphdbGremlinOptions): void {
    const isTls = /^wss:/i.test(options.url);
    this.checkTransport(options, {
      tls: !isTls ? 'none' : this._library.rejectUnauthorized === false ? 'unverified' : 'verified',
      hasCredentials: options.user !== undefined || this._library.authenticator !== undefined,
      setting: 'GRAPHDB_GREMLIN_URL (wss://), or GRAPHDB_GREMLIN_INSECURE_REASON',
    });
  }

  /**
   * Loads gremlin (an application whose connection never opens never loads it), opens the client
   * and checks that the server answers.
   */
  protected async open(signal?: AbortSignal): Promise<GremlinClient> {
    signal?.throwIfAborted();
    const options = this.resolved();
    this.checkLimitOption('requestTimeoutMs', options.requestTimeoutMs);
    const gremlin = await gremlinLibrary.load();
    signal?.throwIfAborted();
    const library = this._optionsOf(options, this._library);
    let cancelTransport: (() => void) | undefined;
    let openingFailed = false;
    let isReady = false;
    const track = (request: ClientRequest): void => {
      if (isReady) {
        return;
      }
      if (openingFailed) {
        request.destroy();
        return;
      }
      cancelTransport = () => {
        request.destroy();
      };
      request.once('response', (response) => {
        const socket = response.socket;
        cancelTransport = () => {
          if (response.readableEnded || response.destroyed) {
            request.destroy();
            return;
          }
          // Gremlin's async error-response reader rejects without a handler on a socket reset.
          // End its abandoned body before destroying the request so the SDK can finish the open.
          response.once('end', () => {
            socket.destroy();
          });
          response.push(null);
        };
      });
      request.once('upgrade', (_response, socket) => {
        cancelTransport = () => {
          socket.destroy();
        };
      });
    };
    const client = new gremlin.driver.Client(options.url, {
      ...library,
      agent: this._openingAgent(options.url, library['agent'], track),
    });
    const onAbort = (): void => {
      if (openingFailed) {
        return;
      }
      openingFailed = true;
      cancelTransport?.();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await this._timed('connect', () => client.open());
      signal?.throwIfAborted();
      await this._timed('connect', () => client.submit(this.pingQuery));
      signal?.throwIfAborted();
      isReady = true;
      return client;
    } catch (e) {
      onAbort();
      this._drop(client);
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      cancelTransport = undefined;
    }
  }

  /**
   * The agent gremlin passes to ws: it tracks the handshake request before the upgrade, so an
   * abandoned open can destroy it, and leaves socket creation and pooling to the configured agent
   * (`agent` of `.native(...)`; `false` is a fresh agent, none the global one).
   */
  private _openingAgent(
    url: string,
    configured: unknown,
    track: (request: ClientRequest) => void,
  ): unknown {
    const isTls = /^wss:/i.test(url);
    const agent =
      configured === false
        ? isTls
          ? new HttpsAgent()
          : new HttpAgent()
        : (configured ?? (isTls ? httpsAgent : httpAgent));
    if (
      typeof agent !== 'object' ||
      !('addRequest' in agent) ||
      typeof agent.addRequest !== 'function'
    ) {
      return agent;
    }
    const addRequest = agent.addRequest as (
      request: ClientRequest,
      options: RequestOptions,
    ) => void;
    return new Proxy(agent, {
      get(target, key): unknown {
        if (key === 'addRequest') {
          return (request: ClientRequest, options: RequestOptions): void => {
            track(request);
            if (!request.destroyed) {
              addRequest.call(target, request, options);
            }
          };
        }
        return Reflect.get(target, key, target);
      },
    });
  }

  protected async shut(native: GremlinClient): Promise<void> {
    await this._timed('close', () => native.close()).catch((e: unknown) => {
      if (!(e instanceof GraphTimeoutError)) {
        throw e;
      }
      // The server never answered the close; the socket is left to the system.
    });
  }

  protected async run<R>(native: GremlinClient, query: string, params?: GraphParams): Promise<R[]> {
    const evaluationTimeout = this._evaluationTimeoutMs();
    const options =
      evaluationTimeout === undefined
        ? undefined
        : ({ evaluationTimeout } as gremlin.driver.RequestOptions);
    const result = (await this._submit(native, 'execute', () =>
      native.submit(query, { ...params }, options),
    )) as gremlin.driver.ResultSet;
    return result.toArray() as R[];
  }

  /**
   * The items of a script as the server sends them (`client.stream`), in result sets of
   * `streamBatchRows` (`batchSize` of the request). The Gremlin protocol has no pull: the server sends
   * its batches as fast as the socket takes them, so the first rows come before the last are
   * computed, but a slow reader does not slow the server down and the batches that came wait in
   * memory. A reader that breaks off stops reading; the server still sends the rest, which is
   * dropped. Each wait for a batch is within the request timeout.
   * @returns The items of the result sets, one by one.
   */
  protected override streamRows<R>(
    native: GremlinClient,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    return this._itemsOf<R>(native, 'stream', query, params);
  }

  /**
   * The items of a script of `client` (the connection's, or a session's) as they come.
   * @yields {R} Each item of the result sets.
   */
  private async *_itemsOf<R>(
    client: GremlinClient,
    op: string,
    query: string,
    params: GraphParams | undefined,
  ): AsyncGenerator<R, void, undefined> {
    const batchRows = this.streamBatchRowsOf(this.resolved());
    const evaluationTimeout = this._evaluationTimeoutMs();
    const options = {
      ...(evaluationTimeout === undefined ? {} : { evaluationTimeout }),
      ...(batchRows === undefined ? {} : { batchSize: batchRows }),
    } as gremlin.driver.RequestOptions;
    const readable = client.stream(query, { ...params }, options) as GremlinReadable;
    // An error after the reader left has nobody to tell.
    readable.on('error', () => undefined);
    const sets = readable[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await this._submit(client, op, () => sets.next());
        if (next.done === true) {
          return;
        }
        yield* next.value.toArray() as R[];
      }
    } finally {
      readable.destroy();
    }
  }

  /**
   * The evaluation timeout the server keeps: `queryTimeoutMs`, else the request timeout less a
   * grace (a tenth of it, at most 5 seconds), so a script the client gives up on is never left
   * running on the server (whose own default may be longer or off); none when neither limits.
   */
  private _evaluationTimeoutMs(): number | undefined {
    const { queryTimeoutMs } = this.resolved();
    if (queryTimeoutMs !== undefined) {
      return queryTimeoutMs;
    }
    const ceiling = this._requestTimeoutMs();
    return ceiling > 0
      ? ceiling - Math.min(QUERY_TIMEOUT_GRACE_MS, Math.floor(ceiling / 10))
      : undefined;
  }

  /**
   * The bound of one request: `requestTimeoutMs` (60000 by default), never less than
   * `queryTimeoutMs` and 5 seconds more, so the server's own timeout always comes first; `0` when
   * there is none.
   */
  private _requestTimeoutMs(): number {
    const { requestTimeoutMs, queryTimeoutMs } = this.resolved();
    const ceiling = requestTimeoutMs ?? GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS;
    if (ceiling <= 0) {
      return 0;
    }
    return queryTimeoutMs === undefined
      ? ceiling
      : Math.min(MAX_TIMER_MS, Math.max(ceiling, queryTimeoutMs + QUERY_TIMEOUT_GRACE_MS));
  }

  /**
   * Runs one request within the request timeout; without an answer by then it fails with
   * `GraphTimeoutError` and a late answer or failure is dropped. gremlin has no ping of its own
   * and fails its requests only when the socket closes, which a server lost without a reset never
   * does, and `evaluationTimeout` is kept by the server, which no longer answers.
   */
  private async _timed<T>(op: string, work: () => Promise<T>): Promise<T> {
    const timeoutMs = this._requestTimeoutMs();
    const pending = work();
    if (timeoutMs <= 0) {
      return pending;
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        pending.catch(() => undefined);
        reject(new GraphTimeoutError({ connection: this.name, driver: this.tech, op, timeoutMs }));
      }, timeoutMs);
    });
    try {
      return await Promise.race([pending, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A request on `client` within the request timeout. When it runs out of its time the socket is
   * taken as lost: the client of the connection is replaced by a new one, which opens its own
   * socket on its first request, and the old one is dropped; a session's client is dropped, which
   * ends its transaction.
   */
  private async _submit<T>(client: GremlinClient, op: string, work: () => Promise<T>): Promise<T> {
    try {
      return await this._timed(op, work);
    } catch (e) {
      if (e instanceof GraphTimeoutError) {
        this._giveUp(client, op);
      }
      throw e;
    }
  }

  /** Replaces the client of the connection when it is `client`, and drops `client`. */
  private _giveUp(client: GremlinClient, op: string): void {
    const options = this.resolved();
    const next = new gremlinLibrary.module.driver.Client(
      options.url,
      this._optionsOf(options, this._library),
    );
    if (this.replaceNative(client, next)) {
      log.warn('a Gremlin request ran out of its time; the connection is replaced', {
        database: this.name,
        op,
      });
    } else {
      // A session, or a client closed or replaced meanwhile: nothing takes its place.
      this._drop(next);
    }
    this._drop(client);
  }

  /** Closes a client without waiting: a lost socket may never answer its close. */
  private _drop(client: GremlinClient): void {
    void closing.quietly(() => client.close(), {
      area: 'graphdb',
      tech: 'gremlin',
      what: 'client',
    });
  }

  /**
   * A transaction in a session of its own: a second client with a session id, whose scripts share
   * one transaction of the graph until `g.tx().commit()` or `g.tx().rollback()`; the session is
   * closed then. A graph without transactions (TinkerGraph; asked once with
   * `graph.features().graph().supportsTransactions()`) refuses it; a server that refuses that
   * question (Neptune runs no script on `graph`) is taken to have them, while a network failure of
   * it fails the transaction and is asked again next time.
   * @throws {DeveloperError} `leyyo.graphdb.no-transactions`.
   */
  protected override async begin(native: GremlinClient): Promise<GraphNativeTransaction> {
    if (!(await this._transactional(native))) {
      throw new DeveloperError(
        'leyyo.graphdb.no-transactions',
        `The graph of ${this.name} (gremlin) has no transactions`,
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A Gremlin transaction needs a graph that has them (JanusGraph, Neptune, TinkerTransactionGraph); the plain TinkerGraph answers supportsTransactions() with false.',
          fix: 'Run the queries one by one with execute, or serve a graph with transactions (conf/gremlin-server-transaction.yaml of Gremlin Server for TinkerTransactionGraph).',
        },
      );
    }
    const options = this.resolved();
    const session = new gremlinLibrary.module.driver.Client(options.url, {
      ...this._optionsOf(options, this._library),
      session: randomUUID(),
    });
    try {
      await this._submit(session, 'transaction', () => session.open());
    } catch (e) {
      // A session that could not open is closed too, so its socket never stays behind.
      await closing.quietly(() => this._timed('close', () => session.close()), {
        area: 'graphdb',
        tech: 'gremlin',
        what: 'session',
      });
      throw e;
    }
    let isClosed = false;
    const end = async (script: string): Promise<void> => {
      if (isClosed) {
        return;
      }
      try {
        await this._submit(session, 'transaction', () => session.submit(script));
      } finally {
        isClosed = true;
        await closing.quietly(() => this._timed('close', () => session.close()), {
          area: 'graphdb',
          tech: 'gremlin',
          what: 'session',
        });
      }
    };
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        this.run<R>(session, query, params),
      stream: <R>(query: string, params?: GraphParams): AsyncIterable<R> =>
        this._itemsOf<R>(session, 'transaction', query, params),
      commit: () => end('g.tx().commit()'),
      rollback: () => end('g.tx().rollback()'),
    };
  }

  /**
   * Adds the guard of the records (`RECORD_GUARD_KEY`) on a graph with transactions; nothing on
   * one without, where only `readRecord` works.
   */
  protected override async prepareRecords(native: GremlinClient): Promise<void> {
    if (await this._transactional(native)) {
      await this.run(native, RECORD_GUARD_SCRIPT, { gk: RECORD_GUARD_KEY });
    }
  }

  protected async readRecord(native: GremlinClient, key: string): Promise<string | undefined> {
    const [value] = await this.run<string>(
      native,
      `g.V().has('${RECORD_LABEL}', 'key', k).values('value').limit(1)`,
      { k: key },
    );
    return value;
  }

  /**
   * Reads, compares and writes the record in one transaction of a session (`begin`), after it
   * changed the guard: of two writers at once the graph commits one and fails the other with a
   * conflict (`false`). A graph without transactions cannot, and refuses. Atomic only as far as
   * the graph finds the conflict of two transactions that change one vertex: TinkerTransactionGraph
   * does (tested); JanusGraph on an eventually consistent storage does only where its schema locks
   * the `stamp` and `value` properties (`ConsistencyModifier.LOCK`), else it commits both.
   * @throws {DeveloperError} `leyyo.graphdb.no-compare-and-set` on a graph without transactions.
   */
  protected async writeRecordIf(
    native: GremlinClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    if (!(await this._transactional(native))) {
      throw new DeveloperError(
        'leyyo.graphdb.no-compare-and-set',
        `The graph of ${this.name} (gremlin) cannot write a record atomically`,
        {
          connection: this.name,
          driver: this.tech,
          key,
          hint: 'setRecordIf reads, compares and writes in one transaction; a graph without transactions (the plain TinkerGraph, JanusGraph without them) could let two processes take the same lease. getRecord still works.',
          fix: 'Serve a graph with transactions (JanusGraph with them, Neptune, TinkerTransactionGraph of conf/gremlin-server-transaction.yaml), or keep the leases in another database.',
        },
      );
    }
    const script = this._recordScriptOf(expected, next);
    const params: GraphParams = {
      gk: RECORD_GUARD_KEY,
      k: key,
      ...(expected === undefined ? {} : { e: expected }),
      ...(next === undefined ? {} : { v: next }),
    };
    const written = await this._writeRecordOnce(native, script, params);
    if (written !== undefined) {
      return written;
    }
    // The guard was removed since the records were prepared: added again, and the write once more.
    await this.run(native, RECORD_GUARD_SCRIPT, { gk: RECORD_GUARD_KEY });
    return (await this._writeRecordOnce(native, script, params)) ?? false;
  }

  /** The script of `writeRecordIf` for one kind of write; it gives `true` when it wrote. */
  private _recordScriptOf(expected: string | undefined, next: string | undefined): string {
    if (expected === undefined) {
      return next === undefined
        ? `${RECORD_GUARD_THEN_READ}.coalesce(unfold().constant(false), constant(true))`
        : `${RECORD_GUARD_THEN_READ}.coalesce(unfold().constant(false), addV('${RECORD_LABEL}').property('key', k).property('value', v).constant(true))`;
    }
    return next === undefined
      ? `${RECORD_GUARD_THEN_READ}.coalesce(unfold().has('value', e).sideEffect(drop()).constant(true), constant(false))`
      : `${RECORD_GUARD_THEN_READ}.coalesce(unfold().has('value', e).property(single, 'value', v).constant(true), constant(false))`;
  }

  /**
   * One transaction of `writeRecordIf`: committed when the script wrote, rolled back otherwise.
   * @returns Whether it wrote; `undefined` when the graph has no guard.
   */
  private async _writeRecordOnce(
    native: GremlinClient,
    script: string,
    params: GraphParams,
  ): Promise<boolean | undefined> {
    const tx = await this.begin(native);
    let rows: unknown[];
    try {
      rows = await tx.run<unknown>(script, { ...params, st: randomUUID() });
    } catch (e) {
      await tx.rollback().catch(() => undefined);
      throw e;
    }
    if (rows[0] === true) {
      // A conflict with another writer fails the commit (GraphConflictError, so false).
      await tx.commit();
      return true;
    }
    await tx.rollback();
    return rows.length === 0 ? undefined : false;
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    const status = 'statusCode' in e && typeof e.statusCode === 'number' ? e.statusCode : undefined;
    if (status !== undefined) {
      // The status first: only a server error that carries the provider's exception is read by
      // its message.
      const byStatus = STATUSES[status];
      if (byStatus !== undefined) {
        return byStatus;
      }
      return status in SERVER_STATUSES
        ? (this._byMessage(e) ?? SERVER_STATUSES[status])
        : undefined;
    }
    const code = 'code' in e && typeof e.code === 'string' ? e.code : undefined;
    if (code !== undefined && networkErrors.codes.has(code)) {
      return GraphUnavailableError;
    }
    return this._byMessage(e);
  }

  /** The class of a provider's exception named in the message. */
  private _byMessage(e: Error): GraphErrorClass | undefined {
    return MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
  }

  /**
   * Whether the graph of the client has transactions; the answer is kept for the client. A server
   * that refuses the script (it answers with a status) is taken to have them; a failure without an
   * answer (the network) is thrown and never kept, so the next transaction asks again.
   */
  private _transactional(native: GremlinClient): Promise<boolean> {
    let known = this._hasTransactions.get(native);
    if (known === undefined) {
      known = this._submit(native, 'transaction', () =>
        native.submit('graph.features().graph().supportsTransactions()'),
      ).then(
        (result) => (result as gremlin.driver.ResultSet).first() !== false,
        (e: unknown) => {
          if (typeof e === 'object' && e !== null && 'statusCode' in e) {
            return true;
          }
          this._hasTransactions.delete(native);
          throw e;
        },
      );
      this._hasTransactions.set(native, known);
    }
    return known;
  }

  /** The client options: `.native(...)` with the options over it. */
  private _optionsOf(
    graph: GraphdbGremlinOptions,
    own: GremlinClientOptions,
  ): GremlinClientOptions {
    // gremlin refuses an empty password with a native error: here it counts as missing.
    const login = this.loginOf({
      user: graph.user,
      password: graph.password === '' ? undefined : graph.password,
    });
    const leyyo: GremlinClientOptions =
      login === undefined
        ? {}
        : {
            authenticator: new gremlinLibrary.module.driver.auth.PlainTextSaslAuthenticator(
              login.user,
              login.password,
            ),
          };
    this.warnOverridden(own, leyyo);
    this.warnPoolUnused(graph);
    return {
      traversalSource: graph.traversalSource ?? 'g',
      ...own,
      ...(graph.traversalSource === undefined ? {} : { traversalSource: graph.traversalSource }),
      ...leyyo,
    };
  }
}
