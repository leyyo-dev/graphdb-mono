import type { HookSet } from '@leyyo/core';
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
  type GraphTransactionOptions,
  type GraphdbServerOptions,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import type { Database } from 'arangojs';
import type { ConfigOptions } from 'arangojs/configuration';
import { arangoLibrary } from './arango-library.ts';
import { GraphdbArangoConfig, type GraphdbArangoOptions } from './config/arango.config.ts';

/** An error of an answer of ArangoDB, as arangojs marks it (`isArangoError` of `arangojs/errors`). */
interface ArangoAnswerError {
  readonly errorNum: number;
  readonly code?: number | undefined;
}

/**
 * The setup of `GraphdbArango`: `.configure(...)`, `.native(...)` with the config of arangojs
 * (`loadBalancingStrategy`, `agentOptions`, ...; where the options set the same thing, they win),
 * `.attach()`.
 */
export class GraphdbArangoSetup extends GraphdbSetup<
  GraphdbArango,
  GraphdbArangoOptions,
  GraphdbArangoOptions,
  ConfigOptions
> {}

/** Error numbers of ArangoDB (`errorNum`). */
const ERROR_NUMS: Readonly<Record<number, GraphErrorClass>> = {
  11: GraphAuthenticationError, // forbidden
  18: GraphConflictError, // lock timeout
  21: GraphTimeoutError, // request timeout
  29: GraphConflictError, // deadlock
  503: GraphUnavailableError, // shutting down
  1200: GraphConflictError, // write-write conflict
  1203: GraphQueryError, // collection or view not found
  1210: GraphConstraintError, // unique constraint violated
  1228: GraphQueryError, // database not found
  1500: GraphTimeoutError, // query killed (max runtime)
};

/** The collection of the records (`getRecord`, `setRecordIf`). */
const RECORDS = 'leyyo_graphdb_records';

/** How many seconds a streaming cursor outlives the idle limit of its stream on the server. */
const CURSOR_TTL_GRACE_S = 5;

/** The error number of a unique constraint violation (an insert of a key that exists). */
const UNIQUE_VIOLATED = 1210;

/** The error number of a duplicate collection name (another process created it first). */
const DUPLICATE_NAME = 1207;

/** HTTP statuses of a response without an error number of ArangoDB. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  408: GraphTimeoutError,
  429: GraphQuotaError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphTimeoutError,
};

/**
 * An ArangoDB database through arangojs:
 * `GraphdbArango.create().configure(GRAPHDB_ARANGO_CONFIG).attach()` reads `GRAPHDB_ARANGO_*`,
 * `.configure({ url, database: 'social', user, password })` takes the options.
 * Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of
 * the cursor. arangojs opens no connection of its own, so `connectTimeoutMs` is not used.
 * Integers beyond 2^53 lose digits: arangojs parses answers with `Response.json()` and has no
 * parse hook; store them as strings or return `TO_STRING(...)` from the query.
 */
export class GraphdbArango extends GraphdbBase<Database, GraphdbArangoOptions> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _library: ConfigOptions;

  /** The setup of an ArangoDB database. */
  static create(name?: string): GraphdbArangoSetup {
    return new GraphdbArangoSetup(
      name,
      (settings, n, library, hooks) => new GraphdbArango(n, settings, library, hooks),
      GraphdbArangoConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbArangoOptions, GraphdbArangoOptions>,
    library: ConfigOptions | undefined,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('arango', name, settings, library, hooks);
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
  protected override toOptions(values: GraphdbArangoOptions): GraphdbArangoOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` must be `https://` with the certificate verified, unless the connection has an exception
   * (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: GraphdbArangoOptions): void {
    this.checkTransport(options, {
      tls: !/^https:/i.test(options.url)
        ? 'none'
        : this._isUnverified(this._library.agentOptions)
          ? 'unverified'
          : 'verified',
      hasCredentials: options.user !== undefined || this._library.auth !== undefined,
      setting: 'GRAPHDB_ARANGO_URL (https://), or GRAPHDB_ARANGO_INSECURE_REASON',
    });
  }

  /** Whether undici's agent options of `.native({ agentOptions })` turn the certificate check off. */
  private _isUnverified(agentOptions: unknown): boolean {
    const given = agentOptions as
      | {
          readonly rejectUnauthorized?: unknown;
          readonly connect?: { readonly rejectUnauthorized?: unknown };
        }
      | undefined;
    return given?.rejectUnauthorized === false || given?.connect?.rejectUnauthorized === false;
  }

  /**
   * Loads arangojs (an application whose connection never opens never loads it), creates the
   * client and checks that the server answers.
   */
  protected async open(signal?: AbortSignal): Promise<Database> {
    signal?.throwIfAborted();
    const { Database } = await arangoLibrary.load();
    signal?.throwIfAborted();
    const options = this._configOf(this.resolved(), this._library);
    let isOpening = true;
    const beforeRequest: ConfigOptions['beforeRequest'] = (request) => {
      if (!isOpening || signal === undefined) {
        return options.beforeRequest?.(request);
      }
      signal.throwIfAborted();
      return Promise.resolve(options.beforeRequest?.(request)).then(() => {
        signal.throwIfAborted();
      });
    };
    const db = new Database(signal === undefined ? options : { ...options, beforeRequest });
    const close = (): void => {
      db.close();
    };
    signal?.addEventListener('abort', close, { once: true });
    try {
      await db.version();
      signal?.throwIfAborted();
      return db;
    } catch (e) {
      close();
      throw e;
    } finally {
      isOpening = false;
      signal?.removeEventListener('abort', close);
    }
  }

  protected shut(native: Database): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  protected async run<R>(native: Database, query: string, params?: GraphParams): Promise<R[]> {
    const cursor = await native.query<R>(query, { ...params }, this._queryOptions());
    return cursor.all();
  }

  /**
   * The items of a streaming cursor (`stream: true`: the server computes the answer as it is read,
   * never whole), `streamBatchRows` at a time (`batchSize`); the next batch is asked for only when
   * the reader took the last one. The cursor is killed when the reader breaks off or a read fails;
   * one read to its end is removed by the server.
   * @returns The items of the cursor, one by one.
   */
  protected override streamRows<R>(
    native: Database,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    return this._cursorRows<R>(native, query, params, (work) => work());
  }

  /**
   * The items of a streaming cursor, each request to the server made through `step` (as it is for
   * a query of the connection, `trx.step` for one of a transaction).
   * @yields {R} Each item of the cursor.
   */
  private async *_cursorRows<R>(
    native: Database,
    query: string,
    params: GraphParams | undefined,
    step: <T>(work: () => Promise<T>) => Promise<T>,
  ): AsyncGenerator<R, void, undefined> {
    const batchRows = this.streamBatchRowsOf(this.resolved());
    const idleMs = this.streamIdleTimeoutOf(this.resolved());
    const cursor = await step(() =>
      native.query<R>(
        query,
        { ...params },
        {
          ...this._queryOptions(),
          stream: true,
          ...(batchRows === undefined ? {} : { batchSize: batchRows }),
          // The server drops a cursor nobody asked for `ttl` seconds (30 by default): it must
          // outlive a reader as slow as the stream allows (`streamIdleTimeoutMs`).
          ...(idleMs > 0
            ? { ttl: Math.max(30, Math.ceil(idleMs / 1000) + CURSOR_TTL_GRACE_S) }
            : {}),
        },
      ),
    );
    const batches = cursor.batches;
    try {
      while (batches.hasNext) {
        const batch = await step(() => batches.next());
        if (batch === undefined) {
          return;
        }
        yield* batch;
      }
    } finally {
      if (batches.hasMore) {
        // Broken off or failed with batches left on the server: the cursor is given back.
        await step(() => batches.kill()).catch(() => undefined);
      }
    }
  }

  /**
   * The limits of a query: ArangoDB kills it after `queryTimeoutMs` itself (`maxRuntime`, in whole
   * seconds; error 1500), and arangojs waits that long and a grace for the answer (`timeout`), so
   * a query is never left running on the server after the client gave up on it.
   */
  private _queryOptions(): { timeout?: number; maxRuntime?: number } {
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    return queryTimeoutMs === undefined
      ? {}
      : {
          maxRuntime: Math.ceil(queryTimeoutMs / 1000),
          timeout: this.clientTimeoutOf(Math.ceil(queryTimeoutMs / 1000) * 1000),
        };
  }

  /**
   * A stream transaction: ArangoDB locks the collections it writes when it begins, so they are
   * given (`transaction(work, { write: ['orders'] })`); others are read implicitly.
   */
  protected override async begin(
    native: Database,
    options: GraphTransactionOptions,
  ): Promise<GraphNativeTransaction> {
    const trx = await native.beginTransaction(
      { write: [...(options.write ?? [])], read: [...(options.read ?? [])] },
      { allowImplicit: true },
    );
    const queryOptions = this._queryOptions();
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        trx.step(async () => (await native.query<R>(query, { ...params }, queryOptions)).all()),
      stream: <R>(query: string, params?: GraphParams): AsyncIterable<R> =>
        this._cursorRows<R>(native, query, params, (work) => trx.step(work)),
      commit: async () => {
        await trx.commit();
      },
      rollback: async () => {
        await trx.abort();
      },
    };
  }

  /**
   * The records live in the document collection `leyyo_graphdb_records`, created when missing; a record
   * is a document whose `_key` is the record key (the key pattern of the base, letters, digits
   * and `:._-` up to 200 characters, is a valid `_key` as it is) and whose `value` is its value.
   */
  protected override async prepareRecords(native: Database): Promise<void> {
    const collection = native.collection(RECORDS);
    if (await collection.exists()) {
      return;
    }
    try {
      await native.createCollection(RECORDS);
    } catch (e) {
      // Another process created it at the same time.
      if (!(this._isArangoError(e) && e.errorNum === DUPLICATE_NAME)) {
        throw e;
      }
    }
  }

  protected async readRecord(native: Database, key: string): Promise<string | undefined> {
    const rows = await this.run<string>(
      native,
      'FOR d IN @@c FILTER d._key == @key RETURN d.value',
      { '@c': RECORDS, key },
    );
    return rows[0];
  }

  /**
   * A missing record is written by an insert (a unique-key violation means another writer took
   * it); a held one is updated or removed by one AQL statement filtered on its value, which is
   * atomic for one document (a write-write conflict, 1200, is `GraphConflictError`: `false`).
   */
  protected async writeRecordIf(
    native: Database,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    if (expected === undefined) {
      if (next === undefined) {
        // Removing a missing record: done only while it is still missing.
        return (await this.readRecord(native, key)) === undefined;
      }
      try {
        await this.run(native, 'INSERT { _key: @key, value: @next } INTO @@c', {
          '@c': RECORDS,
          key,
          next,
        });
        return true;
      } catch (e) {
        if (this._isArangoError(e) && e.errorNum === UNIQUE_VIOLATED) {
          return false;
        }
        throw e;
      }
    }
    const write = next === undefined ? 'REMOVE d IN @@c' : 'UPDATE d WITH { value: @next } IN @@c';
    const rows = await this.run<number>(
      native,
      `FOR d IN @@c FILTER d._key == @key AND d.value == @expected ${write} RETURN 1`,
      { '@c': RECORDS, key, expected, ...(next === undefined ? {} : { next }) },
    );
    return rows.length === 1;
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (this._isArangoError(e)) {
      return (
        ERROR_NUMS[e.errorNum] ??
        (e.errorNum >= 1501 && e.errorNum <= 1599 ? GraphQueryError : undefined) ??
        STATUSES[e.code ?? 0]
      );
    }
    // Before the library is loaded no error is one of its classes.
    const errors = arangoLibrary.errors;
    if (errors === undefined) {
      return undefined;
    }
    if (e instanceof errors.ResponseTimeoutError) {
      // The timeout of one query (queryTimeoutMs), not a broken connection.
      return GraphTimeoutError;
    }
    if (errors.isNetworkError(e)) {
      const status = 'code' in e && typeof e.code === 'number' ? e.code : undefined;
      return status === undefined ? GraphUnavailableError : STATUSES[status];
    }
    return undefined;
  }

  /** Whether `e` is an error of an answer of ArangoDB; read from its mark, without the library. */
  private _isArangoError(e: unknown): e is ArangoAnswerError {
    return (
      typeof e === 'object' &&
      e !== null &&
      (e as { isArangoError?: unknown }).isArangoError === true &&
      typeof (e as { errorNum?: unknown }).errorNum === 'number'
    );
  }

  /** The arangojs config: `.native(...)` with the options over it. */
  private _configOf(graph: GraphdbServerOptions, own: ConfigOptions): ConfigOptions {
    const login = this.loginOf(graph);
    const leyyo: ConfigOptions = {
      url: graph.url,
      ...(graph.database === undefined ? {} : { databaseName: graph.database }),
      ...(login === undefined ? {} : { auth: { username: login.user, password: login.password } }),
      ...(graph.pool?.max === undefined ? {} : { poolSize: graph.pool.max }),
    };
    this.warnOverridden(own, leyyo);
    // Every other request (the version of the open, begin, commit, abort, the next batch of a
    // cursor) waits at most the query ceiling and its grace, unless `.native(...)` says otherwise.
    const queryTimeoutMs = this.queryTimeoutOf(graph);
    const ceiling =
      own.timeout !== undefined || queryTimeoutMs === undefined
        ? {}
        : { timeout: this.clientTimeoutOf(queryTimeoutMs) };
    return { ...ceiling, ...own, ...leyyo };
  }
}
