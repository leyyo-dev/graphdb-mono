import './guard.ts';

export { Neo4jDatabase, Neo4jSetup, type Neo4jSetupOptions } from './neo4j.ts';
// The only neo4j-driver of the process; applications import it from here.
export { default as neo4j } from 'neo4j-driver';
