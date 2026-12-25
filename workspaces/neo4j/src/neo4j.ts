import { closing, type HookSet, logger, transportPolicy, type TransportTls } from '@leyyo/core';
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
  type GraphdbServerOptions,
  type GraphdbSettings,
  type GraphParams,
  type GraphdbHook,
} from '@leyyo/graphdb';
import type { Config, Driver, Record as Neo4jRecord, Result, Session } from 'neo4j-driver';
import { GraphdbNeo4jConfig, type GraphdbNeo4jOptions } from './config/neo4j.config.ts';
import { neo4jLibrary, type Neo4jModule } from './neo4j-library.ts';

/**
 * The setup of `GraphdbNeo4j` (and of a driver on its protocol): `.configure(...)`, `.native(...)`
 * with the config of neo4j-driver (`encrypted`, `trust`, `logging`, ...; the pool and the connect
 * timeout of the options win), `.attach()`.
 */
export class GraphdbNeo4jSetup<D extends GraphdbNeo4j = GraphdbNeo4j> extends GraphdbSetup<
  D,
  GraphdbNeo4jOptions,
  GraphdbNeo4jOptions,
  Config
> {}

const log = logger.named('leyyo.graphdb.GraphdbNeo4j');

/**
 * The least the client waits past the time limit of a query: Neo4j checks the time limits of its
 * transactions every 2 seconds (`db.transaction.monitor.check.interval`), so its own stop may come
 * that much later.
 */
const SERVER_CHECK_GRACE_MS = 3000;

/** Error codes of the driver itself, for a server it cannot reach or lost. */
const DRIVER_CODES: Readonly<Record<string, GraphErrorClass>> = {
  ServiceUnavailable: GraphUnavailableError,
  SessionExpired: GraphUnavailableError,
};

/** Codes of the server that win over the rules of their prefix. */
const CODES: Readonly<Record<string, GraphErrorClass>> = {
  'Neo.ClientError.Schema.ConstraintValidationFailed': GraphConstraintError,
  'Neo.ClientError.Transaction.TransactionTimedOut': GraphTimeoutError,
  'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration': GraphTimeoutError,
  'Neo.TransientError.General.DatabaseUnavailable': GraphUnavailableError,
  'Neo.ClientError.Security.Unauthorized': GraphAuthenticationError,
  'Neo.ClientError.Security.CredentialsExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.TokenExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.AuthenticationRateLimit': GraphAuthenticationError,
  'Neo.ClientError.Database.DatabaseNotFound': GraphQueryError,
  // A limit of the server's resources stopped the query: throttling, a 429 (2026-11-15).
  'Neo.TransientError.General.MemoryPoolOutOfMemoryError': GraphQuotaError,
  'Neo.TransientError.General.OutOfMemoryError': GraphQuotaError,
  'Neo.TransientError.Request.ResourceExhaustion': GraphQuotaError,
};

/**
 * Prefixes of the codes of the server: `Neo.<classification>.<category>.`. Another transient error
 * of one query is `GraphTimeoutError` (out of memory and resources exhausted are
 * `GraphQuotaError` in `CODES`), never unavailable: only a lost connection or a database that is
 * down marks the connection down.
 */
const PREFIXES: readonly (readonly [string, GraphErrorClass])[] = [
  ['Neo.TransientError.Transaction.', GraphConflictError],
  ['Neo.TransientError.', GraphTimeoutError],
  ['Neo.ClientError.Security.', GraphAuthenticationError],
  ['Neo.ClientError.Statement.', GraphQueryError],
  ['Neo.ClientError.Procedure.', GraphQueryError],
  ['Neo.ClientError.Schema.', GraphQueryError],
];

/**
 * The queries of the records (`getRecord`, `setRecordIf`): a `(:LeyyoRecord {key, value})` node per
 * key, unique by `key`. A change of a record takes the node's write lock first (`SET r._lock`,
 * Neo4j's documented pattern) and only then reads `value`, so two queries that run at the same
 * time never both pass the check: the second waits for the first and reads what it wrote.
 */
const RECORD_QUERIES = {
  constraint:
    'CREATE CONSTRAINT leyyo_record_key IF NOT EXISTS FOR (r:LeyyoRecord) REQUIRE r.key IS UNIQUE',
  read: 'MATCH (r:LeyyoRecord {key: $key}) RETURN r.value AS value',
  // A second taker of a missing key fails on the unique constraint (`false`).
  create: 'CREATE (r:LeyyoRecord {key: $key, value: $next}) RETURN 1 AS written',
  update:
    'MATCH (r:LeyyoRecord {key: $key}) SET r._lock = true REMOVE r._lock ' +
    'WITH r WHERE r.value = $expected SET r.value = $next RETURN count(r) AS written',
  remove:
    'MATCH (r:LeyyoRecord {key: $key}) SET r._lock = true REMOVE r._lock ' +
    'WITH r WHERE r.value = $expected DELETE r RETURN count(*) AS written',
} as const;

/** A row of a record query that writes. */
interface RecordWritten {
  /** How many records were written: 0 or 1. */
  readonly written: number;
}

/**
 * A Neo4j database through neo4j-driver:
 * `GraphdbNeo4j.create('main').configure({ url: 'neo4j://db:7687', user, password }).attach()`.
 * Queries are Cypher with `$name` parameters, each run as an auto-commit query; every row is a
 * record as an object. The driver
 * keeps no idle timeout, so `pool.idleTimeoutMs` is not used.
 */
export class GraphdbNeo4j extends GraphdbBase<Driver, GraphdbNeo4jOptions> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _library: Config;
  /** `.native({ disableLosslessIntegers: false })` asked for neo4j's own `Integer`s in the rows. */
  private readonly _keepsIntegers: boolean;

  /** The setup of a Neo4j database. */
  static create(name?: string): GraphdbNeo4jSetup {
    return new GraphdbNeo4jSetup(
      name,
      (settings, n, library, hooks) => new GraphdbNeo4j('neo4j', n, settings, library, hooks),
      GraphdbNeo4jConfig,
    );
  }

  /** Takes the options of the setup; a driver on the same protocol passes its own `tech`. */
  protected constructor(
    tech: string,
    name: string,
    settings: GraphdbSettings<GraphdbNeo4jOptions, GraphdbNeo4jOptions>,
    library: Config | undefined,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super(tech, name, settings, library, hooks);
    this._library = library ?? {};
    this._keepsIntegers = this._library.disableLosslessIntegers === false;
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: GraphdbNeo4jOptions): GraphdbNeo4jOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Loads neo4j-driver (an application whose connection never opens never loads it), creates the
   * driver and checks that the server answers.
   */
  protected async open(signal?: AbortSignal): Promise<Driver> {
    signal?.throwIfAborted();
    const neo4j = await neo4jLibrary.load();
    signal?.throwIfAborted();
    const options = this.resolved();
    const { url, database } = options;
    const login = this.loginOf(options);
    const auth = login === undefined ? undefined : neo4j.auth.basic(login.user, login.password);
    const driver = neo4j.driver(url, auth, this._configOf(options, this._library));
    let closingDriver: Promise<void> | undefined;
    const closeDriver = (): Promise<void> => {
      closingDriver ??= closing.quietly(() => driver.close(), {
        area: 'graphdb',
        tech: this.tech,
        what: 'driver',
      });
      return closingDriver;
    };
    const onAbort = (): void => {
      void closeDriver();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await driver.verifyConnectivity(database === undefined ? {} : { database });
      signal?.throwIfAborted();
    } catch (e) {
      await closeDriver();
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    return driver;
  }

  /** neo4j-driver, loaded by `open`; the code that runs on an open connection reads it. */
  private get _neo4j(): Neo4jModule {
    return neo4jLibrary.module;
  }

  protected async shut(native: Driver): Promise<void> {
    await native.close();
  }

  protected async run<R>(native: Driver, query: string, params?: GraphParams): Promise<R[]> {
    const { database } = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    // An auto-commit query: schema changes and `CALL { ... } IN TRANSACTIONS` need one.
    const session = native.session({
      defaultAccessMode: this._neo4j.session.WRITE,
      ...(database === undefined ? {} : { database }),
    });
    let isLost = false;
    try {
      const result = await this._bounded(native, 'execute', queryTimeoutMs, () =>
        session.run(
          query,
          this._paramsOf(params),
          queryTimeoutMs === undefined ? undefined : { timeout: queryTimeoutMs },
        ),
      );
      return result.records.map((r) => this._rowOf(r.toObject()) as R);
    } catch (e) {
      isLost = e instanceof GraphTimeoutError;
      throw e;
    } finally {
      await this._closeSession(session, isLost);
    }
  }

  /**
   * The records of an auto-commit query as the server sends them: the session pulls `streamBatchRows`
   * records at a time (`fetchSize`) and asks for the next ones only as the reader takes them, so a
   * slow reader slows the server down. The time limit of the query (`queryTimeoutMs`, the
   * transaction's `timeout`) runs until the last row is read: a stream that takes longer needs a
   * longer one. The session is closed when the rows end, the reader breaks off (the rest is
   * discarded on the server) or a read fails.
   * @yields {R} Each record as an object.
   */
  protected override async *streamRows<R>(
    native: Driver,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    const { database } = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    const batchRows = this.streamBatchRowsOf(this.resolved());
    const session = native.session({
      defaultAccessMode: this._neo4j.session.WRITE,
      ...(database === undefined ? {} : { database }),
      ...(batchRows === undefined ? {} : { fetchSize: batchRows }),
    });
    const lost = { isLost: false };
    try {
      yield* this._recordsOf<R>(native, 'stream', queryTimeoutMs, lost, () =>
        session.run(
          query,
          this._paramsOf(params),
          queryTimeoutMs === undefined ? undefined : { timeout: queryTimeoutMs },
        ),
      );
    } finally {
      await this._closeSession(session, lost.isLost);
    }
  }

  /**
   * The records of a result, pulled one batch at a time, each pull within the client's limit
   * (`_bounded`); a pull without an answer sets `lost.isLost`. A reader that breaks off cancels the
   * result, so nothing more is pulled.
   * @yields {R} Each record as an object.
   */
  private async *_recordsOf<R>(
    native: Driver,
    op: string,
    queryTimeoutMs: number | undefined,
    lost: { isLost: boolean },
    start: () => Result,
  ): AsyncGenerator<R, void, undefined> {
    let records: AsyncIterator<Neo4jRecord> | undefined;
    let isDone = false;
    try {
      const opened = start()[Symbol.asyncIterator]();
      records = opened;
      for (;;) {
        const next = await this._bounded(native, op, queryTimeoutMs, () => opened.next());
        if (next.done === true) {
          isDone = true;
          return;
        }
        yield this._rowOf(next.value.toObject()) as R;
      }
    } catch (e) {
      isDone = true;
      lost.isLost ||= e instanceof GraphTimeoutError;
      throw e;
    } finally {
      if (!isDone && records?.return !== undefined) {
        // Broken off by the reader: the result is canceled; a failure of it has nobody to tell.
        const canceling = records.return();
        await this._bounded(native, op, queryTimeoutMs, () => canceling).catch((e: unknown) => {
          lost.isLost ||= e instanceof GraphTimeoutError;
        });
      }
    }
  }

  /** A transaction of a session of its own, closed when it is committed or rolled back. */
  protected override async begin(native: Driver): Promise<GraphNativeTransaction> {
    const { database } = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    const batchRows = this.streamBatchRowsOf(this.resolved());
    const session = native.session({
      defaultAccessMode: this._neo4j.session.WRITE,
      ...(database === undefined ? {} : { database }),
      ...(batchRows === undefined ? {} : { fetchSize: batchRows }),
    });
    let tx;
    try {
      tx = await this._bounded(native, 'transaction', queryTimeoutMs, () =>
        session.beginTransaction(
          queryTimeoutMs === undefined ? undefined : { timeout: queryTimeoutMs },
        ),
      );
    } catch (e) {
      await this._closeSession(session, e instanceof GraphTimeoutError);
      throw e;
    }
    const open = tx;
    // A step without an answer leaves the session to the system: its connection is lost.
    const lost = { isLost: false };
    const bounded = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await this._bounded(native, 'transaction', queryTimeoutMs, work);
      } catch (e) {
        lost.isLost ||= e instanceof GraphTimeoutError;
        throw e;
      }
    };
    return {
      run: async <R>(query: string, params?: GraphParams): Promise<R[]> =>
        (await bounded(() => open.run(query, this._paramsOf(params)))).records.map(
          (r) => this._rowOf(r.toObject()) as R,
        ),
      // The session pulls `fetchSize` records at a time; a second query of the transaction while a
      // stream is half read makes the driver buffer the rest of the stream.
      stream: <R>(query: string, params?: GraphParams): AsyncIterable<R> =>
        this._recordsOf<R>(native, 'transaction', queryTimeoutMs, lost, () =>
          open.run(query, this._paramsOf(params)),
        ),
      commit: async () => {
        try {
          await bounded(() => open.commit());
        } finally {
          await this._closeSession(session, lost.isLost);
        }
      },
      rollback: async () => {
        try {
          if (open.isOpen() && !lost.isLost) {
            await bounded(() => open.rollback());
          }
        } finally {
          await this._closeSession(session, lost.isLost);
        }
      },
    };
  }

  /**
   * Runs one request of the server within the client's limit: the query timeout, which the server
   * keeps itself (`timeout` of the transaction), and a grace for its answer (`clientTimeoutOf`, at
   * least 3 seconds). Without an answer by then the server no longer answers on that
   * connection (a half-open socket the pool would hand out again): the call fails with
   * `GraphTimeoutError`, the driver of the connection is replaced by a new one, whose pool opens
   * new sockets, and the old one is closed without waiting; a late answer or failure is dropped.
   */
  private async _bounded<T>(
    native: Driver,
    op: string,
    queryTimeoutMs: number | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    const pending = work();
    if (queryTimeoutMs === undefined) {
      return pending;
    }
    const timeoutMs = this.clientTimeoutOf(queryTimeoutMs, SERVER_CHECK_GRACE_MS);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        pending.catch(() => undefined);
        reject(new GraphTimeoutError({ connection: this.name, driver: this.tech, op, timeoutMs }));
        // A throw in a timer would end the process; giving up is best effort.
        try {
          this._giveUp(native, op);
        } catch (e) {
          log.warn('A Neo4j driver that stopped answering could not be replaced', e, {
            database: this.name,
          });
        }
      }, timeoutMs);
    });
    try {
      return await Promise.race([pending, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Replaces the driver of the connection when it is `native`, and closes `native` in the background. */
  private _giveUp(native: Driver, op: string): void {
    const options = this.resolved();
    const { url } = options;
    const login = this.loginOf(options);
    const auth =
      login === undefined ? undefined : this._neo4j.auth.basic(login.user, login.password);
    let next: Driver | undefined;
    try {
      next = this._neo4j.driver(url, auth, this._configOf(options, this._library, false));
    } catch (e) {
      log.warn('A Neo4j driver to replace one that stopped answering could not be created', e, {
        database: this.name,
      });
    }
    if (next !== undefined && this.replaceNative(native, next)) {
      log.warn('A Neo4j request ran out of its time; the driver of the connection is replaced', {
        database: this.name,
        op,
      });
    } else {
      // Closed or replaced meanwhile: nothing takes its place.
      void closing.quietly(() => next?.close(), {
        area: 'graphdb',
        tech: 'neo4j',
        what: 'unused new driver',
      });
    }
    void closing.quietly(() => native.close(), {
      area: 'graphdb',
      tech: 'neo4j',
      what: 'timed-out driver',
    });
  }

  /**
   * Closes a session; one whose request got no answer is closed without waiting, since its close
   * would wait for that answer too.
   */
  private async _closeSession(session: Session, isLost: boolean): Promise<void> {
    if (isLost) {
      void closing.quietly(() => session.close(), {
        area: 'graphdb',
        tech: 'neo4j',
        what: 'session',
      });
      return;
    }
    await session.close();
  }

  /** The unique constraint on the key of the records. */
  protected override async prepareRecords(native: Driver): Promise<void> {
    await this.run(native, RECORD_QUERIES.constraint);
  }

  protected async readRecord(native: Driver, key: string): Promise<string | undefined> {
    const rows = await this.run<{ value: unknown }>(native, RECORD_QUERIES.read, { key });
    const value = rows[0]?.value;
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * A missing record is written with a `CREATE` that the unique constraint stops for a second
   * taker; a present one is changed or deleted under its write lock (`RECORD_QUERIES`).
   */
  protected async writeRecordIf(
    native: Driver,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    if (expected === undefined && next === undefined) {
      // Removing a missing record: nothing to write, true while it is still missing.
      return (await this.readRecord(native, key)) === undefined;
    }
    const query =
      expected === undefined
        ? RECORD_QUERIES.create
        : next === undefined
          ? RECORD_QUERIES.remove
          : RECORD_QUERIES.update;
    try {
      const rows = await this.run<RecordWritten>(native, query, {
        key,
        ...(expected === undefined ? {} : { expected }),
        ...(next === undefined ? {} : { next }),
      });
      return (rows[0]?.written ?? 0) > 0;
    } catch (e) {
      if (this.isRecordTaken(e)) {
        return false;
      }
      throw e;
    }
  }

  /**
   * Whether a failed record query means another writer was first: the unique constraint stopped a
   * second `CREATE`, or the node was deleted by the writer whose lock it waited for.
   */
  protected isRecordTaken(e: unknown): boolean {
    return (
      this.errorClassOf(e) === GraphConstraintError ||
      this.codeOf(e) === 'Neo.ClientError.Statement.EntityNotFound'
    );
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    const code = this.codeOf(e);
    if (code === undefined) {
      return undefined;
    }
    return (
      DRIVER_CODES[code] ?? CODES[code] ?? PREFIXES.find(([prefix]) => code.startsWith(prefix))?.[1]
    );
  }

  /** The `code` of an error of neo4j-driver: a code of the server or of the driver. */
  protected codeOf(e: unknown): string | undefined {
    if (typeof e !== 'object' || e === null || !('code' in e)) {
      return undefined;
    }
    return typeof e.code === 'string' ? e.code : undefined;
  }

  /**
   * The parameters as Bolt needs them: a JS number is sent as a Float, which `LIMIT $n`, `SKIP $n`,
   * `range(...)` and integer properties refuse, so every safe integer becomes an Integer of
   * neo4j-driver, in arrays and plain objects too. Other numbers stay Floats.
   */
  private _paramsOf(params: GraphParams | undefined): Record<string, unknown> {
    return params === undefined ? {} : (this._valueOf(params) as Record<string, unknown>);
  }

  /** One parameter value with its safe integers turned into Integers. */
  private _valueOf(value: unknown): unknown {
    if (typeof value === 'number') {
      return Number.isSafeInteger(value) ? this._neo4j.int(value) : value;
    }
    if (Array.isArray(value)) {
      return value.map((v) => this._valueOf(v));
    }
    if (typeof value === 'object' && value !== null) {
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto === Object.prototype || proto === null) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this._valueOf(v)]));
      }
    }
    return value;
  }

  /**
   * A row of the driver as the caller gets it. The driver reads integers whole (as `Integer`), and
   * the row turns them into JS values by the org's rule (IEEE 754: integers beyond 2^53 come as
   * text): a safe integer is a number, a larger or smaller one the string of its digits, in lists,
   * maps and the properties of nodes, relationships and paths too. The fields of temporal and
   * spatial values stay numbers, as the driver gives them with `disableLosslessIntegers`. With
   * `.native({ disableLosslessIntegers: false })` the `Integer`s are kept; with
   * `disableLosslessIntegers: true` or `useBigInt` the driver's own numbers or bigints come as
   * they are.
   */
  private _rowOf(row: Record<string, unknown>): unknown {
    return this._keepsIntegers ? row : this._resultOf(row);
  }

  /** One value of a row with its `Integer`s turned into numbers, or strings beyond 2^53. */
  private _resultOf(value: unknown): unknown {
    if (this._neo4j.isInt(value)) {
      return value.inSafeRange() ? value.toNumber() : value.toString();
    }
    if (Array.isArray(value)) {
      return value.map((v) => this._resultOf(v));
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this._resultOf(v)]));
    }
    if (
      this._neo4j.isNode(value) ||
      this._neo4j.isRelationship(value) ||
      this._neo4j.isUnboundRelationship(value) ||
      this._neo4j.isPath(value) ||
      this._neo4j.isPathSegment(value)
    ) {
      return this._cloneOf(value, (v) => this._resultOf(v), false);
    }
    if (this._isTemporalOrSpatial(value)) {
      // As neo4j-driver builds them with `disableLosslessIntegers`: each Integer field a number.
      return this._cloneOf(value, (v) => (this._neo4j.isInt(v) ? v.toNumberOrInfinity() : v), true);
    }
    return value;
  }

  private _isTemporalOrSpatial(value: object): boolean {
    return (
      this._neo4j.isDate(value) ||
      this._neo4j.isDateTime(value) ||
      this._neo4j.isLocalDateTime(value) ||
      this._neo4j.isLocalTime(value) ||
      this._neo4j.isTime(value) ||
      this._neo4j.isDuration(value) ||
      this._neo4j.isPoint(value)
    );
  }

  /** A copy of a value of the driver, of its class, with each own field turned by `turn`. */
  private _cloneOf(value: object, turn: (v: unknown) => unknown, isFrozen: boolean): object {
    const clone = Object.create(Object.getPrototypeOf(value) as object | null) as Record<
      string,
      unknown
    >;
    for (const [k, v] of Object.entries(value)) {
      clone[k] = turn(v);
    }
    return isFrozen ? Object.freeze(clone) : clone;
  }

  /**
   * The driver config: `.native(...)` with the options over it. The driver reads integers whole
   * (`_rowOf` turns them); `.native({ disableLosslessIntegers, useBigInt })` still wins.
   */
  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes with TLS and the certificate verified (`neo4j+s://`, `bolt+s://`, or a plain scheme with
   * `encrypted`, the default there), unless it has an exception (`insecure`). `+ssc` schemes and
   * `trust: 'TRUST_ALL_CERTIFICATES'` take any certificate, so they count as `unverified`.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: GraphdbNeo4jOptions): void {
    const prefix = `GRAPHDB_${this.tech.toUpperCase()}`;
    this.checkTransport(options, {
      tls: this._tlsOf(options.url, this._library),
      hasCredentials: options.user !== undefined,
      setting: `${prefix}_URL (neo4j+s:// or bolt+s://), the encrypted and trust of .native(...), or ${prefix}_INSECURE_REASON`,
    });
  }

  /** How a connection to `url` with the config `own` is protected, as the driver will open it. */
  private _tlsOf(url: string, own: Config): TransportTls {
    if (/^[a-z0-9]+\+s:/i.test(url)) {
      return 'verified';
    }
    if (/^[a-z0-9]+\+ssc:/i.test(url)) {
      return 'unverified';
    }
    if (!this._isEncrypted(url, own)) {
      return 'none';
    }
    return own.trust === 'TRUST_ALL_CERTIFICATES' ? 'unverified' : 'verified';
  }

  /**
   * Whether a plain scheme (`neo4j://`, `bolt://`) goes encrypted: `encrypted` of `.native(...)`;
   * when missing, on off loopback and off on loopback.
   */
  private _isEncrypted(url: string, own: Config): boolean {
    if (own.encrypted !== undefined) {
      return own.encrypted === true || own.encrypted === 'ENCRYPTION_ON';
    }
    return !transportPolicy.isLoopback(url);
  }

  private _configOf(options: GraphdbServerOptions, own: Config, isFirst = true): Config {
    // A plain scheme off loopback goes encrypted with the system's CAs by default (common-1660); a
    // `+s` or `+ssc` scheme takes no `encrypted` (neo4j-driver refuses both).
    const encrypted: { readonly encrypted?: boolean } =
      own.encrypted === undefined &&
      !/^[a-z0-9]+\+(s|ssc):/i.test(options.url) &&
      this._isEncrypted(options.url, own)
        ? { encrypted: true }
        : {};
    const leyyo: Config = {
      ...encrypted,
      ...(options.pool?.max === undefined ? {} : { maxConnectionPoolSize: options.pool.max }),
      ...(options.connectTimeoutMs === undefined
        ? {}
        : { connectionTimeout: options.connectTimeoutMs }),
    };
    if (isFirst) {
      this.warnOverridden(own, leyyo);
    }
    // Config is a class in neo4j-driver's types; its fields are plain values.
    return Object.assign({}, own, leyyo);
  }
}
