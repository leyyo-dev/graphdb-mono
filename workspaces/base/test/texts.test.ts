import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
} from '@leyyo/graphdb';
import { MemoryDirectionItems } from '@leyyo/graphdb/testing';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class and literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[graphdb-t88] every error class has a text', () => {
    const errors = texts['leyyo.graphdb.error'] ?? {};
    const classes = [
      GraphAuthenticationError,
      GraphConflictError,
      GraphConstraintError,
      GraphDatabaseError,
      GraphQueryError,
      GraphQuotaError,
      GraphTimeoutError,
      GraphUnavailableError,
    ];
    for (const cls of classes) {
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
    testMatch.same(Object.keys(errors).sort(), classes.map((c) => c.name).sort());
  });

  test('[graphdb-t89] every value of MemoryDirection has a text', () => {
    const values = texts['leyyo.graphdb.MemoryDirection'] ?? {};
    for (const value of MemoryDirectionItems) {
      assert.equal(typeof values[value], 'string', value);
    }
  });
});
