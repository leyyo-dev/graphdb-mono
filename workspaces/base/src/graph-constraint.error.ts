import { ConflictError, ErrorDef } from '@leyyo/core';

/** A uniqueness or existence constraint failed, or a unique index refused a record. */
@ErrorDef({
  message: 'Graph database {{database}} rejected the query: a constraint failed ({{op}})',
  fqn: 'leyyo.graphdb.GraphConstraintError',
})
export class GraphConstraintError extends ConflictError {}
