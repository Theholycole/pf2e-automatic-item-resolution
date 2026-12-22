// scripts/live.js end to end against a stand-in for Foundry (test/support/fake-foundry.mjs):
// PF2e's Use message → the item card → Apply, as the active GM or relayed from a player.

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

const valeros = foundry.makeActor({ id: "valeros", name: "Valeros", owners: ["player"] });
const kyra = foundry.makeActor({ id: "kyra", name: "Kyra", hp: 0, conditions: ["dying", "unconscious"] });
const ezren = foundry.makeActor({ id: "ezren", name: "Ezren" });
foundry.place(valeros, 0, 0);
foundry.place(kyra, 100, 0);
foundry.place(ezren, 500, 0);

// PF2e's own "uses X" message for an item, with its roll when it has one.
async function use(actor, item, { roll = null } = {}) {
    const data = item.toObject();
    const message = foundry.makeMessage({
        flags: { pf2e: { origin: { uuid: item.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } },
        rolls: roll === null ? [] : [{ total: roll }],
        speaker: { actor: actor.id },
        actor,
        token: actor.token.document
    });
    await foundry.call("createChatMessage", message);
    await settle();
    return message;
}

const cardAfter = (message) => foundry.messages[foundry.messages.indexOf(message) + 1];
const stateOf = (card) => card?.flags?.[MODULE_ID]?.card;

test("an elixir of life fed to a dying ally next to the user: PF2e's roll heals her, Dying ends, the Effect is the minor grade", async () => {
    const elixir = foundry.giveItem(valeros, source("Elixir of Life (Minor)"));
    const message = await use(valeros, elixir, { roll: 4 });
    const card = cardAfter(message);
    const state = stateOf(card);
    assert.ok(state, "a card follows PF2e's message");
    assert.deepEqual(state.drinkers.map((entry) => entry.name), ["Valeros", "Kyra"], "the user and the creature next to them, not one 25 feet away");
    assert.equal(state.rolled.total, 4);
    assert.equal(message.flags.pf2e.suppressDamageButtons, true, "PF2e's apply buttons come off its message");
    assert.equal(message.flags[MODULE_ID].covered, card.id);
    assert.match(card.content, /Heals 4 Hit Points/);

    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 1, userId: "gm" });
    await settle();
    assert.deepEqual(kyra.healed.map((entry) => entry.damage), [-4], "healed through applyDamage by PF2e's roll, once");
    assert.deepEqual(valeros.healed, [], "not the user");
    assert.equal(kyra.system.attributes.hp.value, 4);
    assert.equal(kyra.hasCondition("dying"), false);
    assert.equal(kyra.hasCondition("unconscious"), false);
    assert.equal(kyra.getCondition("wounded")?.value, 1);
    const effect = kyra.created.find((entry) => entry.name === "Effect: Elixir of Life");
    assert.ok(effect, "the Effect is on Kyra");
    assert.equal(effect.system.rules.find((rule) => rule.key === "ChoiceSet").selection, `Compendium.pf2e.equipment-srd.Item.${source("Elixir of Life (Minor)")._id}`);
    assert.deepEqual(effect.system.context.origin, { ...(effect.system.context.origin ?? {}), actor: valeros.uuid, token: valeros.token.uuid, item: elixir.uuid });
    const done = stateOf(card);
    assert.equal(done.status, "applied");
    assert.ok(done.results.some((line) => /Kyra regains 4 Hit Points, PF2e's roll/.test(line)), done.results.join(" | "));
    assert.ok(done.results.some((line) => /No longer dying/.test(line)), done.results.join(" | "));
    assert.ok(done.results.includes("Kyra gains Effect: Elixir of Life"));

    // A second Apply does nothing.
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 1, userId: "gm" });
    await settle();
    assert.equal(kyra.healed.length, 1);
});

test("a player's Apply is made by the GM's client only when the player owns the item's user", async () => {
    const potion = foundry.giveItem(valeros, source("Healing Potion (Minor)"));
    const card = cardAfter(await use(valeros, potion, { roll: 3 }));
    const before = valeros.system.attributes.hp.value;
    // Ezren's owner would be someone else: a request from a user who doesn't own Valeros is ignored.
    const stranger = foundry.makeActor({ id: "stranger", name: "Stranger" });
    const strangerPotion = foundry.giveItem(stranger, source("Healing Potion (Minor)"));
    const strangerCard = cardAfter(await use(stranger, strangerPotion, { roll: 5 }));
    await foundry.socket(SOCKET)({ action: "apply", messageId: strangerCard.id, drinker: 0, userId: "player" });
    await settle();
    assert.equal(stateOf(strangerCard).status, "open", "not the player's");
    assert.deepEqual(stranger.healed, []);
    // Valeros is the player's: applied, to Valeros (drinker 0, the user).
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 0, userId: "player" });
    await settle();
    assert.equal(stateOf(card).status, "applied");
    assert.equal(valeros.system.attributes.hp.value, before + 3);
    // On a player's client, the socket handler does nothing (only the active GM's acts).
    foundry.actAs("player");
    const other = cardAfter(await use(valeros, foundry.giveItem(valeros, source("Healing Potion (Minor)")), { roll: 2 }));
    assert.equal(other, undefined, "no card is posted from a player's client");
    foundry.actAs("gm");
});

test("the last dose: its card comes from the item PF2e just deleted", async () => {
    const elixir = foundry.giveItem(valeros, source("Darkvision Elixir (Lesser)"));
    // PF2e deletes the item before the GM's client sees the message.
    await foundry.call("deleteItem", { type: "consumable", uuid: elixir.uuid, actor: valeros, toObject: elixir.toObject });
    foundry.forget(elixir.uuid);
    const card = cardAfter(await use(valeros, elixir));
    assert.equal(stateOf(card)?.item.name, "Darkvision Elixir (Lesser)");
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 0, userId: "gm" });
    await settle();
    assert.ok(valeros.created.some((entry) => entry.name === "Effect: Darkvision Elixir (Lesser)"));
});

test("the item's own row goes through the ability module's applyChange, on the drinker", async () => {
    const mist = foundry.giveItem(valeros, source("Mistform Elixir (Greater)"));
    const card = cardAfter(await use(valeros, mist));
    assert.match(card.content, /concealed for 5 minutes/);
    const before = foundry.applied.length;
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 1, userId: "gm" });
    await settle();
    const [call] = foundry.applied.slice(before);
    assert.equal(call.change.op, "condition");
    assert.equal(call.change.slug, "concealed");
    assert.deepEqual(call.state.targets, [{ id: "drinker", actorUuid: kyra.uuid, tokenUuid: kyra.token.uuid, name: "Kyra" }]);
    assert.equal(call.state.source.actorUuid, valeros.uuid);
    assert.ok(stateOf(card).results.includes("ability applied condition"));
});

// (2026-10-27: Swamp Lily Quilt for Ration Tonic, whose nourishment is now its card's line.)
test("no card for an item with no plan (Waterproofing Wax), nor for PF2e's other messages", async () => {
    // (2026-10-27: Beckoning Cat Amulet for Swamp Lily Quilt, whose mud is the ability module's zone now — src/compiler/area-readings.js. Then
    // Heartblood Ring for Beckoning Cat Amulet, whose allies' rerolls are its card now — src/compiler/trigger-readings.js. 2026-10-29:
    // Waterproofing Wax for Heartblood Ring, a boon begun as it's used now — src/compiler/boons.js, scripts/boons.js.)
    const count = foundry.messages.length;
    await use(valeros, foundry.giveItem(valeros, source("Waterproofing Wax")));
    const check = foundry.makeMessage({ flags: { pf2e: { context: { type: "skill-check" }, origin: { type: "consumable", uuid: "x" } } } });
    await foundry.call("createChatMessage", check);
    await settle();
    assert.equal(foundry.messages.length, count + 2, "only the two messages themselves");
});

test("no card when a potion is only shown in chat (PF2e's send-to-chat card: getOriginData, with roll options)", async () => {
    const potion = foundry.giveItem(valeros, source("Elixir of Life (Minor)"));
    const count = foundry.messages.length;
    const shown = foundry.makeMessage({ flags: { pf2e: { origin: { actor: valeros.uuid, uuid: potion.uuid, type: "consumable", rollOptions: ["origin:item:elixir-of-life-minor"] } } }, speaker: { actor: valeros.id }, actor: valeros, token: valeros.token.document });
    await foundry.call("createChatMessage", shown);
    await settle();
    assert.equal(foundry.messages.length, count + 1, "only PF2e's card");
});

test("a tea's Tea Ceremony: ticked, its Effect lasts the ceremony's time, PF2e's ceremony choice preset, its condition removed", async () => {
    const drinker = foundry.makeActor({ id: "tea-drinker", name: "Drinker", owners: ["player"], conditions: ["fatigued"] });
    foundry.place(drinker, 0, 13000);
    const longnight = foundry.giveItem(drinker, source("Longnight Tea"));
    const card = cardAfter(await use(drinker, longnight));
    assert.equal(stateOf(card).ceremony, false);
    assert.match(card.content, /data-air-field="ceremony"[^>]*> Tea Ceremony \(10 minutes\): lasts 8 hours, removes fatigued/);
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 0, ceremony: true, userId: "player" });
    await settle();
    const effect = drinker.created.find((entry) => entry.name === "Effect: Longnight Tea");
    assert.deepEqual([effect.system.duration.value, effect.system.duration.unit], [8, "hours"]);
    assert.equal(drinker.hasCondition("fatigued"), false);
    // Peace in Dreams Tea: PF2e's own ChoiceSet set to the ceremony when ticked, to the plain drink when not.
    const peace = (ceremony) => async () => {
        const item = foundry.giveItem(drinker, source("Peace in Dreams Tea"));
        const before = drinker.created.length;
        const message = cardAfter(await use(drinker, item));
        await foundry.socket(SOCKET)({ action: "apply", messageId: message.id, drinker: 0, ceremony, userId: "player" });
        await settle();
        return drinker.created.slice(before).find((entry) => entry.name === "Effect: Peace in Dreams Tea").system.rules.find((rule) => rule.key === "ChoiceSet").selection;
    };
    assert.equal(await peace(true)(), "tea-ceremony");
    assert.equal(await peace(false)(), "one-action");
});

test("a third-party Effect is applied when its rules match the item's text, else a note of the text instead", async () => {
    const eater = foundry.makeActor({ id: "tp-eater", name: "Eater", owners: ["player"] });
    foundry.place(eater, 0, 15000);
    const effectRules = (type) => [{ key: "FlatModifier", selector: "athletics", value: 2, type }];
    const snack = (id, type) => {
        const uuid = `Compendium.some-module.some-pack.Item.${id}`;
        foundry.documents.set(uuid, { uuid, name: `Effect: Snack ${id}`, toObject: () => ({ name: `Effect: Snack ${id}`, type: "effect", system: { rules: effectRules(type), duration: { value: 1, unit: "minutes", expiry: "turn-start" } } }) });
        return foundry.giveItem(eater, { _id: `snack${id}`.slice(0, 16), type: "consumable", name: `Snack ${id}`, system: { category: "food", traits: { value: [] }, level: { value: 1 }, description: { value: `<p>Activate (manipulate) After eating it, you gain a +2 item bonus to Athletics checks for 1 minute. @UUID[Compendium.some-module.some-pack.${id}]{Effect: Snack ${id}}</p>` } } });
    };
    const eat = async (item) => {
        const message = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: item.uuid, type: "consumable" } } }, speaker: { actor: eater.id }, actor: eater, token: eater.token.document });
        await foundry.call("createChatMessage", message);
        await settle();
        const card = cardAfter(message);
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 0, userId: "player" });
        await settle();
        return card;
    };
    await eat(snack("AAAAAAAAAAAAAAAA", "item"));
    assert.ok(eater.created.some((entry) => entry.name === "Effect: Snack AAAAAAAAAAAAAAAA"), "the matching Effect applied");
    const before = foundry.applied.length;
    const card = await eat(snack("BBBBBBBBBBBBBBBB", "status"));
    assert.ok(!eater.created.some((entry) => entry.name === "Effect: Snack BBBBBBBBBBBBBBBB"), "not the mismatching one");
    assert.ok(foundry.applied.slice(before).some((entry) => entry.change.effect?.kind === "note"), "a note instead");
    assert.match(card.content, /wasn&#39;t applied, since its rules don&#39;t match the item&#39;s text \(\+2 status not stated\)/);
});

test("the live checks' case names are each used once (an object literal's later key would silently replace an earlier case)", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../tools/live-check.mjs", import.meta.url), "utf8");
    const names = [...source.matchAll(/^    async ([A-Za-z0-9_]+)\(scene\)/gm)].map((match) => match[1]);
    const twice = names.filter((name, index) => names.indexOf(name) !== index);
    assert.deepEqual(twice, []);
    assert.ok(names.length > 200, `the cases read (${names.length})`);
});

// (2026-12-20, Astra's batch 12 review 3, its gone.mjs: the feeder's own token gone after the card was posted — feeding another needs both.)
test("a potion fed to an ally: refused when its user's token is gone", async () => {
    const elixir = foundry.giveItem(valeros, source("Elixir of Life (Minor)"));
    const card = cardAfter(await use(valeros, elixir, { roll: 4 }));
    const healedBefore = kyra.healed.length;
    const lookup = globalThis.fromUuid;
    globalThis.fromUuid = async (uuid) => (uuid === valeros.token.uuid ? null : lookup(uuid));
    try {
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, drinker: 1, userId: "gm" });
        await settle();
    } finally { globalThis.fromUuid = lookup; }
    assert.equal(kyra.healed.length, healedBefore, "no healing without its user there");
    assert.equal(stateOf(card).status, "open");
});

// (Batch 14: a refund never past the maximum; a payer gone, the GMs told.)
test("refundSpend: capped at the maximum; a missing payer is a GM record", async () => {
    const { refundSpend } = await import("../scripts/spend.js");
    const said = [];
    const create = globalThis.ChatMessage.create;
    globalThis.ChatMessage.create = async (data) => { said.push(data); return data; };
    try {
        const actor = { name: "Owner", system: { resources: { mythicPoints: { value: 3, max: 3 } } }, async update(data) { for (const [key, value] of Object.entries(data)) this.system.resources.mythicPoints.value = value; } };
        await refundSpend(actor, { amount: 1, key: "mythicPoints", word: "Mythic Point" }, "Robe");
        assert.equal(actor.system.resources.mythicPoints.value, 3);
        assert.equal(await refundSpend(null, { amount: 1, key: "mythicPoints", word: "Mythic Point" }, "Robe", "Owner"), false);
        assert.ok(said.at(-1).whisper && /isn't there to get back 1 Mythic Point/.test(said.at(-1).content));
    } finally { globalThis.ChatMessage.create = create; }
});

// (Batch 15, from Astra's veto.mjs: the card's uncertain record lost — the GMs' record of that very attempt holds the point, so Apply again
// charges nothing more, and Nothing landed gives it back.)
test("Chromatic Robe: a lost uncertain record — Apply again pays with the held point; Nothing landed refunds it", async () => {
    const { activate } = await import("../scripts/activations.js");
    const { applyMessage } = await import("../scripts/live.js");
    for (const [start, choice, points, effects] of [[2, "again", 1, 1], [1, "again", 0, 1], [2, "none", 2, 0]]) {
        const owner = foundry.makeActor({ id: `robe${start}${choice}`, name: "Owner", owners: ["player"] });
        foundry.place(owner, 0, 0);
        const item = foundry.giveItem(owner, source("Chromatic Robe"));
        owner.system.resources.mythicPoints = { value: start, max: 3 };
        const before = foundry.messages.length;
        await activate(item.uuid, 0, "player");
        await activate(item.uuid, 0, "player");
        const card = foundry.messages.slice(before).find((message) => message.flags[MODULE_ID]?.card);
        const outsider = foundry.makeActor({ id: `lurk${start}${choice}`, name: "Lurker", owners: [] });
        foundry.place(outsider, 400, 0);
        const write = card.update.bind(card);
        const original = owner.createEmbeddedDocuments.bind(owner);
        owner.createEmbeddedDocuments = async () => { await outsider.applyDamage({ damage: 1 }); throw new Error("no effect"); };
        card.update = async (patch) => ("content" in patch || !Object.keys(patch).every((key) => key.endsWith(".applying")) ? card : write(patch));
        await applyMessage(card.id, { resistType: 0 }).catch(() => null);
        owner.createEmbeddedDocuments = original;
        card.update = write;
        const saved = globalThis.foundry;
        globalThis.foundry = { ...(saved ?? {}), applications: { api: { DialogV2: { wait: async () => choice } } } };
        try { await applyMessage(card.id, { resistType: 0 }).catch(() => null); }
        finally { globalThis.foundry = saved; }
        assert.equal(owner.system.resources.mythicPoints.value, points, `${start} ${choice}`);
        assert.equal(owner.created.length, effects, `${start} ${choice}`);
    }
});

// (Batch 16: no record of the payment — its GM record gone — nothing charged on a guess: a plain Apply again is refused; the GM's "already
// paid" applies it with no new charge.)
test("Chromatic Robe: payment unknown — Apply again needs the GM to say paid or charge", async () => {
    const { activate } = await import("../scripts/activations.js");
    const { applyMessage } = await import("../scripts/live.js");
    for (const [choice, points, effects] of [["again", 1, 0], ["again-paid", 1, 1], ["again-charge", 0, 1]]) {
        const owner = foundry.makeActor({ id: `unk${choice}`, name: "Owner", owners: ["player"] });
        foundry.place(owner, 0, 0);
        const item = foundry.giveItem(owner, source("Chromatic Robe"));
        owner.system.resources.mythicPoints = { value: 2, max: 3 };
        const before = foundry.messages.length;
        await activate(item.uuid, 0, "player");
        await activate(item.uuid, 0, "player");
        const card = foundry.messages.slice(before).find((message) => message.flags[MODULE_ID]?.card);
        const outsider = foundry.makeActor({ id: `unkl${choice}`, name: "Lurker", owners: [] });
        foundry.place(outsider, 400, 0);
        const write = card.update.bind(card);
        const original = owner.createEmbeddedDocuments.bind(owner);
        owner.createEmbeddedDocuments = async () => { await outsider.applyDamage({ damage: 1 }); throw new Error("no effect"); };
        card.update = async (patch) => ("content" in patch || !Object.keys(patch).every((key) => key.endsWith(".applying")) ? card : write(patch));
        await applyMessage(card.id, { resistType: 0 }).catch(() => null);
        owner.createEmbeddedDocuments = original;
        card.update = write;
        for (const message of foundry.messages) if (message.flags?.[MODULE_ID]?.uncertainOf === card.id) delete message.flags[MODULE_ID].attempt;
        const saved = globalThis.foundry;
        globalThis.foundry = { ...(saved ?? {}), applications: { api: { DialogV2: { wait: async () => choice } } } };
        try { await applyMessage(card.id, { resistType: 0 }).catch(() => null); }
        finally { globalThis.foundry = saved; }
        assert.equal(owner.system.resources.mythicPoints.value, points, choice);
        assert.equal(owner.created.length, effects, choice);
    }
});

test("Astra's third 12-22 recheck (normal writes): a spell slot held by a partial attempt — Apply again pays with it; Nothing landed gives it back", async () => {
    const { activate } = await import("../scripts/activations.js");
    const { applyMessage } = await import("../scripts/live.js");
    for (const [start, choice, points, effects] of [[2, "again", 1, 1], [1, "again", 0, 1], [2, "none", 2, 0]]) {
        const tag = `normal${start}${choice}`;
        const owner = foundry.makeActor({ id: `robeslot${tag}`, name: "Owner", owners: ["player"] });
        foundry.place(owner, 0, 0);
        const item = foundry.giveItem(owner, source("Chromatic Robe"));
        owner.system.resources.mythicPoints = { value: start, max: 3 };
        const before = foundry.messages.length;
        await activate(item.uuid, 0, "player");
        await activate(item.uuid, 0, "player");
        const card = foundry.messages.slice(before).find((message) => message.flags[MODULE_ID]?.card);
        card.flags[MODULE_ID].card.plan.spend = { spellSlot: { rank: 3 } };
        const slot = { value: start, max: 3 };
        const entry = { id: "entry", name: "Test", system: { prepared: { value: "spontaneous" }, slots: { slot3: slot } }, async update(data) { slot.value = Object.values(data)[0]; } };
        Object.defineProperty(owner, "itemTypes", { configurable: true, get: () => ({ spellcastingEntry: [entry] }) });
        const outsider = foundry.makeActor({ id: `lurkslot${tag}`, name: "Lurker", owners: [] });
        foundry.place(outsider, 400, 0);
        const write = card.update.bind(card);
        const original = owner.createEmbeddedDocuments.bind(owner);
        owner.createEmbeddedDocuments = async () => { await outsider.applyDamage({ damage: 1 }); throw new Error("no effect"); };
        await applyMessage(card.id, { resistType: 0 }).catch(() => null);
        owner.createEmbeddedDocuments = original;
        card.update = write;
        const saved = globalThis.foundry;
        globalThis.foundry = { ...(saved ?? {}), applications: { api: { DialogV2: { wait: async () => choice } } } };
        try { await applyMessage(card.id, { resistType: 0 }).catch(() => null); }
        finally { globalThis.foundry = saved; }
        assert.equal(slot.value, points, `${start} ${choice}`);
        assert.equal(owner.created.length, effects, `${start} ${choice}`);
    }
});

test("Astra's third 12-22 recheck (vetoed writes): a spell slot held by a partial attempt — Apply again pays with it; Nothing landed gives it back", async () => {
    const { activate } = await import("../scripts/activations.js");
    const { applyMessage } = await import("../scripts/live.js");
    for (const [start, choice, points, effects] of [[2, "again", 1, 1], [1, "again", 0, 1], [2, "none", 2, 0]]) {
        const tag = `vetoed${start}${choice}`;
        const owner = foundry.makeActor({ id: `robeslot${tag}`, name: "Owner", owners: ["player"] });
        foundry.place(owner, 0, 0);
        const item = foundry.giveItem(owner, source("Chromatic Robe"));
        owner.system.resources.mythicPoints = { value: start, max: 3 };
        const before = foundry.messages.length;
        await activate(item.uuid, 0, "player");
        await activate(item.uuid, 0, "player");
        const card = foundry.messages.slice(before).find((message) => message.flags[MODULE_ID]?.card);
        card.flags[MODULE_ID].card.plan.spend = { spellSlot: { rank: 3 } };
        const slot = { value: start, max: 3 };
        const entry = { id: "entry", name: "Test", system: { prepared: { value: "spontaneous" }, slots: { slot3: slot } }, async update(data) { slot.value = Object.values(data)[0]; } };
        Object.defineProperty(owner, "itemTypes", { configurable: true, get: () => ({ spellcastingEntry: [entry] }) });
        const outsider = foundry.makeActor({ id: `lurkslot${tag}`, name: "Lurker", owners: [] });
        foundry.place(outsider, 400, 0);
        const write = card.update.bind(card);
        const original = owner.createEmbeddedDocuments.bind(owner);
        owner.createEmbeddedDocuments = async () => { await outsider.applyDamage({ damage: 1 }); throw new Error("no effect"); };
        card.update = async (patch) => ("content" in patch || !Object.keys(patch).every((key) => key.endsWith(".applying")) ? card : write(patch));
        await applyMessage(card.id, { resistType: 0 }).catch(() => null);
        owner.createEmbeddedDocuments = original;
        card.update = write;
        const saved = globalThis.foundry;
        globalThis.foundry = { ...(saved ?? {}), applications: { api: { DialogV2: { wait: async () => choice } } } };
        try { await applyMessage(card.id, { resistType: 0 }).catch(() => null); }
        finally { globalThis.foundry = saved; }
        assert.equal(slot.value, points, `${start} ${choice}`);
        assert.equal(owner.created.length, effects, `${start} ${choice}`);
    }
});

test("Unknown payment names the effective cost, including the chosen cast", async () => {
    const { activate } = await import("../scripts/activations.js");
    const { applyMessage } = await import("../scripts/live.js");
    const owner = foundry.makeActor({ id: "promptCost", name: "Owner", owners: ["player"] });
    foundry.place(owner, 0, 0);
    owner.system.resources.mythicPoints = { value: 2, max: 3 };
    const item = foundry.giveItem(owner, source("Chromatic Robe"));
    const before = foundry.messages.length;
    await activate(item.uuid, 0, "player");
    await activate(item.uuid, 0, "player");
    const card = foundry.messages.slice(before).find((message) => message.flags[MODULE_ID]?.card);
    const state = card.flags[MODULE_ID].card;
    state.applying = "missing-receipt";
    const saved = globalThis.foundry;
    const slot = { spellSlot: { rank: 3 } }, points = { mythicPoints: 1 };
    try {
        for (const [cost, expected] of [[slot, "spell slots"], [points, "points"], [{ ...slot, ...points }, "spell slots and points"], [null, "spell slots"]]) {
            state.plan.spend = cost;
            if (!cost) {
                state.kind = "cast";
                state.plan.choices = [{ spend: points }, { spend: slot }];
            }
            let prompt = "";
            globalThis.foundry = { ...saved, applications: { api: { DialogV2: { wait: async ({ content }) => { prompt = content; return "cancel"; } } } } };
            await applyMessage(card.id, { choice: 1 }).catch(() => null);
            assert.ok(prompt.includes(`Check the user's ${expected} and confirm`), prompt);
        }
    } finally { globalThis.foundry = saved; }
});
