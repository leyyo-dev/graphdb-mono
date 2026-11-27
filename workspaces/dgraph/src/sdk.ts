/**
 * The dgraph-js the connections use, for applications that need it (mutations, upserts and schema
 * changes on `native`): `import { dgraph } from '@leyyo/graphdb-dgraph/sdk'`. Kept out of the main
 * entry, so importing the driver loads no library; the driver loads it when a connection opens.
 */
export { default as dgraph } from 'dgraph-js';
