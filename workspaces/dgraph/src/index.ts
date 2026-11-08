import './guard.ts';
import './literals.ts';

export {
  GRAPHDB_DGRAPH_CONFIG,
  GraphdbDgraphConfig,
  type GraphdbDgraphOptions,
} from './config/dgraph.config.ts';
export { DgraphSslModeItems, type DgraphSslMode } from './dgraph-ssl-mode.ts';
export { GraphdbDgraph, GraphdbDgraphSetup } from './dgraph.ts';
// The only dgraph-js of the process; applications import it from here.
export { default as dgraph } from 'dgraph-js';
