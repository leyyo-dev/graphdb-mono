import { ConflictError, ErrorDef } from '@leyyo/core';

/** A deadlock, a write-write conflict or an aborted transaction; retrying may help. */
@ErrorDef({
  message: 'Graph database {{database}} stopped the query for a conflict ({{op}})',
  fqn: 'leyyo.graphdb.GraphConflictError',
})
export class GraphConflictError extends ConflictError {}
