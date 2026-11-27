import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  ServiceUnavailableError,
  testResets,
  TooManyRequestsError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  GraphAuthenticationError,
  GraphHost,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError } from './fake.ts';

afterEach(async () => {
  vi.useRealTimers();
  connections.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('health checks', () => {
  test('[graphdb-t73] a refused grant or a timed-out query fails that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeDatabase.create('cache')
      .configure({ url: 'fake://', eager: true })
      .optional()
      .attach();
    const host = new GraphHost();
    await host.connect();
    cache.native.next = fakeLibraryError('auth', 'permission denied');
    const denied = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    assert.ok(denied instanceof GraphAuthenticationError);
    assert.ok(!(denied instanceof ServiceUnavailableError));
    assert.equal(denied.params['$status'], undefined);
    cache.native.next = fakeLibraryError('timeout', 'query timed out');
    const late = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    assert.ok(late instanceof GraphTimeoutError);
    assert.equal(late.params['$status'], 504);
    assert.equal(connections.find('graphdb', 'cache')?.isUp, true);
    await cache.execute('MATCH (n) RETURN n');
    await host.close();
  });

  test('[graphdb-t74] an error of the work of a transaction comes out as it is and leaves the connection up', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeDatabase.create('cache').configure({ url: 'fake://' }).optional().attach();
    const host = new GraphHost();
    await host.connect();
    const own = new ServiceUnavailableError();
    const error = await testTool.rejectionOf(
      cache.transaction(async (tx) => {
        await tx.execute('CREATE (n)');
        throw own;
      }),
    );
    assert.equal(error, own);
    assert.equal(connections.find('graphdb', 'cache')?.isUp, true);
    cache.native.next = fakeLibraryError('unavailable', 'broken pipe');
    await assert.rejects(
      cache.transaction((tx) => tx.execute('CREATE (n)')),
      GraphUnavailableError,
    );
    assert.equal(connections.find('graphdb', 'cache')?.isUp, false);
    await host.close();
  });

  test('[graphdb-t75] a throttled call is GraphQuotaError (429, 2026-11-15); it fails that call only', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeDatabase.create('cache')
      .configure({ url: 'fake://', eager: true })
      .optional()
      .attach();
    const host = new GraphHost();
    await host.connect();
    cache.native.next = fakeLibraryError('quota', 'too many requests');
    const throttled = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    assert.ok(throttled instanceof GraphQuotaError);
    assert.ok(throttled instanceof TooManyRequestsError);
    assert.ok(!(throttled instanceof ServiceUnavailableError));
    assert.equal(throttled.params['$status'], 429);
    assert.equal(connections.find('graphdb', 'cache')?.isUp, true);
    await cache.execute('MATCH (n) RETURN n');
    await host.close();
  });
});
