import { Config, Field, Sealed } from '@leyyo/core';
import { GraphdbServerConfig, type GraphdbServerOptions } from '@leyyo/graphdb';

/** The FQN of `GraphdbGremlinConfig`, its token in `.configure(...)`. */
export const GRAPHDB_GREMLIN_CONFIG = 'leyyo.graphdb.gremlin.GraphdbGremlinConfig';

/**
 * The options of a Gremlin Server connection: the server's (`ws://host:8182/gremlin`; one
 * WebSocket, so the pool and the connect timeout are not used), and the traversal source.
 */
export interface GraphdbGremlinOptions extends GraphdbServerOptions {
  /** The traversal source on the server; `g` when missing. */
  readonly traversalSource?: string | undefined;
}

/**
 * The config of a Gremlin Server connection, `GRAPHDB_GREMLIN_*`, read only when a connection uses
 * it (`.configure(GRAPHDB_GREMLIN_CONFIG)`). gremlin reads no environment variable of its own, so
 * there are no aliases.
 */
@Config(GRAPHDB_GREMLIN_CONFIG, { prefix: 'GRAPHDB_GREMLIN', onDemand: true })
export class GraphdbGremlinConfig extends GraphdbServerConfig implements GraphdbGremlinOptions {
  /** `GRAPHDB_GREMLIN_TRAVERSAL_SOURCE`: the traversal source; `g` when missing. */
  @Field('text | undefined') @Sealed() traversalSource: string | undefined;
}
