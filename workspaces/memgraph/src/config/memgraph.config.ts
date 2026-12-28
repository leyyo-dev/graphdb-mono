import { Config } from '@leyyo/core';
import { GraphdbServerConfig } from '@leyyo/graphdb';
import type { GraphdbNeo4jOptions } from '@leyyo/graphdb-neo4j';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbMemgraphConfig`, its token in `.configure(...)`. */
export const GRAPHDB_MEMGRAPH_CONFIG = FQN.of('GraphdbMemgraphConfig');

/** The options of a Memgraph connection: those of Neo4j's protocol (`bolt://`). */
export type GraphdbMemgraphOptions = GraphdbNeo4jOptions;

/**
 * The config of a Memgraph connection, `GRAPHDB_MEMGRAPH_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_MEMGRAPH_CONFIG)`). Memgraph only speaks Neo4j's Bolt protocol, so its config
 * is its own, never a fork of `GraphdbNeo4jConfig`, with no fallback to `GRAPHDB_NEO4J_*`
 * (`dsr.5.7`).
 */
@Config(GRAPHDB_MEMGRAPH_CONFIG, { prefix: 'GRAPHDB_MEMGRAPH', onDemand: true })
export class GraphdbMemgraphConfig extends GraphdbServerConfig implements GraphdbMemgraphOptions {}
