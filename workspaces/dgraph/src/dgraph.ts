import { logger, type HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import dgraph from 'dgraph-js';
import type { DgraphClient } from 'dgraph-js';
import { GraphdbDgraphConfig, type GraphdbDgraphOptions } from './config/dgraph.config.ts';

/** The setup of `GraphdbDgraph`: `.configure(...)` and `.attach()`; it takes no `.native(...)`. */
export class GraphdbDgraphSetup extends GraphdbSetup<GraphdbDgraph, GraphdbDgraphOptions> {}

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
 * `GraphdbDgraph.create().configure(GRAPHDB_DGRAPH_CONFIG).attach()` reads `GRAPHDB_DGRAPH_*`,
 * `.configure({ url: 'dgraph://db:9080' })` takes the options. `execute` runs a
 * read-only DQL query with `$name` parameters, declared in the query and sent as strings; its one
 * row is the JSON of the answer. Mutations, upserts and schema changes go through `native`.
 * The pool and the connect timeout are gRPC's own, so `pool` and `connectTimeoutMs` are not used.
 */
export class GraphdbDgraph extends GraphdbBase<DgraphClient, GraphdbDgraphOptions> {
  protected readonly pingQuery: string = '{ q(func: uid(0x1)) { uid } }';
  /** The setup of a Dgraph database. */
  static create(name?: string): GraphdbDgraphSetup {
    return new GraphdbDgraphSetup(
      name,
      (settings, n, _native, hooks) => new GraphdbDgraph(n, settings, hooks),
      GraphdbDgraphConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbDgraphOptions, GraphdbDgraphOptions>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('dgraph', name, settings, undefined, hooks);
  }

  protected async open(): Promise<DgraphClient> {
    const client = await dgraph.open(this._urlOf(this.resolved()));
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
    const { queryTimeoutMs } = this.resolved();
    const options =
      queryTimeoutMs === undefined ? undefined : { deadline: Date.now() + queryTimeoutMs };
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
  private _urlOf(graph: GraphdbDgraphOptions): string {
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
    // The query parameters of dgraph-js's connection string.
    for (const [key, value] of [
      ['sslmode', graph.sslmode],
      ['apikey', graph.apiKey],
      ['bearertoken', graph.bearerToken],
    ] as const) {
      if (value !== undefined) {
        parsed.searchParams.set(key, value);
      }
    }
    if (graph.pool !== undefined || graph.connectTimeoutMs !== undefined) {
      logger.named(this).warn('Dgraph does not use pool and connectTimeoutMs of the options', {
        database: this.name,
      });
    }
    return parsed.href;
  }
}
