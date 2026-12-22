// (2026-12-20, Astra's batch-3 review: two cards for the last vial made two areas.) Writes that share a key — an owned stack, a card —
// one at a time on this client: each waits for the one before it, and reads what it needs fresh.
const QUEUES = new Map();
export function serially(key, task) {
    const id = key?.id ?? key;
    // (Nothing waiting: it starts at once, as it did before there was a queue.)
    const before = QUEUES.get(id);
    let run;
    if (before) run = before.then(task);
    else {
        try {
            run = Promise.resolve(task());
        } catch (error) {
            run = Promise.reject(error);
        }
    }
    const tail = run.catch(() => {});
    QUEUES.set(id, tail);
    tail.then(() => {
        if (QUEUES.get(id) === tail) QUEUES.delete(id);
    });
    return run;
}

// (Batch 12, Astra's standards 3: the one queue for keyed jobs, each caller with its own map — an item's activations, a card's Apply, a
// payer's points: each job waits for the one before it under the same key; the map forgets a key once its last job settles.)
export function queueOn(jobs, key, work) {
    const run = (jobs.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    jobs.set(key, run);
    run.finally(() => { if (jobs.get(key) === run) jobs.delete(key); }).catch(() => {});
    return run;
}

// (Second suite review, 12-21: a GM and a player pressing one soul card together released its soul twice.) The special cards' presses, on the
// active GM's client: one at a time for each item — every card of it reads and writes the same record —, so the next finds the card applied.
const ITEM_CARDS = new Map();
export const oncePerItem = (message, state, work) => queueOn(ITEM_CARDS, state?.item?.uuid ?? message.id, work);
