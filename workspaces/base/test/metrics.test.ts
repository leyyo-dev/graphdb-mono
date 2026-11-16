import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { graphdbMetrics, graphs } from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError } from './fake.ts';
import { recordedCount, recordedLabelValues, recordedTotal } from './recorded.ts';

afterEach(async () => {
  graphdbMetrics.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('[7.1] metrics', () => {
  test('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const db = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    await db.connect();
    await db.execute('MATCH (p:Person {id: $id}) RETURN p', { id: 'node-42' });
    db.native.next = fakeLibraryError('constraint', 'exists', 'person_id');
    await assert.rejects(db.execute('CREATE (p:Person {id: $id})', { id: 'node-42' }));
    db.native.next = fakeLibraryError('other', 'broken');
    await assert.rejects(db.execute('MATCH (n:Broken) RETURN n'));
    await db.ping();
    const total = (op: string, result: string): number =>
      recordedTotal(infra, 'graphdb_operations_total', { connection: 'main', op, result });
    assert.equal(total('connect', 'ok'), 1);
    assert.equal(total('execute', 'ok'), 1);
    assert.equal(total('execute', 'conflict'), 1);
    assert.equal(total('execute', 'error'), 1);
    assert.equal(total('ping', 'ok'), 1);
    const duration = 'graphdb_operation_duration_seconds';
    assert.equal(recordedCount(infra, duration, { connection: 'main', op: 'execute' }), 3);
    // Never the query, its parameters, node ids or graph labels (inf.4.3).
    const values = recordedLabelValues(infra);
    assert.ok(!values.some((v) => v.includes('MATCH')));
    assert.ok(!values.some((v) => v.includes('Person')));
    assert.ok(!values.some((v) => v.includes('node-42')));
    await db.close();
  });
});
