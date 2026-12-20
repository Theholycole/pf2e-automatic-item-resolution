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
