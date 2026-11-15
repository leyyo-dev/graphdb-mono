import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * The database refused the credentials, the signature of the request or a grant the service needs:
 * a problem of the setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef({
  message: 'Graph database {{database}} refused the credentials or a grant ({{op}})',
  fqn: 'leyyo.graphdb.GraphAuthenticationError',
})
export class GraphAuthenticationError extends BaseError {}
