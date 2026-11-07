import { DeveloperError } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabase,
  GraphQueryError,
  GraphSetup,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphOptions,
  type GraphParams,
  type GraphSetupOptions,
} from '@leyyo/graphdb';
import { ArcadeLanguageItems, type ArcadeLanguage } from './arcade-language.ts';
import { ArcadeClient, type ArcadeFailure } from './client.ts';

/** The options of `.arcade(...)`. */
export interface ArcadeOptions {
  /** The language of `execute`; `sql` when missing. */
  readonly language?: ArcadeLanguage;
}

/** The options of `.graph(...)` for ArcadeDB: the database is required. */
export interface ArcadeGraphOptions extends GraphOptions {
  /** The database on the server. */
  readonly database: string;
}

/** Options an ArcadeDB setup collects, by setup method. */
export interface ArcadeSetupOptions extends GraphSetupOptions<ArcadeGraphOptions> {
  readonly arcade?: ArcadeOptions;
}

/** The setup of `ArcadeDatabase`: `.graph(...)`, `.arcade(...)`, `.attach()`. */
export class ArcadeSetup extends GraphSetup<
  ArcadeDatabase,
  ArcadeGraphOptions,
  ArcadeSetupOptions
> {
  /** The options of ArcadeDB's HTTP API: the language of `execute`. */
  arcade(options: ArcadeOptions): this {
    return this.set('arcade', options);
  }
}

/** The last part of the Java class of an exception on the server. */
const EXCEPTIONS: Readonly<Record<string, GraphErrorClass>> = {
  DuplicatedKeyException: GraphConstraintError,
  ConcurrentModificationException: GraphConflictError,
  NeedRetryException: GraphConflictError,
  LockException: GraphConflictError,
  TimeoutException: GraphUnavailableError,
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
  408: GraphUnavailableError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphUnavailableError,
};

/** The ping of each language. */
const PINGS: Readonly<Partial<Record<ArcadeLanguage, string>>> = {
  cypher: 'RETURN 1',
  opencypher: 'RETURN 1',
  gremlin: 'g.inject(1)',
};

/**
 * An ArcadeDB database through its HTTP API:
 * `ArcadeDatabase.create('kg').graph({ url: 'http://db:2480', database: 'kg', user, password }).attach()`.
 * `execute` runs a command in the language of `.arcade(...)` (`sql` by default) with named
 * parameters (`:name` in SQL, `$name` in Cypher); the rows are the `result` of the answer.
 * `native` is an `ArcadeClient`, which runs in any language. Requests are single HTTP calls, so
 * `pool` and `connectTimeoutMs` are not used.
 */
export class ArcadeDatabase extends GraphDatabase<ArcadeClient> {
  protected readonly pingQuery: string;
  private readonly _graph: ArcadeGraphOptions;
  private readonly _language: ArcadeLanguage;

  /** The setup of an ArcadeDB database. */
  static create(name?: string): ArcadeSetup {
    return new ArcadeSetup(name, (o, n) => new ArcadeDatabase(n, o));
  }

  /** @throws {DeveloperError} `leyyo.graphdb.arcade.unknown-language`. */
  protected constructor(name: string | undefined, options: Readonly<ArcadeSetupOptions>) {
    super('arcade', name);
    // attach() checks that .graph(...) was called.
    this._graph = options.graph ?? { url: '', database: '' };
    this._language = options.arcade?.language ?? 'sql';
    if (!(ArcadeLanguageItems as readonly string[]).includes(this._language)) {
      throw new DeveloperError(
        'leyyo.graphdb.arcade.unknown-language',
        'An unknown language of ArcadeDB',
        {
          database: this.name,
          language: this._language,
        },
      );
    }
    this.pingQuery = PINGS[this._language] ?? 'SELECT 1';
  }

  protected async open(): Promise<ArcadeClient> {
    const graph = this._graph;
    const client = new ArcadeClient({
      url: graph.url,
      database: graph.database,
      language: this._language,
      ...(graph.user === undefined ? {} : { user: graph.user }),
      ...(graph.password === undefined ? {} : { password: graph.password }),
      ...(graph.queryTimeoutMs === undefined ? {} : { timeoutMs: graph.queryTimeoutMs }),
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

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (this._isFailure(e)) {
      const exception = e.exception?.split('.').pop();
      return (exception === undefined ? undefined : EXCEPTIONS[exception]) ?? STATUSES[e.status];
    }
    if (e instanceof Error) {
      // fetch fails with a TypeError for a network failure; AbortSignal.timeout with a TimeoutError.
      return e.name === 'TimeoutError' || e.name === 'AbortError' || e.message === 'fetch failed'
        ? GraphUnavailableError
        : undefined;
    }
    return undefined;
  }

  /** Whether a value is a failed answer of the server. */
  private _isFailure(e: unknown): e is ArcadeFailure {
    return typeof e === 'object' && e !== null && !(e instanceof Error) && 'status' in e;
  }
}
