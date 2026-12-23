import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
import { config, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GRAPHDB_DEFAULT_STREAM_BATCH_ROWS,
  GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  graphdbMetrics,
  graphs,
  GraphTimeoutError,
  GraphUnavailableError,
} from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError } from './fake.ts';
import { recordedCount, recordedTotal } from './recorded.ts';

const URL = { url: 'fake://' };

/** The shipments of a route of Velo's delivery graph, as the rows of a large answer. */
const shipments = (count: number): { id: number }[] =>
  Array.from({ length: count }, (_unused, index) => ({ id: index + 1 }));

afterEach(async () => {
  graphdbMetrics.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('stream', () => {
  test('[graphdb-t216] a stream gives the rows one by one and is counted as one operation', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const db = FakeDatabase.create('main').configure(URL).attach();
    await db.connect();
    db.streamSource = shipments(5);
    const ids: number[] = [];
    for await (const row of db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
      ids.push(row.id);
    }
    testMatch.same(ids, [1, 2, 3, 4, 5]);
    testMatch.same(db.cursors, [
      { batchRows: GRAPHDB_DEFAULT_STREAM_BATCH_ROWS, read: 5, isReleased: true },
    ]);
    const labels = { connection: 'main', op: 'stream' };
    assert.equal(recordedTotal(infra, 'graphdb_operations_total', { ...labels, result: 'ok' }), 1);
    assert.equal(recordedCount(infra, 'graphdb_operation_duration_seconds', labels), 1);
    await db.close();
  });

  test('[graphdb-t217] a loop broken off halfway gives the cursor back and counts as ok', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const db = FakeDatabase.create('main').configure(URL).attach();
    await db.connect();
    db.streamSource = shipments(100);
    for await (const row of db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
      if (row.id === 3) {
        break;
      }
    }
    testMatch.like(db.cursors[0], { read: 3, isReleased: true });
    // A loop that throws gives it back too, and the error of the loop comes out as it is.
    const failure = fakeLibraryError('other', 'the reader failed');
    const thrown = await testTool.rejectionOf(
      (async () => {
        for await (const row of db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
          if (row.id === 2) {
            throw failure;
          }
        }
      })(),
    );
    assert.equal(thrown, failure);
    testMatch.like(db.cursors[1], { read: 2, isReleased: true });
    assert.equal(
      recordedTotal(infra, 'graphdb_operations_total', {
        connection: 'main',
        op: 'stream',
        result: 'ok',
      }),
      2,
    );
    await db.close();
  });

  test('[graphdb-t218] a read that fails is mapped with the operation stream, counted as an error, and the cursor given back', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    const db = FakeDatabase.create('main').configure(URL).attach();
    await db.connect();
    db.streamSource = shipments(2);
    db.streamFailure = fakeLibraryError('unavailable', 'the socket closed');
    const ids: number[] = [];
    const error = await testTool.rejectionOf(
      (async () => {
        for await (const row of db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
          ids.push(row.id);
        }
      })(),
    );
    testMatch.same(ids, [1, 2]);
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { connection: 'main', driver: 'fake', op: 'stream' });
    testMatch.like(db.cursors[0], { isReleased: true });
    assert.equal(
      recordedTotal(infra, 'graphdb_operations_total', {
        connection: 'main',
        op: 'stream',
        result: 'error',
      }),
      1,
    );
    await db.close();
  });

  test('[graphdb-t219] a reader that takes no row for streamIdleTimeoutMs loses the stream: the cursor goes back and its next read is GraphTimeoutError', async () => {
    assert.equal(GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS, 60_000);
    const db = FakeDatabase.create('main')
      .configure({ ...URL, streamIdleTimeoutMs: 30 })
      .attach();
    await db.connect();
    db.streamSource = shipments(10);
    const rows = db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id');
    testMatch.like(await rows.next(), { value: { id: 1 } });
    // The export of a report stops reading: its HTTP client went away.
    await sleep(120);
    testMatch.like(db.cursors[0], { read: 1, isReleased: true });
    const error = await testTool.rejectionOf(rows.next());
    assert.ok(error instanceof GraphTimeoutError);
    testMatch.like(error.params, { op: 'stream', streamIdleTimeoutMs: 30 });
    // 0 turns the limit off.
    const patient = FakeDatabase.create('patient')
      .configure({ ...URL, streamIdleTimeoutMs: 0 })
      .attach();
    await patient.connect();
    patient.streamSource = shipments(2);
    const kept = patient.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id');
    await kept.next();
    await sleep(60);
    testMatch.like(await kept.next(), { value: { id: 2 } });
    await kept.return();
    await db.close();
    await patient.close();
  });

  test('[graphdb-t220] a stream of a transaction reads inside it; a read after its end is a developer error', async () => {
    const db = FakeDatabase.create('main').configure(URL).attach();
    await db.connect();
    db.streamSource = shipments(4);
    let kept: AsyncIterator<{ id: number }> | undefined;
    const ids = await db.transaction(async (tx) => {
      const read: number[] = [];
      for await (const row of tx.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
        read.push(row.id);
        if (row.id === 2) {
          break;
        }
      }
      kept = tx
        .stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')
        [Symbol.asyncIterator]();
      await kept.next();
      return read;
    });
    testMatch.same(ids, [1, 2]);
    testMatch.like(db.cursors[0], { read: 2, isReleased: true });
    assert.equal(
      await testTool.rejectionCodeOf(async () => kept?.next()),
      'leyyo.graphdb.transaction-ended',
    );
    testMatch.like(db.cursors[1], { isReleased: true });
    // A driver whose transaction has no stream of its own reads whole through its run.
    db.streamSource = undefined;
    db.native.next = shipments(2);
    const whole = await db.transaction(async (tx) => {
      const read: number[] = [];
      for await (const row of tx.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id')) {
        read.push(row.id);
      }
      return read;
    });
    testMatch.same(whole, [1, 2]);
    await db.close();
  });

  test('[graphdb-t221] streamBatchRows goes to the driver: 1000 by default, 0 leaves it to the library, a fraction is refused', async () => {
    assert.equal(GRAPHDB_DEFAULT_STREAM_BATCH_ROWS, 1000);
    const sized = FakeDatabase.create('sized')
      .configure({ ...URL, streamBatchRows: 50 })
      .attach();
    const own = FakeDatabase.create('own')
      .configure({ ...URL, streamBatchRows: 0 })
      .attach();
    for (const db of [sized, own]) {
      await db.connect();
      db.streamSource = shipments(1);
      for await (const row of db.stream('MATCH (s:Shipment) RETURN s.id AS id')) {
        assert.ok(row);
      }
      await db.close();
    }
    assert.equal(sized.cursors[0]?.batchRows, 50);
    assert.equal(own.cursors[0]?.batchRows, undefined);
    const wrong = FakeDatabase.create('wrong')
      .configure({ ...URL, streamBatchRows: 1.5 })
      .attach();
    assert.equal(
      await testTool.rejectionCodeOf(() => wrong.connect()),
      'leyyo.graphdb.invalid-option',
    );
  });

  test('[graphdb-t222] nothing runs before the first row is asked for; a closed connection fails there with GraphUnavailableError; a driver without a cursor reads whole', async () => {
    const db = FakeDatabase.create('main').configure(URL).attach();
    await db.connect();
    db.native.next = shipments(3);
    const rows = db.stream<{ id: number }>('MATCH (s:Shipment) RETURN s.id AS id');
    assert.equal(db.native.calls.length, 0);
    testMatch.like(await rows.next(), { value: { id: 1 } });
    // The driver has no stream of its own: the answer was read whole through run.
    assert.equal(db.native.calls.length, 1);
    assert.equal(db.cursors.length, 0);
    await rows.return();
    await db.close();
    const error = await testTool.rejectionOf(db.stream('MATCH (s:Shipment) RETURN s').next());
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'stream' });
  });
});
