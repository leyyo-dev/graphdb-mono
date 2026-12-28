import { Config } from '@leyyo/core';
import { GraphdbServerConfig, type GraphdbServerOptions } from '@leyyo/graphdb';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbArangoConfig`, its token in `.configure(...)`. */
export const GRAPHDB_ARANGO_CONFIG = FQN.of('GraphdbArangoConfig');

/** The options of an ArangoDB connection: the server's (`http://host:8529`). */
export type GraphdbArangoOptions = GraphdbServerOptions;

/**
 * The config of an ArangoDB connection, `GRAPHDB_ARANGO_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_ARANGO_CONFIG)`). arangojs reads no environment variable of its own, so there
 * are no aliases.
 */
@Config(GRAPHDB_ARANGO_CONFIG, { prefix: 'GRAPHDB_ARANGO', onDemand: true })
export class GraphdbArangoConfig extends GraphdbServerConfig implements GraphdbArangoOptions {}
