import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, ServiceUnavailableError, TooManyRequestsError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  GraphAuthenticationError,
  GraphHost,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError } from './fake.ts';

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  graphs.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  it('[5.1.5] a refused grant or a timed-out query fails that call only; the connection stays up', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeDatabase.create('cache').configure({ url: 'fake://' }).optional().attach();
    const host = new GraphHost();
    await host.connect();
    cache.native.next = fakeLibraryError('auth', 'permission denied');
    const denied = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    expect(denied).toBeInstanceOf(GraphAuthenticationError);
    expect(denied).not.toBeInstanceOf(ServiceUnavailableError);
    expect((denied as GraphAuthenticationError).params['$status']).toBeUndefined();
    cache.native.next = fakeLibraryError('timeout', 'query timed out');
    const late = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    expect(late).toBeInstanceOf(GraphTimeoutError);
    expect((late as GraphTimeoutError).params['$status']).toBe(504);
    expect(connections.find('graphdb', 'cache')?.isUp).toBe(true);
    await cache.execute('MATCH (n) RETURN n');
    await host.close();
  });

  it('[5.1.6] an error of the work of a transaction comes out as it is and leaves the connection up', async () => {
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
    expect(error).toBe(own);
    expect(connections.find('graphdb', 'cache')?.isUp).toBe(true);
    cache.native.next = fakeLibraryError('unavailable', 'broken pipe');
    await expect(cache.transaction((tx) => tx.execute('CREATE (n)'))).rejects.toBeInstanceOf(
      GraphUnavailableError,
    );
    expect(connections.find('graphdb', 'cache')?.isUp).toBe(false);
    await host.close();
  });

  it('[5.1.7] a throttled call is GraphQuotaError (429, 2026-11-15); it fails that call only', async () => {
    config.load({ sources: [testTool.source()] });
    const cache = FakeDatabase.create('cache').configure({ url: 'fake://' }).optional().attach();
    const host = new GraphHost();
    await host.connect();
    cache.native.next = fakeLibraryError('quota', 'too many requests');
    const throttled = await testTool.rejectionOf(cache.execute('MATCH (n) RETURN n'));
    expect(throttled).toBeInstanceOf(GraphQuotaError);
    expect(throttled).toBeInstanceOf(TooManyRequestsError);
    expect(throttled).not.toBeInstanceOf(ServiceUnavailableError);
    expect((throttled as GraphQuotaError).params['$status']).toBe(429);
    expect(connections.find('graphdb', 'cache')?.isUp).toBe(true);
    await cache.execute('MATCH (n) RETURN n');
    await host.close();
  });
});
