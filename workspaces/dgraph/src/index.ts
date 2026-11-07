import './guard.ts';

export {
  DgraphDatabase,
  DgraphSetup,
  type DgraphConnectOptions,
  type DgraphSetupOptions,
} from './dgraph.ts';
// The only dgraph-js of the process; applications import it from here.
export { default as dgraph } from 'dgraph-js';
