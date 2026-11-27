/**
 * The gremlin the connections use, for applications that need it (traversals, authenticators):
 * `import { gremlin } from '@leyyo/graphdb-gremlin/sdk'`. Kept out of the main entry, so importing
 * the driver loads no library; the driver loads it when a connection opens.
 */
export { default as gremlin } from 'gremlin';
