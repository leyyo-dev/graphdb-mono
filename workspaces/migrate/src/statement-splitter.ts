/**
 * The statements of a file in a language that runs one statement a request (Cypher, AQL, ArcadeDB
 * SQL): cut at the `;` that ends each, outside quotes (`'...'`, `"..."`, `` `...` ``) and comments
 * (`//`, `--`, `/* ... *\/`). Empty statements and comments alone are left out.
 */
export interface StatementSplitter {
  /** The statements of a text, without their final `;`. */
  split(text: string): string[];
}

/** A quoted text or a comment, which may hold a `;` of its own. */
const SKIPPED =
  /^('(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|`[^`]*`|\/\/[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/)/;
const COMMENTS = /\/\/[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\//g;

class StatementSplitterImpl implements StatementSplitter {
  split(text: string): string[] {
    const statements: string[] = [];
    let current = '';
    let index = 0;
    const push = (): void => {
      const statement = current.trim();
      if (statement.replace(COMMENTS, '').trim() !== '') {
        statements.push(statement);
      }
      current = '';
    };
    while (index < text.length) {
      const token = SKIPPED.exec(text.slice(index))?.[0];
      if (token !== undefined) {
        current += token;
        index += token.length;
        continue;
      }
      const char = text[index] ?? '';
      if (char === ';') {
        push();
      } else {
        current += char;
      }
      index++;
    }
    push();
    return statements;
  }
}

/** The statements of a Cypher, AQL or ArcadeDB SQL file. */
export const statementSplitter: StatementSplitter = new StatementSplitterImpl();
