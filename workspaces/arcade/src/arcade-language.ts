// samet-define:literal
const ITEMS = ['sql', 'sqlscript', 'cypher', 'opencypher', 'gremlin', 'graphql', 'mongo'] as const;
/** A query language of ArcadeDB's HTTP API. */
export type ArcadeLanguage = (typeof ITEMS)[number];
/** The query languages of ArcadeDB's HTTP API. */
export const ArcadeLanguageItems: readonly [ArcadeLanguage, ...ArcadeLanguage[]] = ITEMS;
