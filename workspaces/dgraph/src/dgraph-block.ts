/** One mutation of a DQL write: its condition and its N-Quads to set and to delete. */
interface DgraphMutationBlock {
  /** The condition of an upsert block's mutation (`@if(eq(len(u), 0))`), when it has one. */
  readonly cond?: string;
  /** The N-Quads of its `set { ... }`. */
  readonly set?: string;
  /** The N-Quads of its `delete { ... }`. */
  readonly delete?: string;
}

/** A DQL write: the query of an upsert block, when it has one, and its mutations. */
export interface DgraphWrite {
  /** The query part of an upsert block (`query { u as var(...) }`). */
  readonly query?: string;
  readonly mutations: readonly DgraphMutationBlock[];
}

/**
 * Reads the writes of DQL text, so `execute` runs them: an upsert block
 * (`upsert { query { ... } mutation @if(...) { set { ... } delete { ... } } }`, one query and any
 * number of mutations) or a mutation block (`{ set { ... } delete { ... } }`), with RDF N-Quads in
 * `set` and `delete`, as Dgraph's HTTP `/mutate` takes them.
 */
export interface DgraphBlocks {
  /** The write of `text`; `undefined` for a query, or for text that is no well-formed write. */
  writeOf(text: string): DgraphWrite | undefined;
}

class DgraphBlocksImpl implements DgraphBlocks {
  writeOf(text: string): DgraphWrite | undefined {
    const source = text.trim();
    if (/^upsert\s*\{/i.test(source)) {
      const open = source.indexOf('{');
      const close = this._closeOf(source, open);
      if (close !== source.length - 1) {
        return undefined;
      }
      return this._upsertOf(source.slice(open + 1, close));
    }
    if (source.startsWith('{')) {
      const close = this._closeOf(source, 0);
      if (close !== source.length - 1) {
        return undefined;
      }
      const mutation = this._mutationOf(source.slice(1, close), undefined);
      return mutation === undefined ? undefined : { mutations: [mutation] };
    }
    return undefined;
  }

  /** The query and the mutations of the body of an upsert block. */
  private _upsertOf(body: string): DgraphWrite | undefined {
    let query: string | undefined;
    const mutations: DgraphMutationBlock[] = [];
    let at = 0;
    for (;;) {
      at = this._skipSpace(body, at);
      if (at >= body.length) {
        break;
      }
      const word = /^(query|mutation)\b/i.exec(body.slice(at))?.[1]?.toLowerCase();
      const open = body.indexOf('{', at);
      if (word === undefined || open < 0) {
        return undefined;
      }
      const close = this._closeOf(body, open);
      if (close < 0) {
        return undefined;
      }
      if (word === 'query') {
        if (query !== undefined) {
          return undefined;
        }
        query = body.slice(at, close + 1);
      } else {
        const head = body.slice(at + 'mutation'.length, open).trim();
        const cond = head === '' ? undefined : head;
        if (cond !== undefined && !/^@if\s*\(/i.test(cond)) {
          return undefined;
        }
        const mutation = this._mutationOf(body.slice(open + 1, close), cond);
        if (mutation === undefined) {
          return undefined;
        }
        mutations.push(mutation);
      }
      at = close + 1;
    }
    return query === undefined || mutations.length === 0 ? undefined : { query, mutations };
  }

  /** The `set { ... }` and `delete { ... }` of a mutation's body; `undefined` for anything else. */
  private _mutationOf(body: string, cond: string | undefined): DgraphMutationBlock | undefined {
    const parts: { set?: string; delete?: string } = {};
    let at = 0;
    for (;;) {
      at = this._skipSpace(body, at);
      if (at >= body.length) {
        break;
      }
      const word = /^(set|delete)\s*\{/i.exec(body.slice(at))?.[1]?.toLowerCase() as
        'set' | 'delete' | undefined;
      if (word === undefined || parts[word] !== undefined) {
        return undefined;
      }
      const open = body.indexOf('{', at);
      const close = this._closeOf(body, open);
      if (close < 0) {
        return undefined;
      }
      parts[word] = body.slice(open + 1, close).trim();
      at = close + 1;
    }
    if (parts.set === undefined && parts.delete === undefined) {
      return undefined;
    }
    return { ...(cond === undefined ? {} : { cond }), ...parts };
  }

  /** The index of the `}` that closes the `{` at `open`, past strings; `-1` without one. */
  private _closeOf(text: string, open: number): number {
    let depth = 0;
    for (let at = open; at < text.length; at++) {
      const char = text[at];
      if (char === '"') {
        at = this._stringEndOf(text, at);
        if (at < 0) {
          return -1;
        }
      } else if (char === '{') {
        depth++;
      } else if (char === '}') {
        depth--;
        if (depth === 0) {
          return at;
        }
      }
    }
    return -1;
  }

  /** The index of the `"` that ends the string starting at `start`; `-1` without one. */
  private _stringEndOf(text: string, start: number): number {
    for (let at = start + 1; at < text.length; at++) {
      if (text[at] === '\\') {
        at++;
      } else if (text[at] === '"') {
        return at;
      }
    }
    return -1;
  }

  /** The first index at or after `at` that holds no white space. */
  private _skipSpace(text: string, at: number): number {
    let next = at;
    while (next < text.length && /\s/.test(text[next] ?? '')) {
      next++;
    }
    return next;
  }
}

/** Reads the writes of DQL text. */
export const dgraphBlocks: DgraphBlocks = new DgraphBlocksImpl();
