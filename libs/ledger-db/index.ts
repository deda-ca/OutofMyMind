/**
 * Ledger DB (README.md): one file, written a change at a time, every version kept; MongoDB's calls on top.
 * What the package exports, and nothing else.
 */
export { FORMAT, FORMAT_VERSION, COLLECTIONS, CHANGES } from './src/block.ts';
export { defineCollection, idMaker, type CollectionDeclaration, type Document, type Filter, type Migration, type Sort } from './src/collection.ts';
export { LedgerError, type LedgerErrorCode } from './src/errors.ts';
export {
    Collection,
    INDEX_ENTRY_BYTES,
    LedgerDB,
    type ChangeEvent,
    type ChangeInfo,
    type ChangeScope,
    type CollectionInfo,
    type CollectionMemory,
    type CollectionReader,
    type CollectionStats,
    type CollectionVersion,
    type EntriesOptions,
    type CollectionOptions,
    type FindOptions,
    type HistoryEntry,
    type LedgerLog,
    type LedgerMemoryStats,
    type LedgerOptions,
    type LedgerReader,
    type LedgerStats,
    type ListChangesOptions,
    type Meta,
    type NewDocument,
    type UndoableTest,
    type VersionEntry
} from './src/ledger-db.ts';
export type { CollectionRecord, Damage, HistoryRule, LoadRule, MigrationStep, ParentRule, SchemaKind } from './src/log.ts';
export { FileStorage, MemoryStorage, type LedgerStorage } from './src/storage.ts';
export { check, dump, load, type CheckReport, type DumpBlock, type HistoryDump, type LedgerDump, type LoadOptions, type PlainDump } from './src/tools.ts';
export { fromTyped, toTyped } from './src/typed-json.ts';
