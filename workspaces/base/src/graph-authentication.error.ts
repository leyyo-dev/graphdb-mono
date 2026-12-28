import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { GRAPH_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The database refused the credentials, the signature of the request or a grant the service needs:
 * a problem of the setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} refused the credentials or a grant ({{op}})',
  internalParams: GRAPH_INTERNAL_PARAMS,
})
export class GraphAuthenticationError extends BaseError {}
