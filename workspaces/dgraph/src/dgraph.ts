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
import dgraph from 'dgraph-js';
import type { DgraphClient } from 'dgraph-js';

/** The connection options of dgraph-js, the query parameters of its connection string. */
export interface DgraphConnectOptions {
  /** `disable` (the default), `require` (TLS, any certificate) or `verify-ca`. */
  readonly sslmode?: 'disable' | 'require' | 'verify-ca';
  /** An API key of Dgraph Cloud. */
  readonly apikey?: string;
  /** A bearer token. */
  readonly bearertoken?: string;
}

/** Options a Dgraph setup collects, by setup method. */
export interface DgraphSetupOptions extends GraphSetupOptions {
  readonly dgraph?: DgraphConnectOptions;
}

/** The setup of `DgraphDatabase`: `.graph(...)`, `.dgraph(...)`, `.attach()`. */
export class DgraphSetup extends GraphSetup<DgraphDatabase, GraphOptions, DgraphSetupOptions> {
  /** The connection options of dgraph-js: TLS, an API key or a bearer token. */
  dgraph(options: DgraphConnectOptions): this {
    return this.set('dgraph', options);
  }
}

/** gRPC status codes. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  [dgraph.grpc.status.ABORTED]: GraphConflictError,
  [dgraph.grpc.status.DEADLINE_EXCEEDED]: GraphUnavailableError,
  [dgraph.grpc.status.UNAVAILABLE]: GraphUnavailableError,
  [dgraph.grpc.status.RESOURCE_EXHAUSTED]: GraphUnavailableError,
  [dgraph.grpc.status.UNAUTHENTICATED]: GraphAuthenticationError,
  [dgraph.grpc.status.PERMISSION_DENIED]: GraphAuthenticationError,
  [dgraph.grpc.status.INVALID_ARGUMENT]: GraphQueryError,
};

/** Messages of Dgraph, which gives most of its errors the status UNKNOWN. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/duplicate value|unique/i, GraphConstraintError],
  [/transaction has been aborted|conflict/i, GraphConflictError],
  [/failed to sign in|unauthenticated|invalid username or password/i, GraphAuthenticationError],
  [/while lexing|while parsing|expected|unrecognized|not defined|invalid/i, GraphQueryError],
];

/**
 * A Dgraph database through dgraph-js, on gRPC:
 * `DgraphDatabase.create('kg').graph({ url: 'dgraph://db:9080' }).attach()`. `execute` runs a
 * read-only DQL query with `$name` parameters, declared in the query and sent as strings; its one
 * row is the JSON of the answer. Mutations, upserts and schema changes go through `native`.
 * The pool and the connect timeout are gRPC's own, so `pool` and `connectTimeoutMs` are not used.
 */
export class DgraphDatabase extends GraphDatabase<DgraphClient> {
  protected readonly pingQuery: string = '{ q(func: uid(0x1)) { uid } }';
  private readonly _url: string;
  private readonly _queryTimeoutMs: number | undefined;

  /** The setup of a Dgraph database. */
  static create(name?: string): DgraphSetup {
    return new DgraphSetup(name, (o, n) => new DgraphDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<DgraphSetupOptions>) {
    super('dgraph', name);
    // attach() checks that .graph(...) was called.
    const graph = options.graph ?? { url: '' };
    this._queryTimeoutMs = graph.queryTimeoutMs;
    this._url = this._urlOf(graph, options.dgraph ?? {});
  }

  protected async open(): Promise<DgraphClient> {
    const client = await dgraph.open(this._url);
    try {
      await client.anyClient().checkVersion(new dgraph.Check());
    } catch (e) {
      client.close();
      throw e;
    }
    return client;
  }

  protected shut(native: DgraphClient): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  protected async run<R>(native: DgraphClient, query: string, params?: GraphParams): Promise<R[]> {
    const vars = Object.fromEntries(
      Object.entries(params ?? {}).map(([k, v]) => [k.startsWith('$') ? k : `$${k}`, String(v)]),
    );
    const options =
      this._queryTimeoutMs === undefined
        ? undefined
        : { deadline: Date.now() + this._queryTimeoutMs };
    const response = await native
      .newTxn({ readOnly: true })
      .queryWithVars(query, vars, undefined, options);
    return [response.getJson() as R];
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (e === dgraph.ERR_ABORTED) {
      return GraphConflictError;
    }
    const status =
      typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'number'
        ? e.code
        : undefined;
    const byStatus = status === undefined ? undefined : STATUSES[status];
    if (byStatus !== undefined) {
      return byStatus;
    }
    if (e instanceof Error) {
      return MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
    }
    return undefined;
  }

  /** The connection string of dgraph-js: the URL with the credentials and `.dgraph(...)`. */
  private _urlOf(graph: GraphOptions, own: DgraphConnectOptions): string {
    let parsed: URL;
    try {
      parsed = new URL(graph.url);
    } catch {
      return graph.url;
    }
    if (graph.user !== undefined) {
      parsed.username = encodeURIComponent(graph.user);
      parsed.password = encodeURIComponent(graph.password ?? '');
    }
    for (const [key, value] of Object.entries(own)) {
      if (value !== undefined) {
        parsed.searchParams.set(key, String(value));
      }
    }
    if (graph.pool !== undefined || graph.connectTimeoutMs !== undefined) {
      logger.named(this).warn('Dgraph does not use pool and connectTimeoutMs of .graph(...)', {
        database: this.name,
      });
    }
    return parsed.href;
  }
}
