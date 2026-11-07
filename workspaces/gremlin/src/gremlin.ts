import { logger } from '@leyyo/core';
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
import gremlin from 'gremlin';

/** The client of gremlin. */
type GremlinClient = gremlin.driver.Client;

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

/** Options a Gremlin setup collects, by setup method. */
export interface GremlinSetupOptions extends GraphSetupOptions {
  readonly gremlin?: GremlinClientOptions;
}

/** The setup of `GremlinDatabase`: `.graph(...)`, `.gremlin(...)`, `.attach()`. */
export class GremlinSetup extends GraphSetup<GremlinDatabase, GraphOptions, GremlinSetupOptions> {
  /**
   * The options of gremlin's `Client` (`traversalSource`, `mimeType`, `headers`, ...). Where
   * `.graph(...)` sets the same thing, `.graph(...)` wins and a warning is logged at attach.
   */
  gremlin(options: GremlinClientOptions): this {
    return this.set('gremlin', options);
  }
}

/** Status codes of a Gremlin Server answer. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  407: GraphAuthenticationError,
  429: GraphUnavailableError,
  497: GraphQueryError,
  498: GraphQueryError,
  499: GraphQueryError,
  595: GraphUnavailableError,
  597: GraphQueryError,
  598: GraphUnavailableError,
};

/** Messages that tell more than the status: the providers give their own exceptions in them. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [
    /already exists|uniqueness constraint|SchemaViolation|ConstraintViolation|duplicate/i,
    GraphConstraintError,
  ],
  [/ConcurrentModification|LockingException|lock|conflict/i, GraphConflictError],
];

/** Error codes of Node.js sockets. */
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'EPIPE',
]);

/**
 * A database behind a Gremlin Server (JanusGraph, TinkerGraph, Cosmos DB, Neptune) through
 * gremlin: `GremlinDatabase.create('kg').graph({ url: 'ws://db:8182/gremlin' }).attach()`.
 * `execute` submits a Gremlin script with its parameters as bindings; the rows are the items of
 * the result set, as gremlin gives them (a `Map` for `valueMap()` and `project()`). The client
 * has one WebSocket connection, so `pool` and `connectTimeoutMs` are not used.
 */
export class GremlinDatabase extends GraphDatabase<GremlinClient> {
  protected readonly pingQuery: string = 'g.inject(1)';
  private readonly _url: string;
  private readonly _options: GremlinClientOptions;
  private readonly _queryTimeoutMs: number | undefined;

  /** The setup of a Gremlin database. */
  static create(name?: string): GremlinSetup {
    return new GremlinSetup(name, (o, n) => new GremlinDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<GremlinSetupOptions>) {
    super('gremlin', name);
    // attach() checks that .graph(...) was called.
    const graph = options.graph ?? { url: '' };
    this._url = graph.url;
    this._queryTimeoutMs = graph.queryTimeoutMs;
    this._options = this._optionsOf(graph, options.gremlin ?? {});
  }

  protected async open(): Promise<GremlinClient> {
    const client = new gremlin.driver.Client(this._url, this._options);
    try {
      await client.open();
      await client.submit(this.pingQuery);
    } catch (e) {
      await client.close().catch(() => undefined);
      throw e;
    }
    return client;
  }

  protected async shut(native: GremlinClient): Promise<void> {
    await native.close();
  }

  protected async run<R>(native: GremlinClient, query: string, params?: GraphParams): Promise<R[]> {
    const options =
      this._queryTimeoutMs === undefined
        ? undefined
        : ({ evaluationTimeout: this._queryTimeoutMs } as gremlin.driver.RequestOptions);
    const result = (await native.submit(query, { ...params }, options)) as gremlin.driver.ResultSet;
    return result.toArray() as R[];
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    const byMessage = MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
    const status = 'statusCode' in e && typeof e.statusCode === 'number' ? e.statusCode : undefined;
    if (status !== undefined) {
      return status === 401 || status === 407
        ? GraphAuthenticationError
        : (byMessage ?? STATUSES[status]);
    }
    const code = 'code' in e && typeof e.code === 'string' ? e.code : undefined;
    if (code !== undefined && NETWORK_CODES.has(code)) {
      return GraphUnavailableError;
    }
    return byMessage;
  }

  /** The client options: `.gremlin(...)` with the options of `.graph(...)` over it. */
  private _optionsOf(graph: GraphOptions, own: GremlinClientOptions): GremlinClientOptions {
    const leyyo: GremlinClientOptions =
      graph.user === undefined
        ? {}
        : {
            authenticator: new gremlin.driver.auth.PlainTextSaslAuthenticator(
              graph.user,
              graph.password ?? '',
            ),
          };
    if (leyyo.authenticator !== undefined && own.authenticator !== undefined) {
      logger.named(this).warn('The authenticator of .gremlin(...) is overridden by .graph(...)', {
        database: this.name,
      });
    }
    if (graph.pool !== undefined || graph.connectTimeoutMs !== undefined) {
      logger.named(this).warn('Gremlin does not use pool and connectTimeoutMs of .graph(...)', {
        database: this.name,
      });
    }
    return { traversalSource: 'g', ...own, ...leyyo };
  }
}
