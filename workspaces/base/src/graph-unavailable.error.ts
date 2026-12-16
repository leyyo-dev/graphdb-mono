import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * The database could not be reached, the connection broke or no free connection came in time;
 * retrying later may help. The only class that marks an optional connection down (503).
 */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} is unavailable ({{op}})',
})
export class GraphUnavailableError extends ServiceUnavailableError {}
