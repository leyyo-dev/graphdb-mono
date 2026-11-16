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
  [dgraph.grpc.status.DEADLINE_EXCEEDED]: GraphTimeoutError,
  [dgraph.grpc.status.UNAVAILABLE]: GraphUnavailableError,
  [dgraph.grpc.status.RESOURCE_EXHAUSTED]: GraphQuotaError,
  [dgraph.grpc.status.UNAUTHENTICATED]: GraphAuthenticationError,
  [dgraph.grpc.status.PERMISSION_DENIED]: GraphAuthenticationError,
  [dgraph.grpc.status.INVALID_ARGUMENT]: GraphQueryError,
};

const DECODER = new TextDecoder();

/** The gRPC status UNKNOWN, which Dgraph gives most of its errors. */
const UNKNOWN: number = dgraph.grpc.status.UNKNOWN;

/**
 * Messages of Dgraph, which gives most of its errors the status UNKNOWN; read only for that status
 * (or an error without one), never for a transport failure, which carries a status of its own.
 */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/could not insert duplicate value|unique constraint/i, GraphConstraintError],
  [/transaction has been aborted|transaction conflict/i, GraphConflictError],
  [/failed to sign in|invalid username or password/i, GraphAuthenticationError],
  [
    /while lexing|while parsing|line \d+ column \d+:|unrecognized|not defined|\binvalid (use|function|argument|value|query|variable)\b/i,
    GraphQueryError,
  ],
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
    const graph = this.resolved();
    const client = await dgraph.open(this._urlOf(graph));
    try {
      // The credentials go to the login as they are: dgraph-js reads them from its connection
      // string without decoding, so a user or a password with `@ : / %` would arrive encoded.
      // Each call of the open has the query ceiling as its deadline, so an open that never gets
      // an answer ends and its client is closed here, never left behind.
      if (graph.user !== undefined) {
        await client
          .anyClient()
          .login(graph.user, graph.password ?? '', undefined, undefined, this._callOptions());
      }
      await client.anyClient().checkVersion(new dgraph.Check(), undefined, this._callOptions());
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
    const response = await native
      .newTxn({ readOnly: true })
      .queryWithVars(query, vars, undefined, this._callOptions());
    return [this._jsonOf(response.getJson_asU8()) as R];
  }

  /**
   * The deadline of a call: the query ceiling from now, which gRPC sends to Dgraph too, so the
   * server stops the work when the client gives up; none when `0` turns it off.
   */
  private _callOptions(): { deadline: number } | undefined {
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    return queryTimeoutMs === undefined ? undefined : { deadline: Date.now() + queryTimeoutMs };
  }

  /**
   * The JSON of an answer. An integer beyond `Number.MAX_SAFE_INTEGER` (an `int` of Dgraph is 64
   * bits) comes back as the string of its digits, never as a number that lost them; every other
   * value as `JSON.parse` gives it.
   */
  private _jsonOf(bytes: Uint8Array): unknown {
    const text = DECODER.decode(bytes);
    if (text === '') {
      return {};
    }
    return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' &&
      !Number.isSafeInteger(value) &&
      context?.source !== undefined &&
      /^-?\d+$/.test(context.source)
        ? context.source
        : value,
    );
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
    if (e instanceof Error && (status === undefined || status === UNKNOWN)) {
      return MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
    }
    return undefined;
  }

  /**
   * The connection string of dgraph-js: the URL of the options with its TLS mode and keys as
   * query parameters, without the credentials.
   */
  private _urlOf(graph: GraphdbDgraphOptions): string {
    let parsed: URL;
    try {
      parsed = new URL(graph.url);
    } catch {
      return graph.url;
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
    this.warnPoolUnused(graph);
    return parsed.href;
  }
}
