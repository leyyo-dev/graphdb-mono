import { BaseError, ConflictError, ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/**
 * The database could not be reached, the connection broke, no free connection came in time or the
 * query timed out; retrying later may help.
 */
@ErrorDef({
  message: 'Graph database {{database}} is unavailable ({{op}})',
  fqn: 'leyyo.graphdb.GraphUnavailableError',
})
export class GraphUnavailableError extends ServiceUnavailableError {}

/** The database refused the credentials or the signature of the request. */
@ErrorDef({
  message: 'Graph database {{database}} refused the credentials ({{op}})',
  fqn: 'leyyo.graphdb.GraphAuthenticationError',
})
export class GraphAuthenticationError extends ServiceUnavailableError {}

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
  | typeof GraphConstraintError
  | typeof GraphConflictError
  | typeof GraphQueryError
  | typeof GraphDatabaseError;
