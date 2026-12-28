import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbConfig`. */
export const GRAPHDB_CONFIG = FQN.of('GraphdbConfig');

/**
 * The settings of every graph connection of the process, `GRAPHDB_*`: operations force an open
 * without code. It wins over the same key of a connection's own config (`GRAPHDB_NEO4J_EAGER`) and
 * over its `.configure(...)`.
 */
@Config(GRAPHDB_CONFIG, { prefix: 'GRAPHDB' })
export class GraphdbConfig {
  /**
   * `GRAPHDB_EAGER`: every graph connection opens at start (`true`) or on its first call
   * (`false`); when unset each connection's own `eager` decides (off by default, on for the memory
   * graph).
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
