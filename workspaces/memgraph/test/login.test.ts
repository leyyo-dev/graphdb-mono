import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { GraphUnavailableError, graphs } from '@leyyo/graphdb';
import { GraphdbMemgraph } from '@leyyo/graphdb-memgraph';

afterEach(() => {
  graphs.$testReset();
});

describe('login', () => {
  test('[graphdb-t253] a user without a password stops the open; an empty one given on purpose goes to the server', async () => {
    const server = { url: 'bolt://127.0.0.1:1', user: 'root', connectTimeoutMs: 500 };
    const missing = GraphdbMemgraph.create('missing').configure(server).attach();
    const error = await testTool.rejectionOf(missing.connect());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphdb.missing-password');
    // Nothing listens there, so an open that goes on to log in finds no server.
    const empty = GraphdbMemgraph.create('empty')
      .configure({ ...server, password: '' })
      .attach();
    assert.ok((await testTool.rejectionOf(empty.connect())) instanceof GraphUnavailableError);
  });
});
