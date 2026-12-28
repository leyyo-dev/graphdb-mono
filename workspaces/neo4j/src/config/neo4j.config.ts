import { Config } from '@leyyo/core';
import { GraphdbServerConfig, type GraphdbServerOptions } from '@leyyo/graphdb';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbNeo4jConfig`, its token in `.configure(...)`. */
export const GRAPHDB_NEO4J_CONFIG = FQN.of('GraphdbNeo4jConfig');

/** The options of a Neo4j connection: the server's (`neo4j://` or `bolt://`). */
export type GraphdbNeo4jOptions = GraphdbServerOptions;

/**
 * The config of a Neo4j connection, `GRAPHDB_NEO4J_*` (`_URL`, `_DATABASE`, `_USER`, `_PASSWORD`,
 * `_POOL_*`, `_CONNECT_TIMEOUT_MS`, `_QUERY_TIMEOUT_MS`), read only when a connection uses it
 * (`.configure(GRAPHDB_NEO4J_CONFIG)`). neo4j-driver reads no environment variable of its own, so
 * there are no aliases.
 */
@Config(GRAPHDB_NEO4J_CONFIG, { prefix: 'GRAPHDB_NEO4J', onDemand: true })
export class GraphdbNeo4jConfig extends GraphdbServerConfig implements GraphdbNeo4jOptions {}
