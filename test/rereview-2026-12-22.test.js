// Re-review 12-22: fixes from the suite re-review (Claude), tested on the live layer's stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeFoundry, settle } from "./support/fake-foundry.mjs";

const { postCardFor } = await import("../scripts/live.js");

function payer(foundry, id) {
    const actor = foundry.makeActor({ id, name: "Thrower" });
    actor.system.resources.mythicPoints = { value: 2, max: 3 };
    return actor;
}
const zonePlan = (extra = {}) => ({ builtin: "zone", spend: { mythicPoints: 1 }, spendOnPlace: true, zone: { centre: "placed", area: { type: "burst", value: 5 }, lasts: { value: 1, unit: "minutes" } }, ...extra });
const used = { data: { name: "Test Vial", uuid: "Item.no-such-vial", system: { description: { value: "" } } } };

test("a point cost on a zone: given back when the zone refuses (nothing left to throw)", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr-zone");
    const result = await postCardFor({ plan: zonePlan(), used, actor, token: null });
    await settle();
    assert.match(String(result?.refused ?? ""), /left to throw/);
    assert.equal(actor.system.resources.mythicPoints.value, 2, "the Mythic Point back");
});

test("a point cost on a zone: never taken when a Requirement refuses first", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr-gate");
    await assert.rejects(postCardFor({ plan: zonePlan({ gate: { lit: true } }), used, actor, token: null }), /isn't lit/);
    assert.equal(actor.system.resources.mythicPoints.value, 2);
    assert.equal(actor.updates.length, 0, "no write at all");
});

// (Astra's 12-22 recheck 4: a paid zone or creature that comes to nothing gives its cost back; a hand-off to the GM keeps it; a spell slot too.)
const placed = (extra = {}) => ({ builtin: "zone", spend: { mythicPoints: 1 }, zone: { centre: "placed", area: { type: "burst", value: 5 }, lasts: { value: 1, unit: "minutes" } }, ...extra });
const plainUsed = { data: { name: "Test Charm", uuid: null, system: { description: { value: "" } } } };
async function withLive(foundry, name, value, run) {
    const had = Object.prototype.hasOwnProperty.call(foundry.ability.live, name), was = foundry.ability.live[name];
    if (value === undefined) delete foundry.ability.live[name]; else foundry.ability.live[name] = value;
    try { return await run(); } finally { if (had) foundry.ability.live[name] = was; else delete foundry.ability.live[name]; }
}
test("Astra's 12-22 recheck 4: a zone placement called off ({ regions: [], message: null }) or dismissed (null) gives the point back; a Region placed keeps it", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr4-zone");
    await withLive(foundry, "startZone", async () => ({ regions: [], message: null }), () => postCardFor({ plan: placed(), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(actor.system.resources.mythicPoints.value, 2, "called off: back");
    await withLive(foundry, "startZone", async () => null, () => postCardFor({ plan: placed(), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(actor.system.resources.mythicPoints.value, 2, "nothing back: back");
    await withLive(foundry, "startZone", async () => ({ regions: [{ uuid: "Region.r" }] }), () => postCardFor({ plan: placed(), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(actor.system.resources.mythicPoints.value, 1, "placed: spent");
});
test("Astra's 12-22 recheck 4: marking it by hand (no ability module) is a hand-off and keeps the point", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr4-manual");
    const result = await withLive(foundry, "startZone", undefined, () => postCardFor({ plan: placed(), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(result?.manual, true);
    assert.equal(actor.system.resources.mythicPoints.value, 1);
});
test("Astra's 12-22 recheck 4: a conjure that makes nothing gives the point back; one creature made keeps it", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr4-conjure");
    const plan = { builtin: "conjure", spend: { mythicPoints: 1 }, creatures: [{ name: "Wolf", count: 1 }] };
    await withLive(foundry, "startConjure", async () => [], () => postCardFor({ plan, used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(actor.system.resources.mythicPoints.value, 2, "none made: back");
    await withLive(foundry, "startConjure", async () => [{ actor: null, token: null }], () => postCardFor({ plan, used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(actor.system.resources.mythicPoints.value, 1, "made: spent");
});
test("Astra's 12-22 recheck 4: a spell slot paid for a zone called off is given back", async () => {
    const foundry = await fakeFoundry();
    const actor = foundry.makeActor({ id: "rr4-slot", name: "Caster" });
    const entry = { name: "Arcane", system: { prepared: { value: "spontaneous" }, slots: { slot3: { value: 2, max: 3 } } }, async update(changes) { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = this; for (const key of keys.slice(0, -1)) at = at[key]; at[keys.at(-1)] = value; } } };
    const base = Object.getOwnPropertyDescriptor(actor, "itemTypes")?.get;
    Object.defineProperty(actor, "itemTypes", { configurable: true, get() { return { ...(base ? base.call(this) : {}), spellcastingEntry: [entry] }; } });
    await withLive(foundry, "startZone", async () => ({ regions: [], message: null }), () => postCardFor({ plan: placed({ spend: { spellSlot: { rank: 3 } } }), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(entry.system.slots.slot3.value, 2, "slot back");
    await withLive(foundry, "startZone", async () => ({ regions: [{ uuid: "Region.r" }] }), () => postCardFor({ plan: placed({ spend: { spellSlot: { rank: 3 } } }), used: plainUsed, actor, token: null }));
    await settle();
    assert.equal(entry.system.slots.slot3.value, 1, "placed: spent");
});

// (Astra's 12-22 second recheck, its boundary probes: two items at once on one payer's two slots; a debit that lands then throws; a prepared
// spell replaced in its place before a cancel.)
for (const mode of ["concurrent", "late", "swap", "cancel"]) test(`Astra's second recheck, slots: ${mode}`, async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, `rr5-${mode}`);
    const slot = { value: 2, max: 3, prepared: [{ id: "a", expended: false }] };
    const entry = { name: "test", system: { prepared: { value: mode === "swap" ? "prepared" : "spontaneous" }, slots: { slot3: slot } }, async update(data) { await new Promise((resolve) => setTimeout(resolve, 10)); for (const [key, value] of Object.entries(data)) slot[key.split(".").pop()] = value; if (mode === "late") throw new Error("after write"); } };
    Object.defineProperty(actor, "itemTypes", { configurable: true, get: () => ({ spellcastingEntry: [entry] }) });
    let calls = 0, index = 0, error = null;
    const go = () => postCardFor({ plan: placed({ spend: { spellSlot: { rank: 3 } } }), used: { data: { ...plainUsed.data, uuid: `Item.charm${++index}` } }, actor, token: null });
    await withLive(foundry, "startZone", async () => { calls++; if (mode === "swap") slot.prepared[0] = { id: "b", expended: true }; return mode === "concurrent" ? { regions: [{}] } : null; }, () => (mode === "concurrent" ? Promise.all([go(), go()]) : go())).catch((thrown) => { error = thrown; });
    await settle();
    if (mode === "concurrent") assert.deepEqual([calls, slot.value], [2, 0], "each paid from its own slot");
    if (mode === "late") { assert.match(String(error?.message), /couldn't be spent/); assert.deepEqual([calls, slot.value], [0, 2], "the landed debit given back"); }
    if (mode === "swap") assert.deepEqual([calls, slot.prepared], [1, [{ id: "b", expended: true }]], "the other spell not readied");
    if (mode === "cancel") assert.deepEqual([calls, slot.value], [1, 2]);
});

test("Astra's 12-22 third recheck: an ordinary card's slot payment alongside a zone's, on two slots with slow writes — each takes its own", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr6-mixed");
    const slot = { value: 2, max: 3 };
    const entry = { name: "test", system: { prepared: { value: "spontaneous" }, slots: { slot3: slot } }, async update(data) { await new Promise((resolve) => setTimeout(resolve, 10)); for (const [key, value] of Object.entries(data)) slot[key.split(".").pop()] = value; } };
    Object.defineProperty(actor, "itemTypes", { configurable: true, get: () => ({ spellcastingEntry: [entry] }) });
    const { paySpend } = await import("../scripts/spend.js");
    await withLive(foundry, "startZone", async () => ({ regions: [{}] }), () => Promise.all([paySpend(actor, { spellSlot: { rank: 3 } }, "Card"), postCardFor({ plan: placed({ spend: { spellSlot: { rank: 3 } } }), used: { data: { ...plainUsed.data, uuid: "Item.charm-mixed" } }, actor, token: null })]));
    await settle();
    assert.equal(slot.value, 0);
});

test("Astra's fourth 12-22 recheck: a slot receipt goes back only to its own entry, its rank there, paid the same way; else the GM is told", async () => {
    const foundry = await fakeFoundry();
    const actor = payer(foundry, "rr7-entry");
    const { refundSlotReceipt } = await import("../scripts/spend.js");
    const make = (id, slot, prepared = "spontaneous", extra = {}) => ({ id, name: "Arcane", system: { prepared: { value: prepared, ...extra }, slots: { slot3: slot } }, async update(data) { slot.value = Object.values(data)[0]; } });
    let entries = [];
    Object.defineProperty(actor, "itemTypes", { configurable: true, get: () => ({ spellcastingEntry: entries }) });
    const receipt = { entryId: "original", entryName: "Arcane", rank: 3, at: null, spellId: null, mode: "pooled" };
    const cases = {};
    const run = async (name, list, given = receipt) => { entries = list; cases[name] = await refundSlotReceipt(actor, given, "Test"); };
    const same = { value: 1, max: 3 }, other = { value: 0, max: 3 }, flexible = { value: 1, max: 3 }, fixed = { value: 1, max: 3 }, noId = { value: 1, max: 3 };
    for (const [casting, max] of [["focus", 3], ["innate", 3], ["spontaneous", 0], ["spontaneous", 1]]) {
        const pool = { value: 2, max };
        entries = [make("original", pool, casting)];
        assert.equal(await refundSlotReceipt(actor, receipt, "Test"), false);
        assert.equal(pool.value, 2);
    }
    await run("same", [make("original", same)]);
    await run("replaced", [make("other", other)]);
    await run("flexible", [make("original", flexible, "prepared", { flexible: true })]);
    await run("prepared", [make("original", fixed, "prepared")]);
    await run("noRank", [{ id: "original", name: "Arcane", system: { prepared: { value: "spontaneous" }, slots: {} }, async update() {} }]);
    await run("noId", [make("x", noId)], { ...receipt, entryId: null });
    assert.deepEqual(cases, { same: true, replaced: false, flexible: true, prepared: false, noRank: false, noId: true });
    assert.deepEqual([same.value, other.value, flexible.value, fixed.value, noId.value], [2, 0, 2, 1, 2]);
});
