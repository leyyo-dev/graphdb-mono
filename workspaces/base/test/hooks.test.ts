import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HookSet,
  sourceHooks,
  type HookTransport,
  type SourceClosed,
  type SourceOpened,
} from '@leyyo/core';
import { graphs, type GraphdbHook } from '@leyyo/graphdb';
import { GraphdbMemory } from '@leyyo/graphdb/testing';

/** Lets the hooks, which run after the work without being awaited, finish. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A transport that keeps what it was sent. */
function recordingTransport(sent: { channel: string; data: object }[]): HookTransport {
  return {
    send: (channel, data) => {
      sent.push({ channel, data });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error('not used')),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
}

afterEach(() => {
  graphs.$testReset();
  sourceHooks.$testReset();
  vi.restoreAllMocks();
});

describe('[8.1] hooks of the graph connections', () => {
  it('[8.1.1] a hook object gets opened and closed with the fields of the connection', async () => {
    const opened: SourceOpened[] = [];
    const closed: SourceClosed[] = [];
    const hook: GraphdbHook = {
      opened: (e) => {
        opened.push(e);
      },
      closed: (e) => {
        closed.push(e);
      },
    };
    graphs.hook(hook);
    const db = GraphdbMemory.create('social').configure({}).attach();
    await db.connect();
    await flush();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      area: 'graphdb',
      tech: 'memory',
      name: 'social',
      given: 'options',
      fields: {},
      omitted: [],
      hasNative: false,
    });
    expect(opened[0]?.driver).toMatch(/GraphdbMemory$/);
    expect(opened[0]?.sharedWith).toBeUndefined();
    expect(Date.parse(opened[0]?.openedAt ?? '')).not.toBeNaN();
    expect(closed).toHaveLength(0);

    await db.close();
    await flush();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ area: 'graphdb', tech: 'memory', name: 'social' });
    expect(closed[0]?.openMs).toBeGreaterThanOrEqual(0);
    expect(Date.parse(closed[0]?.closedAt ?? '')).not.toBeNaN();
  });

  it('[8.1.2] a transport gets the events on graphdb.opened and graphdb.closed', async () => {
    const sent: { channel: string; data: object }[] = [];
    graphs.hook(recordingTransport(sent));
    const db = GraphdbMemory.create().configure({}).attach();
    await db.connect();
    await db.close();
    await flush();
    expect(sent.map((s) => s.channel)).toEqual(['graphdb.opened', 'graphdb.closed']);
    expect(sent[0]?.data).toMatchObject({ area: 'graphdb', tech: 'memory', name: 'main' });
    expect(sent[1]?.data).toMatchObject({ area: 'graphdb', tech: 'memory', name: 'main' });
  });

  it('[8.1.3] without a hook nothing is built', async () => {
    // Core asks the set whether a hook would take the event; nothing may be emitted.
    const original = Object.getOwnPropertyDescriptor(HookSet.prototype, '$leyyo');
    const emit = vi.fn();
    vi.spyOn(HookSet.prototype, '$leyyo', 'get').mockImplementation(function (
      this: HookSet<object>,
    ) {
      const view = original?.get?.call(this) as HookSet<object>['$leyyo'];
      return { ...view, emit };
    });
    const db = GraphdbMemory.create().configure({}).attach();
    await db.connect();
    await db.close();
    await flush();
    expect(emit).not.toHaveBeenCalled();
  });

  it('[8.1.4] a failing hook or transport fails neither connect nor close', async () => {
    graphs.hook({
      opened: () => {
        throw new Error('hook down');
      },
      closed: () => Promise.reject(new Error('hook down')),
    });
    graphs.hook({
      send: () => Promise.reject(new Error('transport down')),
      request: () => Promise.reject(new Error('not used')),
      consume: () => Promise.resolve(() => Promise.resolve()),
    });
    const db = GraphdbMemory.create().configure({}).attach();
    await expect(db.connect()).resolves.toBeUndefined();
    expect(db.isConnected).toBe(true);
    await expect(db.close()).resolves.toBeUndefined();
    await flush();
  });

  it('[8.1.5] $testReset forgets the hooks', async () => {
    const opened: SourceOpened[] = [];
    graphs.hook({ opened: (e) => void opened.push(e) });
    graphs.$testReset();
    const db = GraphdbMemory.create().configure({}).attach();
    await db.connect();
    await flush();
    expect(opened).toHaveLength(0);
  });
});

/** A hook that keeps the names of the connections it was told about, by event. */
function recordingHook(): { hook: GraphdbHook; opened: string[]; closed: string[] } {
  const opened: string[] = [];
  const closed: string[] = [];
  return {
    hook: {
      opened: (e) => void opened.push(e.name),
      closed: (e) => void closed.push(e.name),
    },
    opened,
    closed,
  };
}

describe('[8.2] hooks of one connection', () => {
  it('[8.2.1] a connection with its own hook sends to it, not to the hook of graphs', async () => {
    const area = recordingHook();
    const own = recordingHook();
    graphs.hook(area.hook);
    const db = GraphdbMemory.create('social').configure({}).hook(own.hook).attach();
    await db.connect();
    await db.close();
    await flush();
    expect(own.opened).toEqual(['social']);
    expect(own.closed).toEqual(['social']);
    expect(area.opened).toEqual([]);
    expect(area.closed).toEqual([]);
  });

  it('[8.2.2] another connection without its own hook still sends to the hook of graphs', async () => {
    const area = recordingHook();
    const own = recordingHook();
    graphs.hook(area.hook);
    const social = GraphdbMemory.create('social').configure({}).hook(own.hook).attach();
    const main = GraphdbMemory.create().configure({}).attach();
    await social.connect();
    await main.connect();
    await flush();
    expect(own.opened).toEqual(['social']);
    expect(area.opened).toEqual(['main']);
  });

  it('[8.2.3] a hook of graphs with override takes the events and the own hook is skipped', async () => {
    const area = recordingHook();
    const plain = recordingHook();
    const own = recordingHook();
    graphs.hook(area.hook, { override: true });
    graphs.hook(plain.hook);
    const db = GraphdbMemory.create('social').configure({}).hook(own.hook).attach();
    await db.connect();
    await db.close();
    await flush();
    expect(area.opened).toEqual(['social']);
    expect(area.closed).toEqual(['social']);
    expect(plain.opened).toEqual([]);
    expect(own.opened).toEqual([]);
    expect(own.closed).toEqual([]);
  });

  it('[8.2.4] a hook of every data source reaches a graph connection', async () => {
    const every = recordingHook();
    const sent: { channel: string; data: object }[] = [];
    sourceHooks.hook(every.hook);
    sourceHooks.hook(recordingTransport(sent));
    const db = GraphdbMemory.create().configure({}).attach();
    await db.connect();
    await db.close();
    await flush();
    expect(every.opened).toEqual(['main']);
    expect(every.closed).toEqual(['main']);
    expect(sent.map((s) => s.channel)).toEqual(['graphdb.opened', 'graphdb.closed']);
  });

  it('[8.2.5] .hook(...) may be called several times; each hook gets the events', async () => {
    const first = recordingHook();
    const second = recordingHook();
    const db = GraphdbMemory.create().configure({}).hook(first.hook).hook(second.hook).attach();
    await db.connect();
    await flush();
    expect(first.opened).toEqual(['main']);
    expect(second.opened).toEqual(['main']);
  });

  it('[8.2.6] .hook(...) after attach is refused', () => {
    const setup = GraphdbMemory.create().configure({});
    setup.attach();
    expect(() => setup.hook(recordingHook().hook)).toThrow(/already attached/);
  });
});
