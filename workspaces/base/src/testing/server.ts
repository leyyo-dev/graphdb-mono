import type { GraphdbServerOptions } from '@leyyo/graphdb';

/**
 * The server of a driver's tests from its own keys (`dsr.7.1`): `<PREFIX>_URL`, `_USER`,
 * `_PASSWORD`, `_DATABASE`; `undefined` when `<PREFIX>_URL` is not set, so the suite is skipped.
 * `graphServerOf('GRAPHDB_NEO4J')`.
 */
export function graphServerOf(prefix: string): GraphdbServerOptions | undefined {
  const key = (field: string): string | undefined => process.env[`${prefix}_${field}`];
  const url = key('URL');
  if (url === undefined) {
    return undefined;
  }
  const user = key('USER');
  const password = key('PASSWORD');
  const database = key('DATABASE');
  return {
    url,
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
  };
}
