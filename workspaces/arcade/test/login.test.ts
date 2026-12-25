import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { GraphUnavailableError, graphs } from '@leyyo/graphdb';
import { FetchProvider } from '@leyyo/http-fetch';
import { GraphdbArcade } from '@leyyo/graphdb-arcade';

beforeAll(() => {
  FetchProvider.create().attach();
});

afterAll(() => {
  provider.$testClear('http-client');
});

afterEach(() => {
  graphs.$testReset();
});

describe('login', () => {
  test('[graphdb-t249] a user without a password stops the open; an empty one given on purpose goes to the server', async () => {
    const server = {
      url: 'http://127.0.0.1:1',
      database: 'kg',
      user: 'root',
      connectTimeoutMs: 500,
    };
    const missing = GraphdbArcade.create('missing').configure(server).attach();
    const error = await testTool.rejectionOf(missing.connect());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphdb.missing-password');
    // Nothing listens there, so an open that goes on to log in finds no server.
    const empty = GraphdbArcade.create('empty')
      .configure({ ...server, password: '' })
      .attach();
    assert.ok((await testTool.rejectionOf(empty.connect())) instanceof GraphUnavailableError);
  });
});
