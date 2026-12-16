import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** A uniqueness or existence constraint failed, or a unique index refused a record. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} rejected the query: a constraint failed ({{op}})',
})
export class GraphConstraintError extends ConflictError {}
