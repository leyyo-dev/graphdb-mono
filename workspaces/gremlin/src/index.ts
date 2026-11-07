import './guard.ts';

export {
  GremlinDatabase,
  GremlinSetup,
  type GremlinClientOptions,
  type GremlinSetupOptions,
} from './gremlin.ts';
// The only gremlin of the process; applications import it from here.
export { default as gremlin } from 'gremlin';
