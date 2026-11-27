/**
 * The neo4j-driver the connections use, for applications that need it:
 * `import { neo4j } from '@leyyo/graphdb-neo4j/sdk'`. Kept out of the main entry, so importing the
 * driver loads no library; the driver loads it when a connection opens.
 */
export { default as neo4j } from 'neo4j-driver';
