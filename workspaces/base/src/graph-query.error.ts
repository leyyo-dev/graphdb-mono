import { BaseError, ErrorDef } from '@leyyo/core';

/** The query is wrong: its syntax, an unknown function or collection, wrong types. */
@ErrorDef({
  message: 'Graph database {{database}} could not run the query ({{op}})',
  fqn: 'leyyo.graphdb.GraphQueryError',
})
export class GraphQueryError extends BaseError {}
