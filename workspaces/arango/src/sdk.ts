/**
 * The arangojs the connections use, for applications that need it:
 * `import { aql, arangojs, Database } from '@leyyo/graphdb-arango/sdk'`. Kept out of the main entry,
 * so importing the driver loads no library; the driver loads it when a connection opens.
 */
export { aql, arangojs, Database } from 'arangojs';
