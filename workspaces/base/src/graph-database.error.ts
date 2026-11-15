import { BaseError, ErrorDef } from '@leyyo/core';

/** Any other failure of the database or its library. */
@ErrorDef({
  message: 'Graph database {{database}} failed ({{op}})',
  fqn: 'leyyo.graphdb.GraphDatabaseError',
})
export class GraphDatabaseError extends BaseError {}
