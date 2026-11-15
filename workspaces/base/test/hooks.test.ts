import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { sourceHooks, type SourceOpened } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs, type GraphdbHook } from '@leyyo/graphdb';
import { GraphdbMemory } from '@leyyo/graphdb/testing';

// The hooks of the area and of one connection are in the contract suite (contract.test.ts, [9.7]
// and [9.8]); these are the fields the memory graph reports and its own hooks.

afterEach(() => {
  graphs.$testReset();
  sourceHooks.$testReset();
});

describe('[8.1] hooks of the graph connections', () => {
  test('[8.1.1] a hook object gets opened and closed with the fields of the connection', async () => {
    const opened: SourceOpened[] = [];
    const hook: GraphdbHook = {
      opened: (e) => {
        opened.push(e);
      },
    };
    graphs.hook(hook);
    const db = GraphdbMemory.create('social').configure({}).attach();
    await db.connect();
    await testTool.flush();
    assert.equal(opened.length, 1);
    testMatch.like(opened[0], {
      area: 'graphdb',
      tech: 'memory',
      name: 'social',
      given: 'options',
      fields: {},
      omitted: [],
      hasNative: false,
    });
    assert.match(opened[0]?.driver ?? '', /GraphdbMemory$/);
    await db.close();
  });
});

describe('[8.2] hooks of one connection', () => {
  test('[8.2.1] a connection with its own hook sends to it, not to the hook of graphs', async () => {
    const area: string[] = [];
    const own: string[] = [];
    graphs.hook({ opened: (e) => void area.push(e.name) });
    const db = GraphdbMemory.create('social')
      .configure({})
      .hook({ opened: (e) => void own.push(e.name) })
      .attach();
    await db.connect();
    await db.close();
    await testTool.flush();
    testMatch.same(own, ['social']);
    testMatch.same(area, []);
  });
});
