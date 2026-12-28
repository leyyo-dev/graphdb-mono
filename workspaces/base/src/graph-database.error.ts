import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/** Any other failure of the database or its library. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} failed ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphDatabaseError extends BaseError {}
