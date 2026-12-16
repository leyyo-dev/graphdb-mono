import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * One operation ran out of time: the query timed out or was killed for its runtime, a lock wait
 * timed out. Retrying later may help (504); the connection stays up.
 */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} did not finish the operation in time ({{op}})',
})
export class GraphTimeoutError extends GatewayTimeoutError {}
