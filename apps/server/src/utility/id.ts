// Record ids: a number that sorts by creation time and stays a safe integer. Only one process writes, so no node bits.

const ID_EPOCH = Date.UTC(2020, 0, 1);
const ID_COUNTER_BITS = 10;
const ID_COUNTER_MULTIPLIER = 2 ** ID_COUNTER_BITS;
const ID_COUNTER_MASK = ID_COUNTER_MULTIPLIER - 1;

let lastIdMs = 0;
let idCounter = 0;

/**
 * Generate a new ID: milliseconds since 2020-01-01 in the high bits and a 10-bit counter in the low bits.
 * Ids are monotonically increasing, so they sort by creation time, and stay below 2^53 (a safe integer).
 */
export function generateId(): number {
    // Use the virtual millisecond if it has run ahead of the clock (counter overflow), otherwise the real clock.
    const ms = Math.max(Date.now() - ID_EPOCH, lastIdMs);
    if (ms !== lastIdMs) {
        // A new millisecond: restart the counter.
        lastIdMs = ms;
        idCounter = 0;
    } else if (++idCounter > ID_COUNTER_MASK) {
        // The counter overflowed inside a single millisecond: move to the next millisecond instead of reusing ids.
        lastIdMs = ms + 1;
        idCounter = 0;
    }
    return lastIdMs * ID_COUNTER_MULTIPLIER + idCounter;
}

/**
 * Continue after the largest stored ID, so a restart or a clock moved backwards never reissues an ID. Only moves
 * forward: an ID below the last one issued is ignored.
 */
export function initIdGenerator(maxId: number): void {
    if (maxId <= lastIdMs * ID_COUNTER_MULTIPLIER + idCounter) return;
    lastIdMs = Math.floor(maxId / ID_COUNTER_MULTIPLIER);
    idCounter = maxId % ID_COUNTER_MULTIPLIER;
}
