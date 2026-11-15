import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';

/**
 * One operation ran out of time: the query timed out or was killed for its runtime, a lock wait
 * timed out. Retrying later may help (504); the connection stays up.
 */
@ErrorDef({
  message: 'Graph database {{database}} did not finish the operation in time ({{op}})',
  fqn: 'leyyo.graphdb.GraphTimeoutError',
})
export class GraphTimeoutError extends GatewayTimeoutError {}
