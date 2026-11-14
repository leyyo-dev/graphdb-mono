import { randomUUID } from 'node:crypto';
import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  GraphTimeoutError,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphNativeTransaction,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import { GraphdbGremlinConfig, type GraphdbGremlinOptions } from './config/gremlin.config.ts';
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
  429: GraphTimeoutError,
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
 * gremlin: `GraphdbGremlin.create().configure(GRAPHDB_GREMLIN_CONFIG).attach()` reads
 * `GRAPHDB_GREMLIN_*`, `.configure({ url: 'ws://db:8182/gremlin' })` takes the options.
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
  }

  protected async open(): Promise<GremlinClient> {
    const options = this.resolved();
    const client = new gremlin.driver.Client(options.url, this._optionsOf(options, this._library));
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
    const { queryTimeoutMs } = this.resolved();
    const options =
      queryTimeoutMs === undefined
        ? undefined
        : ({ evaluationTimeout: queryTimeoutMs } as gremlin.driver.RequestOptions);
    const result = (await native.submit(query, { ...params }, options)) as gremlin.driver.ResultSet;
    return result.toArray() as R[];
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
          database: this.name,
          tech: this.tech,
          hint: 'A Gremlin transaction needs a graph that has them (JanusGraph, Neptune, TinkerTransactionGraph); the plain TinkerGraph answers supportsTransactions() with false.',
          fix: 'Run the queries one by one with execute, or serve a graph with transactions (conf/gremlin-server-transaction.yaml of Gremlin Server for TinkerTransactionGraph).',
        },
      );
    }
    const options = this.resolved();
    const session = new gremlin.driver.Client(options.url, {
      ...this._optionsOf(options, this._library),
      session: randomUUID(),
    });
    try {
      await session.open();
    } catch (e) {
      // A session that could not open is closed too, so its socket never stays behind.
      await session.close().catch(() => undefined);
      throw e;
    }
    let isClosed = false;
    const end = async (script: string): Promise<void> => {
      if (isClosed) {
        return;
      }
      try {
        await session.submit(script);
      } finally {
        isClosed = true;
        await session.close().catch(() => undefined);
      }
    };
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        this.run<R>(session, query, params),
      commit: () => end('g.tx().commit()'),
      rollback: () => end('g.tx().rollback()'),
    };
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
    if (code !== undefined && NETWORK_CODES.has(code)) {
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
      known = native.submit('graph.features().graph().supportsTransactions()').then(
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
    const leyyo: GremlinClientOptions =
      graph.user === undefined
        ? {}
        : {
            authenticator: new gremlin.driver.auth.PlainTextSaslAuthenticator(
              graph.user,
              graph.password ?? '',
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
