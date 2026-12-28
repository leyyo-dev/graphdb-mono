import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/** A deadlock, a write-write conflict or an aborted transaction; retrying may help. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} stopped the query for a conflict ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphConflictError extends ConflictError {}
