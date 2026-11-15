import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * The database could not be reached, the connection broke or no free connection came in time;
 * retrying later may help. The only class that marks an optional connection down (503).
 */
@ErrorDef({
  message: 'Graph database {{database}} is unavailable ({{op}})',
  fqn: 'leyyo.graphdb.GraphUnavailableError',
})
export class GraphUnavailableError extends ServiceUnavailableError {}
