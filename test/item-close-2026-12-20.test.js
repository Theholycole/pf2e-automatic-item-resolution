// Suite review 12-20 (Item closeout): through the player socket — Follypops' type picked once and one stage a use; Ebon Marionette bound
// to one creature within 40 feet (its tokens 460 squares down, apart from the other files'), its Sustains waiting on the GM's word; a save card that couldn't be posted isn't a use.

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readDocuments } from "../../pf2e-automatic-ability-resolution/tools/leveldb.mjs";
import { fakeFoundry, settle } from "./support/fake-foundry.mjs";

const MODULE_ID = "pf2e-automatic-item-resolution";
const SOCKET = `module.${MODULE_ID}`;
const PACKS = `${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs`;
const equipment = readDocuments(path.join(PACKS, "equipment")).filter((doc) => doc.collection === "items");
const source = (name) => equipment.find((doc) => doc.name === name);

const foundry = await fakeFoundry();
const user = foundry.makeActor({ id: "close-user", name: "Elf", owners: ["player"] });
const joe = foundry.makeActor({ id: "close-joe", name: "Joe" });
const bob = foundry.makeActor({ id: "close-bob", name: "Bob" });
foundry.place(user, 100, 46000);
foundry.place(joe, 200, 46000);
foundry.place(bob, 2200, 46000);
const send = async (data, userId = "player") => {
    await foundry.socket(SOCKET)({ ...data, userId });
    await settle();
};
const latestCard = () => foundry.messages.filter((message) => message.flags?.[MODULE_ID]?.card).at(-1);
async function use(item) {
    const data = item.toObject();
    const message = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: item.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } }, speaker: { actor: user.id }, actor: user, token: user.token.document });
    await foundry.call("createChatMessage", message);
    await settle();
    return foundry.messages[foundry.messages.indexOf(message) + 1];
}
const component = (plan) => plan.resolution.sharedDamage.components.map((one) => one.formula);

test("Follypops: its type picked once, then one stage each use — the fourth refused", async () => {
    const card = await use(foundry.giveItem(user, source("Follypops")));
    assert.doesNotMatch(card.content, /recharge|bolt of lightning/);
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    assert.equal(foundry.posted.length, before, "no type picked: nothing");
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: 2 });
    // (Picked again differently: kept as first picked.)
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: 0 });
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: 1 });
    const plans = foundry.posted.slice(before).map((one) => one.plan);
    assert.deepEqual(plans.map(component), [["2d12[electricity]"], ["1d12[electricity]"], ["1d6[electricity]"]]);
    assert.deepEqual(plans.map((plan) => [plan.targeting.area.type, plan.targeting.area.value, plan.resolution.check.statistic, plan.resolution.check.basic, plan.resolution.check.against.value]), Array(3).fill(["line", 30, "reflex", true, 27]));
    assert.deepEqual(plans[0].resolution.outcomes.success.damage.sourceComponentIds, ["0"]);
    assert.equal(card.flags[MODULE_ID].card.status, "applied");
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    assert.equal(foundry.posted.length, before + 3, "a fourth refused");
});

test("Follypops' hotpops and rotters: cones, Reflex fire and Fortitude poison", async () => {
    for (const [choice, save, type] of [[0, "reflex", "fire"], [1, "fortitude", "poison"]]) {
        const card = await use(foundry.giveItem(user, source("Follypops")));
        const before = foundry.posted.length;
        await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: choice });
        const plan = foundry.posted[before].plan;
        assert.deepEqual([component(plan), plan.targeting.area.type, plan.targeting.area.value, plan.resolution.check.statistic], [[`4d6[${type}]`], "cone", 15, save]);
    }
});

test("a save card that couldn't be posted isn't a use: kept open, pressed again posts once", async () => {
    const card = await use(foundry.giveItem(user, source("Follypops")));
    const live = foundry.ability.live, real = live.postCard;
    live.postCard = async () => null;
    try {
        await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: 0 });
        await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    } finally {
        live.postCard = real;
    }
    assert.deepEqual([card.flags[MODULE_ID].card.status, card.flags[MODULE_ID].card.uses], ["open", 0]);
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid], stagedChoice: 0 });
    assert.equal(foundry.posted.length, before + 1);
    assert.deepEqual(component(foundry.posted[before].plan), ["4d6[fire]"]);
    assert.equal(card.flags[MODULE_ID].card.uses, 1);
    // (Left out on purpose by the ability module — its own immunity —: a use.)
    live.postCard = async () => null;
    const { plan } = card.flags[MODULE_ID].card;
    const immune = { ...card.flags[MODULE_ID].card, staged: { choices: card.flags[MODULE_ID].card.staged.choices.map((one) => ({ ...one, stages: one.stages.map((stage) => ({ ...stage, trigger: { ...(stage.trigger ?? {}), immunity: { against: "all" } } })) })) } };
    await card.update({ [`flags.${MODULE_ID}.card`]: immune });
    try {
        await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    } finally {
        live.postCard = real;
    }
    assert.ok(plan);
    assert.equal(card.flags[MODULE_ID].card.uses, 2);
});

async function marionette() {
    const item = foundry.giveItem(user, source("Ebon Marionette"));
    await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
    return latestCard();
}

test("Ebon Marionette: one creature within 40 feet; Bob 100 feet off, or two at once, refused", async () => {
    const card = await marionette();
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid, bob.token.uuid] });
    await send({ action: "apply", messageId: card.id, targets: [bob.token.uuid] });
    assert.equal(foundry.posted.length, before);
    assert.equal(card.flags[MODULE_ID].card.status, "open");
});

test("Ebon Marionette's Sustain: Joe only, after the GM's word; a success ends it", async () => {
    const card = await marionette();
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    assert.equal(foundry.posted.length, before + 1);
    const sustain = latestCard();
    assert.notEqual(sustain.id, card.id);
    assert.deepEqual(sustain.flags[MODULE_ID].card.bound.name, "Joe");
    // (The player, with no word from the GM; the GM, with none chosen; Bob.)
    await send({ action: "apply", messageId: sustain.id, targets: [joe.token.uuid], last: "failed" });
    await send({ action: "apply", messageId: sustain.id, targets: [joe.token.uuid] }, "gm");
    await send({ action: "apply", messageId: sustain.id, targets: [bob.token.uuid], last: "failed" }, "gm");
    assert.equal(foundry.posted.length, before + 1);
    // (The GM: failed — Joe's next save, targeted for it or not.)
    await send({ action: "apply", messageId: sustain.id, targets: [], last: "failed" }, "gm");
    assert.equal(foundry.posted.length, before + 2);
    assert.equal(foundry.posted.at(-1).tokens[0].document?.uuid ?? foundry.posted.at(-1).tokens[0].uuid, joe.token.uuid);
    assert.equal(sustain.flags[MODULE_ID].card.status, "open");
    await send({ action: "apply", messageId: sustain.id, targets: [], last: "succeeded" }, "gm");
    assert.equal(sustain.flags[MODULE_ID].card.status, "applied");
    assert.equal(foundry.posted.length, before + 2);
});

test("Ebon Marionette from a sheet, no token named: its user's token on Joe's scene measures the 40 feet", async () => {
    const card = await marionette();
    const state = card.flags[MODULE_ID].card;
    await card.update({ [`flags.${MODULE_ID}.card`]: { ...state, user: { ...state.user, tokenUuid: null } } });
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [bob.token.uuid] });
    assert.equal(foundry.posted.length, before);
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    assert.equal(foundry.posted.length, before + 1);
});

// (Item closeout, second pass: hidden creatures, a follow-up card that wouldn't post, locked targets, what counts as within 40 feet.)
const { createCard, cardHTML } = await import("../../pf2e-automatic-ability-resolution/src/live/card.js");
const fresh = (name, x, y) => {
    const actor = foundry.makeActor({ id: `close2-${name}-${Math.random().toString(36).slice(2, 7)}`, name });
    foundry.place(actor, x, y);
    return actor;
};

test("Ebon Marionette at a GM-hidden creature: the players' card never names it; the Sustain card is the GMs'", async () => {
    const elf = foundry.makeActor({ id: "close2-elf", name: "Mira", owners: ["player"] });
    foundry.place(elf, 100, 47000);
    const ghost = fresh("Ghostly Gil", 200, 47000);
    ghost.token.document.hidden = true;
    const item = foundry.giveItem(elf, source("Ebon Marionette"));
    await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
    const card = latestCard();
    const count = foundry.messages.length;
    await send({ action: "apply", messageId: card.id, targets: [ghost.token.uuid] }, "gm");
    assert.ok(!card.content.includes("Gil") && !JSON.stringify(card.flags).includes("Gil"), card.content);
    const later = foundry.messages.slice(count);
    const sustain = later.find((message) => message.flags?.[MODULE_ID]?.card?.bound);
    assert.deepEqual(sustain.whisper, ["gm"]);
    for (const message of later.filter((one) => one.content.includes("Gil"))) assert.deepEqual(message.whisper, ["gm"], message.content);
    // (Later presses: still the GMs'.)
    await send({ action: "apply", messageId: sustain.id, targets: [], last: "failed" }, "gm");
    assert.deepEqual(sustain.whisper, ["gm"]);
});

test("Ebon Marionette: its Sustain card refused or failing once the first save posts — the first use settled once, the GM told", async () => {
    for (const fail of [async () => null, async () => {
        throw new Error("blocked");
    }]) {
        const item = foundry.giveItem(user, source("Ebon Marionette"));
        await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
        const card = latestCard(), create = ChatMessage.create, count = foundry.messages.length, before = foundry.posted.length;
        ChatMessage.create = async function (data, ...rest) {
            return data?.flags?.[MODULE_ID]?.card?.bound ? fail() : create.call(this, data, ...rest);
        };
        try {
            await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
            await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
        } finally {
            ChatMessage.create = create;
        }
        assert.equal(foundry.posted.length, before + 1, "one Will card");
        assert.equal(card.flags[MODULE_ID].card.status, "applied");
        assert.match(card.content, /couldn&#39;t be posted: the GM goes on by hand/);
        assert.doesNotMatch(card.content, /its card follows/);
        assert.ok(foundry.messages.slice(count).some((message) => message.whisper?.includes("gm") && /Go on by hand.*Joe only/.test(message.content)));
    }
});

test("Ebon Marionette's save cards are locked to their creature: no Use my targets on either", async () => {
    const item = foundry.giveItem(user, source("Ebon Marionette"));
    await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: latestCard().id, targets: [joe.token.uuid] });
    await send({ action: "apply", messageId: latestCard().id, targets: [], last: "failed" }, "gm");
    const plans = foundry.posted.slice(before).map((one) => one.plan);
    assert.deepEqual(plans.map((plan) => plan.lockTargets), [true, true]);
    for (const plan of plans) {
        const html = cardHTML(createCard({ plan, ability: { name: "Ebon Marionette" }, source: { name: "Elf" }, targets: [{ id: "joe", name: "Joe", tokenUuid: joe.token.uuid }] }));
        assert.doesNotMatch(html, /data-aar-action="targets"/);
    }
});

test("Ebon Marionette's 40 feet: a creature on its user's Level, on that scene's own grid", async () => {
    const elf = foundry.makeActor({ id: "close2-elf2", name: "Nell", owners: ["player"] });
    foundry.place(elf, 100, 48000);
    for (const [why, set] of [["floor", (gil) => {
        gil.token.document.level = "B";
        elf.token.document.level = "A";
    }], ["grid", (gil) => {
        gil.token.document.x = 600;
        gil.token.document.parent.grid = { size: 50, distance: 5 };
    }], ["hazard", (gil) => {
        gil.isOfType = (kind) => kind === "hazard";
    }]]) {
        const gil = fresh("Gil", 200, 48000);
        const grid = gil.token.document.parent.grid;
        set(gil);
        const item = foundry.giveItem(elf, source("Ebon Marionette"));
        await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
        const before = foundry.posted.length;
        try {
            await send({ action: "apply", messageId: latestCard().id, targets: [gil.token.uuid] });
        } finally {
            gil.token.document.parent.grid = grid;
            gil.token.document.level = elf.token.document.level = undefined;
        }
        assert.equal(foundry.posted.length, before, why);
    }
});

test("Ebon Marionette: its creature hidden by the GM after the first save — the Sustain card goes to the GMs from then on", async () => {
    const elf = foundry.makeActor({ id: "close2-elf3", name: "Oona", owners: ["player"] });
    foundry.place(elf, 100, 49000);
    const gil = fresh("Hidden-later Hal", 200, 49000);
    const item = foundry.giveItem(elf, source("Ebon Marionette"));
    await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
    await send({ action: "apply", messageId: latestCard().id, targets: [gil.token.uuid] });
    const sustain = latestCard();
    assert.deepEqual(sustain.whisper ?? [], []);
    gil.token.document.hidden = true;
    await send({ action: "apply", messageId: sustain.id, targets: [], last: "failed" }, "gm");
    assert.deepEqual(sustain.whisper, ["gm"]);
});

// (Item closeout, third pass: every write of the card — a success, its time up, a failure — through one privacy-aware writer.)
test("Ebon Marionette: its creature hidden before the first Sustain word — succeeded, time up and failed all turn the card to the GMs; a visible one stays public", async () => {
    let row = 50000;
    const sustainAt = async (name) => {
        const elf = foundry.makeActor({ id: `close3-elf-${row}`, name: "Pim", owners: ["player"] });
        foundry.place(elf, 100, row);
        const gil = fresh(name, 200, row);
        row += 1000;
        const item = foundry.giveItem(elf, source("Ebon Marionette"));
        await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
        await send({ action: "apply", messageId: latestCard().id, targets: [gil.token.uuid] });
        return [latestCard(), gil];
    };
    for (const mode of ["succeeded", "expire", "failed"]) {
        const [sustain, gil] = await sustainAt(`Quiet ${mode}`);
        assert.deepEqual(sustain.whisper ?? [], []);
        gil.token.document.hidden = true;
        const now = game.time.worldTime;
        if (mode === "expire") game.time.worldTime += 61;
        try {
            await send({ action: "apply", messageId: sustain.id, targets: [], last: mode === "succeeded" ? "succeeded" : "failed" }, "gm");
        } finally {
            game.time.worldTime = now;
        }
        assert.deepEqual(sustain.whisper, ["gm"], mode);
        assert.equal(sustain.flags[MODULE_ID].card.status, mode === "failed" ? "open" : "applied", mode);
    }
    // (A public control: visible, it stays public.)
    const [open] = await sustainAt("Plain Pat");
    await send({ action: "apply", messageId: open.id, targets: [], last: "succeeded" }, "gm");
    assert.deepEqual(open.whisper ?? [], []);
    assert.match(open.content, /Plain Pat succeeded/);
    // (Already whispered: left so, its names kept for the GMs.)
    const [quiet, hal] = await sustainAt("Whispered Wyn");
    await quiet.update({ whisper: ["gm"] });
    hal.token.document.hidden = true;
    await send({ action: "apply", messageId: quiet.id, targets: [], last: "succeeded" }, "gm");
    assert.deepEqual(quiet.whisper, ["gm"]);
    assert.match(quiet.content, /Whispered Wyn succeeded/);
});

test("Ebon Marionette: its user's named token gone — refused, no other copy of its actor measured from", async () => {
    const item = foundry.giveItem(user, source("Ebon Marionette"));
    await send({ action: "activate", itemUuid: item.uuid, activation: 0 });
    const card = latestCard(), state = card.flags[MODULE_ID].card;
    await card.update({ [`flags.${MODULE_ID}.card`]: { ...state, user: { ...state.user, tokenUuid: "Scene.s.Token.gone" } } });
    const before = foundry.posted.length;
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    assert.equal(foundry.posted.length, before);
    assert.match(foundry.notifications.at(-1), /token isn't there any more/);
});

// (UI sweep 12-21: the Sustain card's last-save picker and Apply are the GMs'; its owner sees a waiting line. The first card stays the owner's.)
test("Ebon Marionette's Sustain card: no picker or Apply for its owner, a waiting line instead; the GM keeps both", async () => {
    const card = await marionette();
    await send({ action: "apply", messageId: card.id, targets: [joe.token.uuid] });
    const sustain = latestCard();
    assert.equal(sustain.flags[MODULE_ID].card.gate, "gm-failed");
    const fakeRoot = () => {
        const removed = [];
        const appended = [];
        const picker = { closest: () => ({ remove: () => removed.push("picker") }) };
        const footer = { remove: () => removed.push("footer") };
        const root = { dataset: {}, append: (node) => appended.push(node.textContent),
            querySelector: (selector) => selector === "footer.aar-controls" ? footer : selector === "select[data-air-field='last']" ? picker : null,
            querySelectorAll: () => [] };
        return { html: { querySelector: (selector) => (selector === ".pf2e-air-card" ? root : null) }, removed, appended };
    };
    const oldDocument = globalThis.document;
    globalThis.document = { ...(oldDocument ?? {}), createElement: () => ({}) };
    const [render] = foundry.hooks.get("renderChatMessageHTML");
    foundry.actAs("player");
    const owner = fakeRoot();
    const { restrictSustain } = await import("../scripts/live.js");
    assert.match(sustain.content, /data-air-action="apply">Apply</);
    try {
        restrictSustain(sustain, owner.html);
        assert.deepEqual(owner.removed.sort(), ["footer", "picker"]);
        render(sustain, owner.html);
    } finally { foundry.actAs("gm"); }
    assert.deepEqual(owner.removed.sort(), ["footer", "picker"]);
    assert.deepEqual(owner.appended, ["Waiting for the GM to confirm the last save."]);
    const gm = fakeRoot();
    try { render(sustain, gm.html); } catch { /* the GM's wiring goes on to its buttons, which the double hasn't */ }
    assert.deepEqual(gm.removed, []);
    // (The first card: its owner may still apply it.)
    foundry.actAs("player");
    const first = fakeRoot();
    try { render(card, first.html); } catch { /* past the gate */ } finally { foundry.actAs("gm"); }
    globalThis.document = oldDocument;
    assert.equal(first.appended.includes("Waiting for the GM to confirm the last save."), false);
});
