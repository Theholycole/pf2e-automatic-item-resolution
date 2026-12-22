// Second suite review (12-21): a GM and a player pressing one special card together apply it once; two cards of one item take turns.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const run = spawnSync(process.execPath, [fileURLToPath(new URL("./support/special-cards-run.mjs", import.meta.url))], { encoding: "utf8" });
const out = run.status === 0 ? JSON.parse(run.stdout.trim().split("\n").at(-1)) : null;
test("the special cards ran", () => assert.ok(out, run.stderr));
test("a soul card pressed twice at once releases one soul, once", () => assert.deepEqual(out.oneCard, { effects: 1, souls: 1 }));
test("two cards of one weapon pressed at once each release a soul of their own", () => assert.deepEqual(out.twoCards, { effects: 2, souls: 0 }));
test("a skill swap pressed twice at once swaps once", () => assert.equal(out.swap, 1));
test("a press that failed leaves the card open for another", () => assert.deepEqual(out.retry, ["That soul isn't stored in it any more.", 1]));
test("every special card's presses go through the queue", () => assert.deepEqual(out.queued, []));
