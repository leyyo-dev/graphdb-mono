import { DeveloperError, type HookSet } from '@leyyo/core';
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
import { GraphdbArcadeConfig, type GraphdbArcadeOptions } from './config/arcade.config.ts';
import { ArcadeLanguageItems, type ArcadeLanguage } from './arcade-language.ts';
import { ArcadeClient, type ArcadeFailure } from './client.ts';

/** The setup of `GraphdbArcade`: `.configure(...)` and `.attach()`; it takes no `.native(...)`. */
export class GraphdbArcadeSetup extends GraphdbSetup<GraphdbArcade, GraphdbArcadeOptions> {}

/** The last part of the Java class of an exception on the server. */
const EXCEPTIONS: Readonly<Record<string, GraphErrorClass>> = {
  DuplicatedKeyException: GraphConstraintError,
  ConcurrentModificationException: GraphConflictError,
  NeedRetryException: GraphConflictError,
  LockException: GraphConflictError,
  TimeoutException: GraphTimeoutError,
  ServerSecurityException: GraphAuthenticationError,
  SecurityException: GraphAuthenticationError,
  CommandParsingException: GraphQueryError,
  CommandSQLParsingException: GraphQueryError,
  CommandExecutionException: GraphQueryError,
  ParseException: GraphQueryError,
  QueryParsingException: GraphQueryError,
  SchemaException: GraphQueryError,
  ValidationException: GraphQueryError,
  IllegalArgumentException: GraphQueryError,
  UnsupportedOperationException: GraphQueryError,
};

/** HTTP statuses of an answer whose exception tells nothing. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  408: GraphTimeoutError,
  429: GraphQuotaError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphTimeoutError,
};

/** The document type of the records (`getRecord`, `setRecordIf`). */
const RECORD_TYPE = 'LeyyoRecord';

/** The schema of the records, each part created when missing. */
const RECORD_SCHEMA: readonly string[] = [
  `CREATE DOCUMENT TYPE ${RECORD_TYPE} IF NOT EXISTS`,
  `CREATE PROPERTY ${RECORD_TYPE}.key IF NOT EXISTS STRING`,
  `CREATE PROPERTY ${RECORD_TYPE}.value IF NOT EXISTS STRING`,
  `CREATE INDEX IF NOT EXISTS ON ${RECORD_TYPE} (key) UNIQUE`,
];

/** The ping of each language. */
const PINGS: Readonly<Partial<Record<ArcadeLanguage, string>>> = {
  cypher: 'RETURN 1',
  opencypher: 'RETURN 1',
  gremlin: 'g.inject(1)',
};

/**
 * An ArcadeDB database through its HTTP API:
 * `GraphdbArcade.create().configure(GRAPHDB_ARCADE_CONFIG).attach()` reads `GRAPHDB_ARCADE_*`,
 * `.configure({ url: 'http://db:2480', database: 'kg', user, password })` takes the options.
 * `execute` runs a command in the `language` of the options (`sql` by default) with named
 * parameters (`:name` in SQL, `$name` in Cypher); the rows are the `result` of the answer.
 * `native` is an `ArcadeClient`, which runs in any language. Requests are single HTTP calls, so
 * `pool` and `connectTimeoutMs` are not used.
 */
export class GraphdbArcade extends GraphdbBase<ArcadeClient, GraphdbArcadeOptions> {
  /** The setup of an ArcadeDB database. */
  static create(name?: string): GraphdbArcadeSetup {
    return new GraphdbArcadeSetup(
      name,
      (settings, n, _native, hooks) => new GraphdbArcade(n, settings, hooks),
      GraphdbArcadeConfig,
    );
  }

  /** @throws {DeveloperError} `leyyo.graphdb.arcade.unknown-language` for options of code. */
  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbArcadeOptions, GraphdbArcadeOptions>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('arcade', name, settings, undefined, hooks);
    if ('options' in settings) {
      // Options given in code are checked at attach; a config section when it is read.
      this._checkTransport(settings.options);
      const language = settings.options.language ?? 'sql';
      if (!(ArcadeLanguageItems as readonly string[]).includes(language)) {
        throw new DeveloperError(
          'leyyo.graphdb.arcade.unknown-language',
          'An unknown language of ArcadeDB',
          {
            connection: this.name,
            driver: this.tech,
            language,
            hint: `execute runs in one language of ArcadeDB's HTTP API: ${ArcadeLanguageItems.join(', ')}.`,
            fix: "Give one of them in the options, e.g. GraphdbArcade.configure({ url, database, user, password, language: 'cypher' }), or leave it out for sql.",
          },
        );
      }
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: GraphdbArcadeOptions): GraphdbArcadeOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` must be `https://` with the certificate verified, unless the connection has an exception
   * (`insecure`).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: GraphdbArcadeOptions): void {
    this.checkTransport(options, {
      tls: /^https:/i.test(options.url) ? 'verified' : 'none',
      hasCredentials: options.user !== undefined,
      setting: 'GRAPHDB_ARCADE_URL (https://), or GRAPHDB_ARCADE_INSECURE_REASON',
    });
  }

  /** The query of the health check, in the language of the connection. */
  protected get pingQuery(): string {
    return PINGS[this._language()] ?? 'SELECT 1';
  }

  protected async open(signal?: AbortSignal): Promise<ArcadeClient> {
    const graph = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(graph);
    const client = new ArcadeClient({
      url: graph.url,
      database: graph.database,
      language: this._language(),
      name: this.name,
      insecure: graph.insecure,
      ...(graph.user === undefined ? {} : { user: graph.user }),
      ...(graph.password === undefined ? {} : { password: graph.password }),
      ...(queryTimeoutMs === undefined ? {} : { timeoutMs: queryTimeoutMs }),
      mapError: (e, op) => this.mapError(e, op),
    });
    await client.query('SELECT 1', undefined, { language: 'sql', op: 'connect', signal });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected run<R>(native: ArcadeClient, query: string, params?: GraphParams): Promise<R[]> {
    return native.command<R>(query, params, { op: 'execute' });
  }

  /**
   * ArcadeDB answers a command whole over HTTP (no cursor): the answer is read whole and its rows
   * given one by one; the errors of the client name the operation `stream`.
   * @yields {R} Each row of the answer.
   */
  protected override async *streamRows<R>(
    native: ArcadeClient,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    yield* await native.command<R>(query, params, { op: 'stream' });
  }

  /**
   * The document type `LeyyoRecord` of the records, with a UNIQUE index on `key`, created when
   * missing.
   */
  protected override async prepareRecords(native: ArcadeClient): Promise<void> {
    for (const command of RECORD_SCHEMA) {
      await native.command(command, undefined, { language: 'sql', op: 'set-record' });
    }
  }

  protected async readRecord(native: ArcadeClient, key: string): Promise<string | undefined> {
    const rows = await native.query<{ value?: unknown }>(
      `SELECT value FROM ${RECORD_TYPE} WHERE key = :key`,
      { key },
      { language: 'sql', op: 'get-record' },
    );
    const value = rows[0]?.value;
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * One SQL command, which ArcadeDB runs in a transaction of its own: an INSERT that the UNIQUE
   * index refuses for a taken key, or an UPDATE / DELETE that matches the expected value. Two
   * writers of the same record at once meet ArcadeDB's MVCC (`ConcurrentModificationException`,
   * a `GraphConflictError`), which the base turns into `false`.
   */
  protected async writeRecordIf(
    native: ArcadeClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const options = { language: 'sql', op: 'set-record' } as const;
    if (expected === undefined) {
      if (next === undefined) {
        // Removing a missing record: written when it is still missing.
        return (await this.readRecord(native, key)) === undefined;
      }
      try {
        await native.command(
          `INSERT INTO ${RECORD_TYPE} SET key = :key, value = :next`,
          { key, next },
          options,
        );
        return true;
      } catch (e) {
        if (e instanceof GraphConstraintError) {
          // The key is taken: the record is not missing.
          return false;
        }
        throw e;
      }
    }
    const rows = await native.command<{ count?: unknown }>(
      next === undefined
        ? `DELETE FROM ${RECORD_TYPE} WHERE key = :key AND value = :expected`
        : `UPDATE ${RECORD_TYPE} SET value = :next WHERE key = :key AND value = :expected`,
      next === undefined ? { key, expected } : { key, expected, next },
      options,
    );
    return Number(rows[0]?.count ?? 0) > 0;
  }

  /** A transaction of a session of the HTTP API (`/begin`, `/commit`, `/rollback`). */
  protected override async begin(native: ArcadeClient): Promise<GraphNativeTransaction> {
    const session = await native.begin();
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        native.command<R>(query, params, { op: 'transaction', session }),
      commit: () => native.commit(session),
      rollback: () => native.rollback(session),
    };
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (this._isFailure(e)) {
      const exception = e.exception?.split('.').pop();
      return (exception === undefined ? undefined : EXCEPTIONS[exception]) ?? STATUSES[e.status];
    }
    // A timeout or a broken connection of @leyyo/http is mapped in the base.
    return undefined;
  }

  /** Whether a value is a failed answer of the server. */
  private _isFailure(e: unknown): e is ArcadeFailure {
    return typeof e === 'object' && e !== null && !(e instanceof Error) && 'status' in e;
  }

  /** The language of `execute`. */
  private _language(): ArcadeLanguage {
    return this.resolved().language ?? 'sql';
  }
}
