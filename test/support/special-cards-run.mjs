// The special cards' presses against Foundry doubles, printed as one JSON line for test/special-cards-once.test.js.
import fs from "node:fs";

const { MODULE_ID, FLAG } = await (async () => {
    globalThis.Hooks = { on() {}, once() {}, callAll() {} };
    globalThis.CONFIG = { Dice: { rolls: [] } };
    globalThis.CONST = {};
    globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
    globalThis.foundry = { utils: { randomID: () => "r", escapeHTML: (text) => text, deepClone: structuredClone }, applications: { api: {} } };
    const gm = { id: "gm", isGM: true, isSelf: true };
    globalThis.game = { user: gm, users: Object.assign([gm], { activeGM: gm }), time: { worldTime: 0 }, combat: null, modules: new Map() };
    return import("../../scripts/foundry.js");
})();
const { applySouls } = await import("../../scripts/souls.js");
const { applySwap } = await import("../../scripts/skill-swap.js");
const wait = () => new Promise((resolve) => setTimeout(resolve, 2));
let effects, souls;
const weapon = { id: "w", name: "Blade", system: { slug: "blade" }, getFlag: () => souls, async setFlag(_, key, value) { await wait(); souls = value; } };
const actor = { uuid: "A", name: "Hero", skills: {}, itemTypes: { effect: [] }, system: { attributes: { hp: { value: 1, temp: 0 } } }, async createEmbeddedDocuments(_, list) { await wait(); effects += list.length; return list; } };
globalThis.fromUuid = async (uuid) => ({ W: weapon, A: actor })[uuid] ?? null;
const card = (id, state) => ({
    id, flags: { [MODULE_ID]: { [FLAG]: { status: "open", item: { name: "Blade", uuid: "W" }, user: { actorUuid: "A", name: "Hero" }, results: [], ...state } } },
    getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async update(changes) { await wait(); for (const [path, value] of Object.entries(changes)) if (path.startsWith("flags.")) this.flags[MODULE_ID][FLAG] = value; return this; }
});
const soulCard = (id) => card(id, { kind: "souls", souls: [{ name: "Orc", level: 3 }, { name: "Ogre", level: 5 }], plan: { souls: { op: "strike", type: "void", amount: 1, perLevel: 1 } } });
const reset = () => { effects = 0; souls = [{ name: "Orc", level: 3 }, { name: "Ogre", level: 5 }]; };
const out = {};
reset();
const one = soulCard("one");
await Promise.all([applySouls(one, { pick: 0 }), applySouls(one, { pick: 0 })]);
out.oneCard = { effects, souls: souls.length };
reset();
await Promise.all([applySouls(soulCard("two"), { pick: 0 }), applySouls(soulCard("three"), { pick: 0 })]);
out.twoCards = { effects, souls: souls.length };
reset();
const retry = soulCard("retry");
const said = await applySouls(retry, { pick: 9 }).then(() => null, (error) => error.message);
await applySouls(retry, { pick: 0 });
out.retry = [said, effects];
reset();
const swap = card("swap", { kind: "skill-swap", plan: { swap: { duration: { value: 1, unit: "minutes" } } } });
await Promise.all([applySwap(swap, { first: 0, second: 1 }), applySwap(swap, { first: 0, second: 1 })]);
out.swap = effects;
out.queued = [["souls", "applySouls"], ["reservoir", "applyReservoir"], ["portals", "applyPortal"], ["sphere", "applySphere"], ["cube", "applyInert"], ["skill-swap", "applySwap"]]
    .filter(([file, name]) => !new RegExp(`export const ${name} = .*oncePerItem\\(`).test(fs.readFileSync(new URL(`../../scripts/${file}.js`, import.meta.url), "utf8"))).map(([file]) => file);
console.log(JSON.stringify(out));
