import './guard.ts';

export { ArangoDatabase, ArangoSetup, type ArangoSetupOptions } from './arango.ts';
// The only arangojs of the process; applications import it from here.
export { aql, arangojs, Database } from 'arangojs';
