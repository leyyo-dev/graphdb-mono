import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/** The query is wrong: its syntax, an unknown function or collection, wrong types. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} could not run the query ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphQueryError extends BaseError {}
