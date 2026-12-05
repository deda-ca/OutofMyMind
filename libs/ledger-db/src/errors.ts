export type LedgerErrorCode =
    | 'invalid' // a record its schema refuses, a value typed JSON can't carry, a call given what it can't use
    | 'parent' // a record whose parent isn't there
    | 'children' // a record with children, deleted or purged without them
    | 'conflict' // an undo over a record changed since
    | 'not-undoable'
    | 'not-found'
    | 'exists' // an id or a name already used, or a file where a new one is written
    | 'declared' // a collection the code declares, changed by a call: change its declaration instead
    | 'newer' // a file, or a schema, newer than this code
    | 'format' // not a Ledger DB file
    | 'damaged'
    | 'broken' // a write failed and couldn't be taken back, or the file was changed by something else: open the file again
    | 'locked' // the file is open to write elsewhere (its process in `<file>.lock`)
    | 'purge-pending' // a purge is done (the records forgotten), but the rewrite that takes their bytes out of the file failed
    | 'closed';

export class LedgerError extends Error {
    readonly code: LedgerErrorCode;
    constructor(code: LedgerErrorCode, message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.code = code;
        this.name = 'LedgerError';
    }
}

export function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
