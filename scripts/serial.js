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
