import { describe, expect, it } from 'vitest';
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

describe('[2.1] en texts', () => {
  it('[2.1.1] every error class has a text', () => {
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
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
    expect(Object.keys(errors).sort()).toEqual(classes.map((c) => c.name).sort());
  });

  it('[2.1.2] every value of MemoryDirection has a text', () => {
    const values = texts['leyyo.graphdb.MemoryDirection'] ?? {};
    for (const value of MemoryDirectionItems) {
      expect(values[value], value).toBeTypeOf('string');
    }
  });
});
