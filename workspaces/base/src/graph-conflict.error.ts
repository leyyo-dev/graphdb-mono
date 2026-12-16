import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** A deadlock, a write-write conflict or an aborted transaction; retrying may help. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} stopped the query for a conflict ({{op}})',
})
export class GraphConflictError extends ConflictError {}
