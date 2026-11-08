import './guard.ts';

export {
  GRAPHDB_ARANGO_CONFIG,
  GraphdbArangoConfig,
  type GraphdbArangoOptions,
} from './config/arango.config.ts';
export { GraphdbArango, GraphdbArangoSetup } from './arango.ts';
// The only arangojs of the process; applications import it from here.
export { aql, arangojs, Database } from 'arangojs';
