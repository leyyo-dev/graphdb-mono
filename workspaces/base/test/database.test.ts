import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Injectable } from '@leyyo/core';
import {
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphHost,
  GraphUnavailableError,
  graphs,
  InjectGraph,
  type GraphdbBase,
} from '@leyyo/graphdb';
import { FakeDatabase, FakeLibraryError, OtherDatabase } from './fake.ts';

/** The key of a developer error, or `undefined` for anything else. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

const URL = { url: 'fake://' };

afterEach(() => {
  graphs.$testReset();
});

describe('[3.1] pool', () => {
  it('[3.1.1] finds an attached connection by its name, `main` without one', () => {
    const main = FakeDatabase.create('social').configure(URL).attach();
    const unnamed = FakeDatabase.create().configure(URL).attach();
    expect(unnamed.name).toBe('main');
    expect(graphs.get('social')).toBe(main);
    expect(graphs.get()).toBe(unnamed);
    expect(graphs.find('other')).toBeUndefined();
    expect(graphs.list()).toEqual([main, unnamed]);
  });

  it('[3.1.2] get throws for a missing name', () => {
    expect(codeOf(() => graphs.get('other'))).toBe('leyyo.graphdb.not-found');
  });

  it('[3.1.3] gets a connection typed by its class, and checks the class', () => {
    const main = FakeDatabase.create('main').configure(URL).attach();
    expect(graphs.get(FakeDatabase, 'main')).toBe(main);
    expect(codeOf(() => graphs.get(OtherDatabase, 'main'))).toBe('leyyo.graphdb.wrong-class');
  });

  it('[3.1.4] refuses a second connection of the same name', () => {
    FakeDatabase.create('main').configure(URL).attach();
    expect(codeOf(() => FakeDatabase.create('main').configure(URL).attach())).toBe(
      'leyyo.graphdb.duplicate-name',
    );
  });
});

describe('[3.2] setup', () => {
  it('[3.2.1] a setup is attached once', () => {
    const setup = FakeDatabase.create('a').configure(URL);
    setup.attach();
    expect(codeOf(() => setup.attach())).toBe('leyyo.graphdb.attached');
  });

  it('[3.2.2] .configure() is called once and is required', () => {
    expect(codeOf(() => FakeDatabase.create('a').configure(URL).configure(URL))).toBe(
      'leyyo.graphdb.repeated-option',
    );
    expect(codeOf(() => FakeDatabase.create('b').attach())).toBe('leyyo.graphdb.missing-options');
  });

  it('[3.2.3] a name is kebab-case', () => {
    expect(codeOf(() => FakeDatabase.create('Main').configure(URL).attach())).toBe(
      'leyyo.graphdb.invalid-name',
    );
  });
});

describe('[3.3] host', () => {
  it('[3.3.1] opens every connection at bootstrap and closes them at shutdown', async () => {
    const one = FakeDatabase.create('one').configure(URL).attach();
    const two = FakeDatabase.create('two').configure(URL).attach();
    const host = new GraphHost();
    await host.connect();
    expect([one.isConnected, two.isConnected]).toEqual([true, true]);
    const native = one.native;
    await host.close();
    expect([one.isConnected, two.isConnected]).toEqual([false, false]);
    expect(native.isClosed).toBe(true);
  });

  it('[3.3.2] a setup left without attach() and its options stops the bootstrap', async () => {
    FakeDatabase.create('lost');
    await expect(new GraphHost().connect()).rejects.toThrow(DeveloperError);
  });

  it('[3.3.3] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const db = FakeDatabase.create('broken').configure(URL).attach();
    db.failOpen = new FakeLibraryError('other', 'refused');
    const error = await new GraphHost().connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GraphDatabaseError);
    expect((error as GraphDatabaseError).params).toMatchObject({
      database: 'broken',
      op: 'connect',
    });
  });
});

describe('[3.4] execute and errors', () => {
  it('[3.4.1] passes the query and its parameters to the driver', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    db.native.next = [{ id: 1 }];
    const result = await db.execute('MATCH (n {id: $id}) RETURN n.id AS id', { id: 1 });
    expect(result).toEqual({ rows: [{ id: 1 }] });
    expect(db.native.calls).toEqual([
      { query: 'MATCH (n {id: $id}) RETURN n.id AS id', params: { id: 1 } },
    ]);
  });

  it('[3.4.2] runs nothing before connect', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await expect(db.execute('RETURN 1')).rejects.toThrow(GraphUnavailableError);
    await expect(db.ping()).rejects.toThrow(GraphUnavailableError);
    expect(codeOf(() => db.native)).toBe('leyyo.graphdb.not-open');
  });

  it('[3.4.3] maps the errors of the library, the original as the cause', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    const original = new FakeLibraryError('constraint', 'already exists', 'uq_id');
    db.native.next = original;
    const error = await db.execute('CREATE').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GraphConstraintError);
    expect((error as GraphConstraintError).params).toMatchObject({
      database: 'main',
      op: 'execute',
      constraint: 'uq_id',
    });
    expect((error as GraphConstraintError).$causes).toContain(original);
  });

  it('[3.4.4] a conflict is GraphConflictError with the operation the caller gives', () => {
    const db = FakeDatabase.create().configure(URL).attach();
    const error = db.mapError(new FakeLibraryError('conflict', 'deadlock'), 'transfer');
    expect(error).toBeInstanceOf(GraphConflictError);
    expect(error.params).toMatchObject({ op: 'transfer' });
  });

  it('[3.4.5] an unknown error is GraphDatabaseError; an error of the platform stays', () => {
    const db = FakeDatabase.create().configure(URL).attach();
    expect(db.mapError(new FakeLibraryError('other'))).toBeInstanceOf(GraphDatabaseError);
    const own = new GraphUnavailableError({ database: 'x', op: 'y' });
    expect(db.mapError(own)).toBe(own);
  });

  it('[3.4.6] ping runs the ping query of the driver', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    await db.ping();
    expect(db.native.calls).toEqual([{ query: 'PING' }]);
  });
});

describe('[3.5] injection', () => {
  it('[3.5.1] injects a connection by its name and by its class', () => {
    @Injectable()
    class FriendService {
      @InjectGraph() accessor main!: GraphdbBase;
      @InjectGraph('social') accessor social!: GraphdbBase;
      @InjectGraph(FakeDatabase, 'social') accessor typed!: FakeDatabase;
      @InjectGraph(OtherDatabase, 'social') accessor wrong!: OtherDatabase;
    }
    const service = new FriendService();
    const main = FakeDatabase.create().configure(URL).attach();
    const social = FakeDatabase.create('social').configure(URL).attach();
    expect(service.main).toBe(main);
    expect(service.social).toBe(social);
    expect(service.typed).toBe(social);
    expect(codeOf(() => service.wrong)).toBe('leyyo.graphdb.wrong-class');
  });
});
