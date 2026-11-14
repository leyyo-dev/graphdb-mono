import {
  BaseError,
  ConflictError,
  ErrorDef,
  GatewayTimeoutError,
  ServiceUnavailableError,
} from '@leyyo/core';

/**
 * The database could not be reached, the connection broke or no free connection came in time;
 * retrying later may help. The only class that marks an optional connection down (503).
 */
@ErrorDef({
  message: 'Graph database {{database}} is unavailable ({{op}})',
  fqn: 'leyyo.graphdb.GraphUnavailableError',
})
export class GraphUnavailableError extends ServiceUnavailableError {}

/**
 * The database refused the credentials, the signature of the request or a grant the service needs:
 * a problem of the setup (500), not of the connection, so it never marks the connection down.
 */
@ErrorDef({
  message: 'Graph database {{database}} refused the credentials or a grant ({{op}})',
  fqn: 'leyyo.graphdb.GraphAuthenticationError',
})
export class GraphAuthenticationError extends BaseError {}

/**
 * One operation ran out of time, or the database throttled it: the query timed out or was killed
 * for its runtime, a lock wait timed out, too many requests. Retrying later may help (504); the
 * connection stays up.
 */
@ErrorDef({
  message: 'Graph database {{database}} did not finish the operation in time ({{op}})',
  fqn: 'leyyo.graphdb.GraphTimeoutError',
})
export class GraphTimeoutError extends GatewayTimeoutError {}

/** A uniqueness or existence constraint failed, or a unique index refused a record. */
@ErrorDef({
  message: 'Graph database {{database}} rejected the query: a constraint failed ({{op}})',
  fqn: 'leyyo.graphdb.GraphConstraintError',
})
export class GraphConstraintError extends ConflictError {}

/** A deadlock, a write-write conflict or an aborted transaction; retrying may help. */
@ErrorDef({
  message: 'Graph database {{database}} stopped the query for a conflict ({{op}})',
  fqn: 'leyyo.graphdb.GraphConflictError',
})
export class GraphConflictError extends ConflictError {}

/** The query is wrong: its syntax, an unknown function or collection, wrong types. */
@ErrorDef({
  message: 'Graph database {{database}} could not run the query ({{op}})',
  fqn: 'leyyo.graphdb.GraphQueryError',
})
export class GraphQueryError extends BaseError {}

/** Any other failure of the database or its library. */
@ErrorDef({
  message: 'Graph database {{database}} failed ({{op}})',
  fqn: 'leyyo.graphdb.GraphDatabaseError',
})
export class GraphDatabaseError extends BaseError {}

/** One of the error classes of the package; a driver maps the errors of its library to them. */
export type GraphErrorClass =
  | typeof GraphUnavailableError
  | typeof GraphAuthenticationError
  | typeof GraphTimeoutError
  | typeof GraphConstraintError
  | typeof GraphConflictError
  | typeof GraphQueryError
  | typeof GraphDatabaseError;
