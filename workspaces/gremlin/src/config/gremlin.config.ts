import {
  Config,
  Field,
  Sealed,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { GraphdbServerConfig, type GraphdbServerOptions } from '@leyyo/graphdb';

/** The FQN of `GraphdbGremlinConfig`, its token in `.configure(...)`. */
export const GRAPHDB_GREMLIN_CONFIG = 'leyyo.graphdb.gremlin.GraphdbGremlinConfig';

/**
 * The options of a Gremlin Server connection: the server's (`wss://host:8182/gremlin`; one
 * WebSocket, so the pool and the connect timeout are not used), and the traversal source.
 */
export interface GraphdbGremlinOptions extends GraphdbServerOptions {
  /** The traversal source on the server; `g` when missing. */
  readonly traversalSource?: string | undefined;
  /**
   * The longest wait for the answer of one request (a query, the ping, the open, a commit), in
   * milliseconds, never less than `queryTimeoutMs` and 5 seconds more; `0` waits without a limit.
   * `GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS` (60000) when missing.
   */
  readonly requestTimeoutMs?: number | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` must be `wss://` with the certificate verified unless the connection has
   * `insecure: { reason }`. The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The default of `requestTimeoutMs`: 60 seconds, twice the evaluation timeout of Gremlin Server
 * (30 s), so it only stops waiting on a socket that will never answer.
 */
export const GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The config of a Gremlin Server connection, `GRAPHDB_GREMLIN_*`, read only when a connection uses
 * it (`.configure(GRAPHDB_GREMLIN_CONFIG)`). gremlin reads no environment variable of its own, so
 * there are no aliases.
 */
@Config(GRAPHDB_GREMLIN_CONFIG, { prefix: 'GRAPHDB_GREMLIN', onDemand: true })
export class GraphdbGremlinConfig extends GraphdbServerConfig implements GraphdbGremlinOptions {
  /** `GRAPHDB_GREMLIN_TRAVERSAL_SOURCE`: the traversal source; `g` when missing. */
  @Field('leyyo.core.PlainText | undefined') @Sealed() traversalSource: string | undefined;
  /**
   * `GRAPHDB_GREMLIN_REQUEST_TIMEOUT_MS`: the longest wait for one answer, 60000 by default; `0`
   * waits without a limit. A tuning field: not sealed.
   */
  @Field('leyyo.core.Integer') requestTimeoutMs = GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS;
  /** `GRAPHDB_GREMLIN_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig) insecure!: TransportInsecureConfig;
}
