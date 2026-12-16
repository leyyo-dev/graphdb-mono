import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** The query is wrong: its syntax, an unknown function or collection, wrong types. */
@ErrorDef(FQN, {
  message: 'Graph database {{connection}} could not run the query ({{op}})',
})
export class GraphQueryError extends BaseError {}
