import './guard.ts';

export {
  GRAPHDB_GREMLIN_CONFIG,
  GraphdbGremlinConfig,
  type GraphdbGremlinOptions,
} from './config/gremlin.config.ts';
export { GraphdbGremlin, GraphdbGremlinSetup, type GremlinClientOptions } from './gremlin.ts';
// The only gremlin of the process; applications import it from here.
export { default as gremlin } from 'gremlin';
