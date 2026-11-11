import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, connections, Injectable } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import {
  GraphHost,
  GraphUnavailableError,
  graphs,
  InjectGraph,
  type GraphdbBase,
} from '@leyyo/graphdb';
import { FakeDatabase, FakeLibraryError } from './fake.ts';

afterEach(() => {
  vi.useRealTimers();
  connections.$testReset();
  graphs.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  it('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    const host = new GraphHost();
    await host.connect();
    expect((await health.check()).components['graphdb-main']).toMatchObject({
      status: 'UP',
      critical: false,
    });
    await main.close();
    await host.close();
  });

  it('[5.1.2] an optional connection that cannot open lets the start go on, fails fast and comes back', async () => {
    vi.useFakeTimers();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const cache = FakeDatabase.create('cache').configure({ url: 'fake://' }).optional().attach();
    cache.failOpen = new FakeLibraryError('unavailable', 'refused');
    const host = new GraphHost();
    await host.connect();
    expect((await health.check()).components['graphdb-cache']).toMatchObject({
      status: 'DOWN',
      critical: false,
      required: false,
    });
    await expect(cache.execute('MATCH (n) RETURN n')).rejects.toBeInstanceOf(GraphUnavailableError);
    cache.failOpen = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections.find('graphdb', 'cache')?.isUp).toBe(true);
    await cache.execute('MATCH (n) RETURN n');
    await host.close();
  });

  it('[5.1.3] a required connection that cannot open stops the start', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    main.failOpen = new FakeLibraryError('unavailable', 'refused');
    await expect(new GraphHost().connect()).rejects.toBeInstanceOf(GraphUnavailableError);
  });

  it('[5.1.4] the classes that inject a connection are its users', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    FakeDatabase.create('friends').configure({ url: 'fake://' }).attach();
    @Injectable()
    class FriendRepo {
      @InjectGraph('friends') accessor db!: GraphdbBase;
    }
    const host = new GraphHost();
    await host.connect();
    expect(new FriendRepo().db.name).toBe('friends');
    expect((await health.check()).components['graphdb-friends']).toMatchObject({
      required: true,
      usedBy: ['FriendRepo'],
    });
    await host.close();
  });
});
