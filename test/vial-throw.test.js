// (2026-12-20, Astra's batch-3 review, from its vial.mjs: the ways card → this module's zone → the ability module's startZone, over document
// doubles.) A thrown vial makes one area and is used up once: two cards for the last one, two choices at once, a refused write, another
// scene, no ability module.
import base from "node:test";
import assert from "node:assert/strict";

// (The suite runs in one process: the globals these doubles set are put back after each test.)
const NAMES = ["CONST", "canvas", "ChatMessage", "ui", "game", "fromUuid"];
const test = (name, fn) => base(name, async (t) => {
    const saved = Object.fromEntries(NAMES.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    try {
        await fn(t);
    } finally {
        for (const key of NAMES) {
            if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
            else delete globalThis[key];
        }
    }
});

const { startZone } = await import("../../pf2e-automatic-ability-resolution/scripts/zones.js");
const { startItemZone } = await import("../scripts/zones.js");
const { applyWaysCard } = await import("../scripts/ways.js");
const { createWaysCard } = await import("../src/live/ways-card.js");

function world(mode, { quantity = 1 } = {}) {
    const counts = { stock: quantity, regions: 0, picks: 0 };
    const live = new Set();
    const region = () => {
        const made = { uuid: `r${++counts.regions}`, name: "Volatile Vial", delete: async () => { if (mode === "bothVeto") throw new Error("vetoed"); counts.regions--; live.delete(made.uuid); } };
        live.add(made.uuid);
        return made;
    };
    const errors = [];
    const scene = { id: "s", name: "Battle", grid: { size: 100, distance: 5 }, createEmbeddedDocuments: async (_kind, [data]) => { Object.defineProperty(counts, "made", { value: data, configurable: true }); return [region()]; } };
    const token = { parent: scene, id: "t", uuid: "Token.t", x: 200, y: 200, width: 1, height: 1 };
    const actor = { uuid: "Actor.A", name: "Alchemist", getActiveTokens: () => [token] };
    const vial = { actor, uuid: "Item.V", system: { get quantity() { return counts.stock; } }, update: async (data) => { if (mode !== "veto" && mode !== "bothVeto" && mode !== "missingVeto") counts.stock = data["system.quantity"]; }, delete: async () => { if (mode !== "veto" && mode !== "bothVeto" && mode !== "missingVeto") counts.stock = 0; if (mode === "late") throw new Error("after the delete"); } };
    Object.assign(globalThis, {
        CONST: { GRID_SNAPPING_MODES: { VERTEX: 1, CENTER: 2 } },
        canvas: { grid: { getSnappedPoint: (point) => point }, scene: mode === "offscene" ? { id: "other" } : scene, regions: { placeRegion: async (_data, options) => { counts.picks++; options.onMove?.({ shape: { move() {} }, position: { x: 247, y: 251 }, snap: true }); return mode === "cancel" && counts.picks === 1 ? null : options.create === false ? structuredClone(_data) : region(); } } },
        ChatMessage: { getSpeaker() {}, create: async (data) => { if (mode === "chat") throw new Error("no chat"); return data; } },
        ui: { notifications: { info() {}, warn() {}, error: (text) => errors.push(text) } },
        game: { users: { filter: () => [] }, modules: { get: () => (mode === "missing" || mode === "missingVeto" ? null : { api: { live: { startZone } } }) } },
        fromUuid: async (uuid) => (live.has(uuid) ? {} : uuid === "Token.t" ? token : uuid === actor.uuid ? actor : uuid === vial.uuid && counts.stock ? vial : null)
    });
    const zone = (type) => ({ name: type, plan: { builtin: "zone", spendOnPlace: true, zone: { centre: "placed", area: { type, value: 5 }, damage: [{ when: "start", formulas: ["8[fire]"] }], lasts: { value: 1, unit: "minutes" } } } });
    const card = ({ tokenUuid = null } = {}) => {
        let state = createWaysCard({ plan: { builtin: "ways", once: true, ways: [zone("square"), zone("burst")] }, item: { name: "Volatile Vial", uuid: vial.uuid }, user: { name: actor.name, actorUuid: actor.uuid, ...(tokenUuid ? { tokenUuid } : {}) } });
        return { getFlag: () => state, update: async (data) => (state = Object.values(data)[1]) };
    };
    const use = (message, choice, extra = {}) => applyWaysCard(message, { choice, ...extra }, startItemZone);
    return { counts, card, use, errors };
}

test("one vial, one area, used up", async () => {
    const { counts, card, use } = world("normal");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 1 });
    assert.equal(message.getFlag().status, "applied");
});

test("called off, then placed: one area, one used up", async () => {
    const { counts, card, use } = world("cancel");
    const message = card();
    await use(message, 1);
    assert.equal(message.getFlag().status, "open");
    await use(message, 0);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 2 });
});

test("two cards for the last vial: the second has nothing left to throw", async () => {
    const { counts, card, use } = world("stale");
    const first = card();
    const second = card();
    await use(first, 1);
    await use(second, 0);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 1 });
    assert.match(second.getFlag().results.at(-1), /no Volatile Vial left to throw/);
});

test("two cards with two vials: each makes its area and uses one", async () => {
    const { counts, card, use } = world("normal", { quantity: 2 });
    await Promise.all([use(card(), 1), use(card(), 0)]);
    assert.deepEqual(counts, { stock: 0, regions: 2, picks: 2 });
});

test("two choices pressed at once on one card: one area", async () => {
    const { counts, card, use } = world("overlap");
    const message = card();
    await Promise.all([use(message, 0), use(message, 1)]);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 1 });
});

test("a refused use-up removes its area: never a free one", async () => {
    const { counts, card, use } = world("veto");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 1, regions: 0, picks: 1 });
    assert.match(message.getFlag().results.at(-1), /couldn't be used up/);
});

test("the GM on another scene: nothing made or used up, told which scene", async () => {
    const { counts, card, use } = world("offscene");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 1, regions: 0, picks: 0 });
    assert.match(message.getFlag().results.at(-1), /view Battle/);
    assert.equal(message.getFlag().status, "open");
});

test("no ability module: by hand, said so, and one used up (re-review 12-22: never a free throw)", async () => {
    const { counts, card, use } = world("missing");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 0, regions: 0, picks: 0 });
    assert.match(message.getFlag().results.at(-1), /by hand/);
});

test("no ability module, none left: refused, nothing marked", async () => {
    const { counts, card, use } = world("missing", { quantity: 0 });
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 0, regions: 0, picks: 0 });
    assert.doesNotMatch(message.getFlag().results.at(-1) ?? "", /by hand/);
});

test("no ability module, use-up refused: not thrown, nothing marked", async () => {
    const { counts, card, use } = world("missingVeto");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 1, regions: 0, picks: 0 });
    assert.doesNotMatch(message.getFlag().results.at(-1) ?? "", /by hand/);
});

// (2026-12-20, Astra's batch-4 review, from its zone.mjs: faults after the area is placed.)
test("a use-up that lands and then throws: used up, the area kept", async () => {
    const { counts, card, use } = world("late");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 1 });
    assert.equal(message.getFlag().results.at(-1), "burst: placed.");
});

test("use-up and area removal both refused: the area left is named to the GM, nothing said removed", async () => {
    const { counts, card, use, errors } = world("bothVeto");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 1, regions: 1, picks: 1 });
    assert.match(message.getFlag().results.at(-1), /placed, but Volatile Vial wasn't used up and its area couldn't be removed; delete "Volatile Vial"/);
    assert.equal(errors.length, 1);
});

test("the area's card fails to post: the area stays, the vial is used up, the GM told how to end it", async () => {
    const { counts, card, use, errors } = world("chat");
    const message = card();
    await use(message, 1);
    assert.deepEqual(counts, { stock: 0, regions: 1, picks: 1 });
    assert.match(message.getFlag().results.at(-1), /card couldn't be posted; end it by deleting its region/);
    assert.match(errors[0], /Regions layer/);
});

// (2026-12-20: a player's throw, placed on their client — the GM's side makes it where they put it, its own kind and size kept.)
test("placed on the player's client: made at that spot with no placing on the GM's canvas; vial used up", async () => {
    const { counts, card, use } = world("normal");
    const message = card();
    await use(message, 1, { zoneSpot: { sceneId: "s", shapes: [{ type: "circle", x: 700, y: 300, radius: 100, gridBased: true }] } });
    const { made, ...rest } = counts;
    assert.deepEqual(rest, { stock: 0, regions: 1, picks: 0 });
    assert.deepEqual([made.shapes[0].type, made.shapes[0].x, made.shapes[0].y], ["circle", 700, 300]);
});

test("a sent spot of another size isn't used: the GM places it instead", async () => {
    const { counts, card, use } = world("normal");
    const message = card();
    await use(message, 1, { zoneSpot: { sceneId: "s", shapes: [{ type: "circle", x: 700, y: 300, radius: 5000 }] } });
    assert.equal(counts.picks, 1);
});

// (2026-12-20, Astra's batch-5 review, from its stale.mjs and offscreen.mjs: the GM on another scene.)
test("a sent spot of another size with the GM away: not made, nothing used up, the card open", async () => {
    const { counts, card, use } = world("offscene");
    const message = card();
    await use(message, 1, { zoneSpot: { sceneId: "s", shapes: [{ type: "circle", x: 900, y: 900, radius: 200 }] } });
    const { made, ...rest } = counts;
    assert.deepEqual(rest, { stock: 1, regions: 0, picks: 0 });
    assert.equal(made, undefined);
    assert.equal(message.getFlag().status, "open");
    assert.match(message.getFlag().results.at(-1), /doesn't match it/);
});

test("the player's token with no canvas object (the GM's canvas elsewhere): placed where the player put it", async () => {
    const { counts, card, use } = world("offscene");
    const message = card({ tokenUuid: "Token.t" });
    await use(message, 1, { zoneSpot: { sceneId: "s", shapes: [{ type: "circle", x: 900, y: 900, radius: 100, gridBased: true }] } });
    assert.deepEqual([counts.stock, counts.regions, counts.made.shapes[0].x], [0, 1, 900]);
    assert.equal(message.getFlag().results.at(-1), "burst: placed.");
});
