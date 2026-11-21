// leyyo-define:literal
const ITEMS = ['disable', 'require', 'verify-ca'] as const;
/** The TLS mode of a Dgraph connection: none, TLS with any certificate, or a verified one. */
export type DgraphSslMode = (typeof ITEMS)[number];
/** The TLS modes of a Dgraph connection. */
export const DgraphSslModeItems: readonly [DgraphSslMode, ...DgraphSslMode[]] = ITEMS;
