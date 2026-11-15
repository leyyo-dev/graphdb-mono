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
      const language = settings.options.language ?? 'sql';
      if (!(ArcadeLanguageItems as readonly string[]).includes(language)) {
        throw new DeveloperError(
          'leyyo.graphdb.arcade.unknown-language',
          'An unknown language of ArcadeDB',
          {
            database: this.name,
            language,
            hint: `execute runs in one language of ArcadeDB's HTTP API: ${ArcadeLanguageItems.join(', ')}.`,
            fix: "Give one of them in the options, e.g. GraphdbArcade.configure({ url, database, user, password, language: 'cypher' }), or leave it out for sql.",
          },
        );
      }
    }
  }

  /** The query of the health check, in the language of the connection. */
  protected get pingQuery(): string {
    return PINGS[this._language()] ?? 'SELECT 1';
  }

  protected async open(): Promise<ArcadeClient> {
    const graph = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(graph);
    const client = new ArcadeClient({
      url: graph.url,
      database: graph.database,
      language: this._language(),
      ...(graph.user === undefined ? {} : { user: graph.user }),
      ...(graph.password === undefined ? {} : { password: graph.password }),
      ...(queryTimeoutMs === undefined ? {} : { timeoutMs: queryTimeoutMs }),
      mapError: (e, op) => this.mapError(e, op),
    });
    await client.query('SELECT 1', undefined, { language: 'sql', op: 'connect' });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected run<R>(native: ArcadeClient, query: string, params?: GraphParams): Promise<R[]> {
    return native.command<R>(query, params, { op: 'execute' });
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
    if (e instanceof Error) {
      // AbortSignal.timeout fails one request with a TimeoutError; fetch fails with a TypeError for
      // a network failure ('fetch failed'), and so does reading a body whose connection broke
      // ('terminated').
      return e.name === 'TimeoutError'
        ? GraphTimeoutError
        : e.name === 'AbortError' || e.message === 'fetch failed' || e.message === 'terminated'
          ? GraphUnavailableError
          : undefined;
    }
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
