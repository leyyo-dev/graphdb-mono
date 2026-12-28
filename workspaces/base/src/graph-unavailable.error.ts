import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The database could not be reached, the connection broke or no free connection came in time;
 * retrying later may help. The only class that marks an optional connection down (503).
 */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} is unavailable ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphUnavailableError extends ServiceUnavailableError {}
