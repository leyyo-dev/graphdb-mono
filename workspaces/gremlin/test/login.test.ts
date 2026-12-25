import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GraphdbGremlin } from '@leyyo/graphdb-gremlin';

afterEach(() => {
  graphs.$testReset();
});

describe('login', () => {
  test('[graphdb-t252] a user without a password stops the open; so does an empty one', async () => {
    const server = { url: 'ws://127.0.0.1:1/gremlin', user: 'root', connectTimeoutMs: 500 };
    const missing = GraphdbGremlin.create('missing').configure(server).attach();
    const error = await testTool.rejectionOf(missing.connect());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphdb.missing-password');
    // The SASL PLAIN authenticator of gremlin takes no empty password either.
    const empty = GraphdbGremlin.create('empty')
      .configure({ ...server, password: '' })
      .attach();
    const refused = await testTool.rejectionOf(empty.connect());
    assert.ok(refused instanceof DeveloperError);
    assert.equal(refused.code, 'leyyo.graphdb.missing-password');
  });
});
