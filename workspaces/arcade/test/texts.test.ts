import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ArcadeLanguageItems } from '@leyyo/graphdb-arcade';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule); the package has no error
// classes of its own.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[graphdb-t41] every value of ArcadeLanguage has a text', () => {
    const values = texts['leyyo.graphdb.arcade.ArcadeLanguage'] ?? {};
    for (const value of ArcadeLanguageItems) {
      assert.equal(typeof values[value], 'string', value);
    }
  });
});
