import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** Any other failure of the database or its library. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} failed ({{op}})',
})
export class GraphDatabaseError extends BaseError {}
