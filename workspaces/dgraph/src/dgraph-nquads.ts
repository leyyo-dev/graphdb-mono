import { DeveloperError } from '@leyyo/core';
import { GraphQueryError, type GraphParams } from '@leyyo/graphdb';

/** N-Quads with their parameters written into them, and the names of the parameters written. */
interface BoundNquads {
  readonly text: string;
  readonly names: readonly string[];
}

/**
 * Writes the parameters of a DQL write into its N-Quads. Dgraph binds variables in the query of a
 * request only, so a value of a `set` or a `delete` has to stand in the text; written here as an
 * escaped literal it can end neither its literal nor its statement.
 */
export interface DgraphNquads {
  /**
   * `text` with every `$name` of `params` replaced by its value as a literal; a `$name` inside a
   * literal, an IRI, a comment or parentheses (`uid(...)`, a facet), or without a parameter, stays.
   * `connection` is named in the errors.
   * @throws {DeveloperError} `leyyo.graphdb.dgraph.unwritable-value`.
   * @throws {GraphQueryError} for the text `_STAR_ALL`, which Dgraph reads as `*`.
   */
  bind(text: string, params: GraphParams | undefined, connection: string): BoundNquads;
}

/** What a scan stops at: a part whose `$` is no parameter, or a parameter with what follows it. */
const TOKENS =
  /"(?:[^"\\]|\\[\s\S])*"|<[^>]*>|#[^\n]*|\((?:[^()"]|"(?:[^"\\]|\\[\s\S])*")*\)|(?<![\w:])\$([A-Za-z_]\w*)(\^\^|@)?/g;

/**
 * What Dgraph reads as `*` also inside a literal, whatever its escapes: a `delete` of this text
 * would remove every value of the predicate, and a `set` is refused by Dgraph itself.
 */
const STAR = '_STAR_ALL';

/** The characters a literal cannot hold as they are. */
const UNSAFE = /["\\\p{Cc}]/gu;

class DgraphNquadsImpl implements DgraphNquads {
  bind(text: string, params: GraphParams | undefined, connection: string): BoundNquads {
    const values = new Map(
      Object.entries(params ?? {}).map(([k, v]) => [k.startsWith('$') ? k.slice(1) : k, v]),
    );
    const names = new Set<string>();
    const bound = text.replaceAll(
      TOKENS,
      (token: string, name: string | undefined, suffix: string | undefined) => {
        if (name === undefined || !values.has(name)) {
          return token;
        }
        names.add(name);
        const [literal, type] = this._literalOf(name, values.get(name), connection);
        // A type or a language written in the text wins over the one of the value.
        return `${literal}${suffix ?? (type === undefined ? '' : `^^<xs:${type}>`)}`;
      },
    );
    return { text: bound, names: [...names] };
  }

  /** The literal of a value and its XML Schema type; a text has none, the schema types it. */
  private _literalOf(name: string, value: unknown, connection: string): readonly [string, string?] {
    switch (typeof value) {
      case 'string':
        if (value === STAR) {
          throw new GraphQueryError({
            connection,
            driver: 'dgraph',
            op: 'execute',
            name,
            reason: `${STAR} is no value of Dgraph`,
          });
        }
        return [this._quote(value)];
      case 'boolean':
        return [this._quote(String(value)), 'boolean'];
      case 'bigint':
        return [this._quote(String(value)), 'int'];
      case 'number':
        if (Number.isFinite(value)) {
          return [this._quote(String(value)), Number.isSafeInteger(value) ? 'int' : 'float'];
        }
        break;
      case 'object':
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
          return [this._quote(value.toISOString()), 'dateTime'];
        }
        break;
      case 'undefined':
      case 'function':
      case 'symbol':
        break;
    }
    throw new DeveloperError(
      'leyyo.graphdb.dgraph.unwritable-value',
      `The parameter $${name} of a Dgraph write has no literal`,
      {
        connection,
        name,
        type: value === null ? 'null' : value instanceof Date ? 'an invalid date' : typeof value,
        hint: 'A parameter in a set or a delete is written as one literal: a string, a finite number, a bigint, a boolean or a Date.',
        fix: `Leave the statement of $${name} out when there is no value; write a list as one statement a value, and an object (geo) as its JSON text with its type: $${name}^^<geo:geojson>.`,
      },
    );
  }

  private _quote(text: string): string {
    const escaped = text
      .toWellFormed()
      .replaceAll(UNSAFE, (c) =>
        c === '"' || c === '\\' ? `\\${c}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
      );
    return `"${escaped}"`;
  }
}

/** Writes the parameters of a DQL write into its N-Quads. */
export const dgraphNquads: DgraphNquads = new DgraphNquadsImpl();
