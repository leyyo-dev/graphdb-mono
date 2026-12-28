import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/** A uniqueness or existence constraint failed, or a unique index refused a record. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} rejected the query: a constraint failed ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphConstraintError extends ConflictError {}
