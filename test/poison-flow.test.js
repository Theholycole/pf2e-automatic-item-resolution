// Injury poisons against the stand-in for Foundry: the poison's card coats a piercing or slashing weapon; that
// weapon's next Strike that hits posts the poison's save card (the ability module's) on the target and spends it; a
// miss keeps it; a critical miss wastes it.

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

// (Shared with the other flow tests: these creatures stand 40 squares down.)
const foundry = await fakeFoundry();
const rogue = foundry.makeActor({ id: "poison-rogue", name: "Rogue", owners: ["player"] });
const ogre = foundry.makeActor({ id: "poison-ogre", name: "Ogre" });
foundry.place(rogue, 0, 4000);
foundry.place(ogre, 100, 4000);
const weapon = (id, name, damageType, carryType = "held", traits = []) => ({ id, uuid: `${rogue.uuid}.Item.${id}`, name, type: "weapon", system: { damage: { damageType }, equipped: { carryType }, traits: { value: traits } } });
rogue.weapons = [weapon("club", "Club", "bludgeoning"), weapon("dagger", "Dagger", "piercing", "worn"), weapon("sword", "Shortsword", "piercing")];

async function use(item) {
    const data = item.toObject();
    const message = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: item.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } }, speaker: { actor: rogue.id }, actor: rogue, token: rogue.token.document });
    await foundry.call("createChatMessage", message);
    await settle();
    return foundry.messages[foundry.messages.indexOf(message) + 1];
}

async function strike(weaponId, outcome) {
    const message = foundry.makeMessage({ flags: { pf2e: { context: { type: "attack-roll", outcome, target: { actor: ogre.uuid, token: ogre.token.uuid } }, origin: { uuid: `${rogue.uuid}.Item.${weaponId}`, type: "weapon" } } }, speaker: { actor: rogue.id }, actor: rogue, token: rogue.token.document });
    await foundry.call("createChatMessage", message);
    await settle();
    return message;
}

const poisonOn = (weaponId) => rogue.itemTypes.effect.find((effect) => effect.flags?.[MODULE_ID]?.poison?.weaponId === weaponId);

test("the poison's card offers the piercing and slashing weapons, held first, and coats the chosen one", async () => {
    const card = await use(foundry.giveItem(rogue, source("Black Adder Venom")));
    const state = card.flags[MODULE_ID].card;
    assert.equal(state.kind, "poison");
    assert.deepEqual(state.weapons.map((entry) => entry.name), ["Shortsword", "Dagger"], "not the club");
    assert.match(card.content, /DC 18 Fortitude save/);
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, weapon: 0, userId: "player" });
    await settle();
    const effect = poisonOn("sword");
    assert.equal(effect?.name, "Black Adder Venom (on Shortsword)");
    assert.deepEqual(effect.system.duration, { value: -1, unit: "unlimited", expiry: null, sustained: false });
    assert.equal(card.flags[MODULE_ID].card.status, "applied");
});

test("a miss keeps it; a hit posts its save card on the target and spends it", async () => {
    const before = foundry.posted.length;
    await strike("sword", "failure");
    assert.ok(poisonOn("sword"), "kept after a miss");
    assert.equal(foundry.posted.length, before);
    await strike("dagger", "success");
    assert.ok(poisonOn("sword"), "a Strike with another weapon doesn't spend it");
    await strike("sword", "success");
    assert.equal(poisonOn("sword"), undefined, "spent");
    const [posted] = foundry.posted.slice(before);
    assert.equal(posted.plan.resolution.kind, "save");
    assert.equal(posted.plan.resolution.afflictionHandoff.name, "Black Adder Venom");
    assert.equal(posted.item.name, "Black Adder Venom");
    assert.equal(posted.sourceActor, rogue);
    assert.deepEqual(posted.tokens.map((token) => token.name), ["Ogre"]);
});

test("a critical miss wastes it; a second coat replaces the first", async () => {
    const venom = foundry.giveItem(rogue, source("Black Adder Venom"));
    for (let coat = 0; coat < 2; coat++) {
        const card = await use(venom);
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, weapon: 0, userId: "gm" });
        await settle();
    }
    assert.equal(rogue.itemTypes.effect.filter((effect) => effect.flags?.[MODULE_ID]?.poison?.weaponId === "sword").length, 1, "one poison on a weapon");
    const posted = foundry.posted.length;
    await strike("sword", "criticalFailure");
    assert.equal(poisonOn("sword"), undefined);
    assert.equal(foundry.posted.length, posted, "no save card");
    assert.match(foundry.messages.at(-1).content, /critical miss wastes the poison on Shortsword/);
});

test("without the ability module's save card, the GM is told to roll it", async () => {
    const card = await use(foundry.giveItem(rogue, source("Black Adder Venom")));
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, weapon: 0, userId: "gm" });
    await settle();
    const { postCard } = foundry.ability.live;
    delete foundry.ability.live.postCard;
    try {
        await strike("sword", "criticalSuccess");
        const note = foundry.messages.at(-1);
        assert.match(note.content, /Ogre is exposed \(DC 18 Fortitude save\)/);
        assert.deepEqual(note.whisper, ["gm"]);
    } finally {
        foundry.ability.live.postCard = postCard;
    }
});

test("a contact, inhaled or ingested poison: exposure of the creatures its presser targets, through the save card", async () => {
    for (const name of ["Dragon Bile", "Terror Spores", "Knockout Dram"]) {
        const card = await use(foundry.giveItem(rogue, source(name)));
        const state = card.flags[MODULE_ID].card;
        assert.equal(state.kind, "expose", name);
        assert.match(card.content, /DC \d+ \w+ save/, name);
        // No target: refused, the card stays open.
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [], userId: "player" });
        await settle();
        assert.equal(card.flags[MODULE_ID].card.status, "open", name);
        const before = foundry.posted.length;
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
        await settle();
        const [posted] = foundry.posted.slice(before);
        assert.equal(posted?.plan.resolution.afflictionHandoff.name, name, name);
        assert.deepEqual(posted.tokens.map((token) => token.name), ["Ogre"], name);
        assert.equal(card.flags[MODULE_ID].card.status, "applied", name);
    }
    assert.match((await use(foundry.giveItem(rogue, source("Terror Spores")))).content, /10-foot cube cloud/);
    // A drug with the injury trait is injected, not put on a weapon.
    const zerk = (await use(foundry.giveItem(rogue, source("Zerk")))).flags[MODULE_ID].card;
    assert.deepEqual([zerk.kind, zerk.delivery], ["expose", "injected"]);
});

test("another item's save on its Use goes to the creatures its presser targets; one for later doesn't", async () => {
    // (Black Powder (Horn): Spark Wafer was this test's until its sparks became a zone, 2026-10-26.)
    const card = await use(foundry.giveItem(rogue, source("Black Powder (Horn)")));
    const state = card.flags[MODULE_ID].card;
    assert.deepEqual([state.kind, state.delivery], ["expose", null]);
    assert.match(card.content, /A save for the creatures in its 5-foot burst \(DC 16 Reflex save\)/);
    const before = foundry.posted.length;
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    await settle();
    assert.equal(foundry.posted.slice(before)[0]?.plan.resolution.check.against.value, 16);
    // An energy breath potion gives an action for an hour: its card waits for that action.
    const breath = await use(foundry.giveItem(rogue, source("Energy Breath Potion (Acid, Greater)")));
    assert.equal(breath.flags[MODULE_ID].card.later, true);
    assert.match(breath.content, /Kept for later: when Rogue uses it, target the creatures in its 30-foot line/);
    assert.match(breath.content, /Use it: my targets/);
});

test("a breath used again after its recharge: its card stays open for the hour, then closes; a one-off closes at once", async () => {
    const breath = await use(foundry.giveItem(rogue, source("Energy Breath Potion (Fire, Lesser)")));
    const state = breath.flags[MODULE_ID].card;
    assert.deepEqual([state.later, state.repeat, state.until], [true, true, globalThis.game.time.worldTime + 3600]);
    for (const time of [1, 2]) {
        await foundry.socket(SOCKET)({ action: "apply", messageId: breath.id, targets: [ogre.token.uuid], userId: "player" });
        await settle();
        assert.equal(breath.flags[MODULE_ID].card.status, "open", `still open after use ${time}`);
    }
    assert.match(breath.content, /used 2 times/);
    const saved = globalThis.game.time.worldTime;
    globalThis.game.time.worldTime = state.until + 1;
    try {
        const before = foundry.posted.length;
        await foundry.socket(SOCKET)({ action: "apply", messageId: breath.id, targets: [ogre.token.uuid], userId: "player" });
        await settle();
        assert.equal(breath.flags[MODULE_ID].card.status, "applied", "the hour is up");
        assert.equal(foundry.posted.length, before, "no save card after it");
    } finally {
        globalThis.game.time.worldTime = saved;
    }
    // Frost Breath's one exhale, after its resistance's Effect (src/compiler/effect-then-card.js): done after it.
    const frostCard = await use(foundry.giveItem(rogue, source("Frost Breath")));
    await foundry.socket(SOCKET)({ action: "apply", messageId: frostCard.id, userId: "player" });
    await settle();
    const frost = foundry.messages.slice(foundry.messages.indexOf(frostCard) + 1).find((entry) => entry.flags?.[MODULE_ID]?.card?.kind === "expose");
    assert.deepEqual([frost.flags[MODULE_ID].card.later, frost.flags[MODULE_ID].card.repeat], [true, undefined]);
    // Roaring Potion gives its scream for later, once every 1d4 rounds for an hour; drinking it screams at no one.
    const roar = (await use(foundry.giveItem(rogue, source("Roaring Potion (Lesser)")))).flags[MODULE_ID].card;
    assert.deepEqual([roar.later, roar.repeat], [true, true]);
});

test("an item with no Activate line is still used: a save for its target (Sneezing Powder); one set off by something else isn't", async () => {
    const powder = await use(foundry.giveItem(rogue, source("Sneezing Powder")));
    assert.equal(powder.flags[MODULE_ID].card.kind, "expose");
    const fulu = await use(foundry.giveItem(rogue, source("Spirit-Sealing Fulu")));
    assert.match(fulu.content, /DC 17 Will save/);
    // A dragon's breath potion's breath is for later.
    assert.equal((await use(foundry.giveItem(rogue, source("Red Dragon's Breath Potion (Adult)")))).flags[MODULE_ID].card.later, true);
    // Anathema Fulu: a creature that starts its turn in the area — no card; the GMs told when to roll it (suite review 12-20).
    const count = foundry.messages.length;
    await use(foundry.giveItem(rogue, source("Anathema Fulu")));
    assert.equal(foundry.messages.length, count + 2);
    assert.equal(foundry.messages.at(-1).flags?.[MODULE_ID]?.card, undefined);
    assert.match(foundry.messages.at(-1).content, /starts its turn/);
    // Darkening Poison is an injury poison by its text.
    assert.equal((await use(foundry.giveItem(rogue, source("Darkening Poison")))).flags[MODULE_ID].card.kind, "poison");
});

test("a snare goes to the ability module's zones (startZone, once); without them, the GM places it", async () => {
    const zones = [];
    foundry.ability.live.startZone = async (options) => zones.push(options);
    try {
        await use(foundry.giveItem(rogue, source("Spike Snare")));
        assert.equal(zones.length, 1);
        assert.deepEqual([zones[0].item.name, zones[0].item.actor, zones[0].plan.zone.once, zones[0].plan.zone.area.type], ["Spike Snare", rogue, true, "square"]);
        assert.equal(zones[0].sourceToken.uuid, rogue.token.uuid);
    } finally {
        delete foundry.ability.live.startZone;
    }
    await use(foundry.giveItem(rogue, source("Spike Snare")));
    assert.match(foundry.messages.at(-1).content, /Set the snare in a square within reach/);
});


test("Spider Gun's Web Shot: a square placed within 30 feet for 1 minute, its Reflex save on entering (Immobilized on a critical failure); Activate starts the ability module's zone", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const [web] = compileActivations(source("Spider Gun (Greater)"));
    const zone = web.plan.zone;
    const save = zone.saves[0].plan.resolution;
    assert.deepEqual([web.plan.builtin, zone.area, zone.centre, zone.range, zone.lasts.value, zone.lasts.unit, zone.once ?? false, zone.saves[0].when], ["zone", { type: "square", value: 5 }, "placed", 30, 1, "minutes", false, ["enter"]]);
    assert.deepEqual([save.check.statistic, save.check.against.value, save.outcomes.criticalFailure.effects.map((effect) => [effect.slug, effect.duration?.value, effect.duration?.unit]), save.outcomes.failure.effects], ["reflex", 25, [["immobilized", 1, "rounds"]], []]);
    assert.ok(zone.notes.includes("It can attempt an Athletics check against DC 25 instead of the Reflex save."));
    const zones = [];
    foundry.ability.live.startZone = async (options) => zones.push(options);
    try {
        const gun = foundry.giveItem(rogue, source("Spider Gun (Greater)"));
        await foundry.socket(SOCKET)({ action: "activate", itemUuid: gun.uuid, activation: 0, userId: "player" });
        await settle();
        assert.deepEqual([zones.length, zones[0]?.plan?.zone?.range], [1, 30]);
    } finally {
        delete foundry.ability.live.startZone;
    }
});

test("Colorful Coating: the square its user coats within reach for 1 minute — Violet's difficult terrain and Reflex save on entering (a –15-foot penalty to Speeds, Immobilized on a critical failure), Green's difficult terrain with its uneven ground a note, Orange's hazardous acid on entering; Blue's isn't a zone. Grasping Tree (the snare trait, not its category) is a snare", async () => {
    const { compileItem } = await import("../src/compiler/index.js");
    const violet = compileItem(source("Colorful Coating (Violet)"));
    const zone = violet.zone;
    assert.deepEqual([violet.builtin, zone.area, zone.centre, zone.range, zone.lasts.value, zone.lasts.unit, zone.terrain, zone.hazard, zone.saves[0].when], ["zone", { type: "square", value: 5 }, "placed", 5, 1, "minutes", [{ movement: ["walk"], difficulty: 2 }], null, ["enter"]]);
    const save = zone.saves[0].plan.resolution;
    assert.deepEqual([save.check.statistic, save.check.against.value, save.outcomes.failure.modifiers.map((modifier) => [modifier.selector, modifier.value]), save.outcomes.criticalFailure.effects.map((effect) => effect.slug)], ["reflex", 20, [["all-speeds", -15]], ["immobilized"]]);
    assert.ok(zone.notes.some((note) => /Escaping \(DC 20\)/.test(note)));
    const green = compileItem(source("Colorful Coating (Green)")).zone;
    assert.deepEqual([green.terrain.length, green.saves, green.notes.includes("It's also uneven ground: a creature moving there Balances against DC 20.")], [1, [], true]);
    const orange = compileItem(source("Colorful Coating (Orange)")).zone;
    assert.deepEqual([orange.terrain, orange.hazard, orange.notes.includes("A creature can take this acid damage only once per round.")], [[], { formulas: ["1d4[acid]"] }, true]);
    assert.notEqual(compileItem(source("Colorful Coating (Blue)")).builtin, "zone");
    // Boom Snare: no save, its 1d4 persistent fire on the creature that enters (the adjacent creatures' a note), once.
    const boom = compileItem(source("Boom Snare"));
    assert.deepEqual([boom.builtin, boom.zone.once, boom.zone.saves, boom.zone.damage], ["zone", true, [], [{ when: "enter", formulas: ["1d4[persistent,fire]"] }]]);
    assert.match(boom.zone.notes.join(" "), /adjacent to that square takes the same damage/);
    // Capsaicin Tonic: its cloud in an adjacent square for 1 minute, Concealed inside, its 1d4 fire on entering and at a turn's start.
    const cloud = compileItem(source("Capsaicin Tonic")).zone;
    assert.deepEqual([cloud.area, cloud.range, cloud.concealed, cloud.lasts.value, cloud.damage.map((entry) => entry.when)], [{ type: "square", value: 5 }, 5, true, 1, ["enter", "start"]]);
    // The Spun Clouds: a 20-foot burst within 60 feet for 1 minute ("dissipates after 1 minute") — Black's Concealed, Red's Will save
    // for those there as it's made and those entering.
    const black = compileItem(source("Spun Cloud (Black)")).zone;
    const red = compileItem(source("Spun Cloud (Red)")).zone;
    assert.deepEqual([black.area, black.range, black.concealed, black.lasts.value, red.saves[0].when, red.saves[0].plan.resolution.check.against.value], [{ type: "burst", value: 20 }, 60, true, 1, ["initial", "enter"], 24]);
    // Sanctified Beans: an adjacent square for 1 minute, its basic Will save against 4d8+4 spirit at a turn's end only for a fiend, fey, ghost,
    // spirit or undead creature (zone.saves[i].only), and its Fortitude save only for an incorporeal one.
    const beans = compileItem(source("Sanctified Beans")).zone;
    assert.deepEqual([beans.area, beans.range, beans.lasts.value, beans.saves.map((entry) => [entry.when, entry.only.traits, entry.plan.resolution.check.statistic, entry.plan.resolution.check.basic])], [{ type: "square", value: 5 }, 5, 1, [[["end"], ["fiend", "fey", "ghost", "spirit", "undead"], "will", true], [["end"], ["incorporeal"], "fortitude", false]]]);
    // Aetheric Irritant: placed within reach for 10 minutes, its Will save on entering and at a turn's start only for fey, spirit or undead
    // creatures, a failure's difficult terrain a note Effect until the creature's next turn.
    const chime = compileItem(source("Aetheric Irritant (Moderate)")).zone;
    assert.deepEqual([chime.area, chime.centre, chime.range, chime.lasts.value, chime.terrain, chime.saves[0].when, chime.saves[0].only.traits, chime.saves[0].plan.resolution.check.against.value], [{ type: "burst", value: 15 }, "placed", 5, 10, [], ["enter", "start"], ["fey", "spirit", "undead"], 18]);
    const tree = compileItem(source("Grasping Tree"));
    assert.deepEqual([tree.builtin, tree.zone.once, tree.zone.saves[0].plan.resolution.check.against.value, tree.zone.saves[0].plan.resolution.outcomes.criticalFailure.effects.map((effect) => effect.slug)], ["zone", true, 19, ["immobilized"]]);
});

test("routes for saves and checks read but not played: Frogskin Tincture's toxin for whoever bites its drinker (later, kept for the attacker), Stumbling Fulu's save when its creature Strides (later), Noxious Jerkin's attacker (its immunity's \"stench aura, such as\" isn't an aura trait), Linnorm's Sankeit's cone (its save given only by its link; \"you can use the higher of your class DC\" isn't an action for later); Elysian Dew's own aura Effect, the unholy drinker's save a note", async () => {
    const { compileItem } = await import("../src/compiler/index.js");
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const { routeOf } = await import("../src/live/route.js");
    const { plainText } = await import("../src/compiler/rows.js");
    const consumable = (name) => routeOf(compileItem(source(name)), plainText(source(name).system.description.value));
    const activation = (name, index = 0) => {
        const entry = compileActivations(source(name))[index];
        return routeOf(entry.plan, plainText(entry.activation.html));
    };
    assert.deepEqual([consumable("Frogskin Tincture"), consumable("Stumbling Fulu"), activation("Noxious Jerkin"), activation("Linnorm's Sankeit")], ["later", "later", "save", "save"]);
    // An activation pressed by hand whatever its trigger reads (Reactive Mail's "provoke", Exploding Shield's "death"); a drum isn't a
    // snare (Snare of Speed's Larghissimo); its user's own skill check against a creature's DC (The Crows, Whip-Tongue Sling).
    assert.deepEqual([activation("Reactive Mail"), activation("Exploding Shield"), activation("Snare of Speed", 1), activation("The Crows"), activation("Whip-Tongue Sling", 1)], ["save", "save", "save", "save", "save"]);
    // Gorget of the Primal Roar's "a single Intimidation check compared to the Will DCs of all enemies within 30 feet": the check against each
    // one's Will DC, Frightened 2 / 1.
    const gorget = compileActivations(source("Gorget of the Primal Roar"))[0].plan;
    assert.deepEqual([activation("Gorget of the Primal Roar"), gorget.resolution.check.statistic, gorget.resolution.check.against.statistic, gorget.resolution.outcomes.criticalSuccess.effects.map((effect) => `${effect.slug} ${effect.value}`), gorget.resolution.outcomes.success.effects.map((effect) => `${effect.slug} ${effect.value}`)], ["save", "intimidation", "will", ["frightened 2"], ["frightened 1"]]);
    // Tarantula Ampoule's effigy: its Fortitude save at the creature it lunges at, a failure's piercing damage, a critical failure's
    // exposure to its venom its follow-up save since 2026-10-26 (test/options-flow.test.js).
    const ampoule = compileItem(source("Tarantula Ampoule"));
    assert.deepEqual([consumable("Tarantula Ampoule"), ampoule.resolution.check.against.value, ampoule.resolution.outcomes.failure.damage.mode, ampoule.resolution.outcomes.success.damage.mode], ["save", 21, "formulas", "none"]);
    assert.equal(ampoule.resolution.outcomes.criticalFailure.followUps[0].check.against.value, 23);
    const dew = compileItem(source("Elysian Dew"));
    assert.deepEqual([dew.resolution.kind, dew.resolution.applications.map((entry) => entry.label), consumable("Elysian Dew")], ["effect", ["Aura: Elysian Dew"], "item"]);
    // (Its unholy drinker's save: the card's own since 2026-10-26, test/options-flow.test.js.)
    assert.deepEqual([dew.notes ?? null, dew.item.unlessKind.traits], [null, ["unholy"]]);
});

test("an item thrown as a Strike that PF2e can't roll (Sack of Rotten Fruit): its user's simple thrown attack against AC with its 1d4 bludgeoning on the ability module's card, then — the card's second step — the hit's DC 15 Fortitude save at the creature hit", async () => {
    const pitcher = foundry.makeActor({ id: "poison-pitcher", name: "Pitcher", owners: ["player"] });
    foundry.place(pitcher, 0, 4600);
    pitcher.level = 5;
    pitcher.system = { ...pitcher.system, proficiencies: { attacks: { simple: { rank: 1 } } }, abilities: { dex: { mod: 3 } } };
    const sack = foundry.giveItem(pitcher, source("Sack of Rotten Fruit"));
    const data = sack.toObject();
    const use = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: sack.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } }, speaker: { actor: pitcher.id }, actor: pitcher, token: pitcher.token.document });
    await foundry.call("createChatMessage", use);
    await settle();
    const card = foundry.messages[foundry.messages.indexOf(use) + 1];
    const state = card.flags[MODULE_ID].card;
    // (Dexterity +3, trained in simple weapons at level 5: +10.)
    assert.deepEqual([state.kind, state.attackChoices], ["expose", [{ kind: "thrown", label: "Thrown (simple weapon) +10", modifier: 10 }]]);
    const before = foundry.posted.length;
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    await settle();
    const [attack] = foundry.posted.slice(before);
    // (The ogre 30 feet off, one past the sack's 20-foot range increment: –2.)
    assert.deepEqual([attack.plan.resolution.check.statistic, attack.plan.resolution.check.modifier, attack.plan.resolution.sharedDamage.components[0].formula], ["thrown attack (–2 for distance)", 8, "1d4"]);
    assert.match(card.content, /Ogre 30 feet away: –2 for 1 range increment past the first/);
    assert.deepEqual([card.flags[MODULE_ID].card.status, card.flags[MODULE_ID].card.step], ["open", "then"], "open for the save its hit calls for");
    assert.match(card.content, /Its save: my targets/);
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    await settle();
    const [save] = foundry.posted.slice(before + 1);
    assert.deepEqual([save.plan.resolution.check.statistic, save.plan.resolution.check.against.value, save.plan.resolution.outcomes.failure.effects.map((effect) => effect.slug)], ["fortitude", 15, ["sickened"]]);
    assert.equal(card.flags[MODULE_ID].card.status, "applied");
});

test("a weapon's own poison or curse for its next hit: Alghollthu Lash's coat card offers only the lash, a critical miss keeps it, its hit posts the slime's save card; Protector's Final Gift's lasts its minute; Lionfish Spear's goes to the creature it just hit; Viper's Fang's coats any weapon", async () => {
    const { compileItem } = await import("../src/compiler/index.js");
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const { routeOf } = await import("../src/live/route.js");
    const { plainText } = await import("../src/compiler/rows.js");
    const [lionfish] = compileActivations(source("Lionfish Spear"));
    assert.deepEqual([routeOf(lionfish.plan, plainText(lionfish.activation.html)), lionfish.plan.targeting.target, lionfish.plan.resolution.afflictionHandoff.dc], ["save", "the creature hit", 28]);
    // (Viper Rapier's miss: "affected as if successfully poisoned with cave worm venom (DC 43)" — that venom's stages at DC 43, at the
    // creature missed.)
    const [rapier] = compileActivations(source("Viper Rapier"));
    assert.deepEqual([routeOf(rapier.plan, plainText(rapier.activation.html)), rapier.plan.targeting.target, rapier.plan.resolution.afflictionHandoff.dc, rapier.plan.partial], ["save", "the creature missed", 43, undefined]);
    assert.deepEqual([rapier.plan.resolution.afflictionHandoff.name, rapier.plan.resolution.afflictionHandoff.traits, rapier.plan.resolution.afflictionHandoff.stages.length], ["Cave Worm Venom", ["injury", "poison"], 3]);
    const [gift] = compileActivations(source("Protector's Final Gift"));
    assert.deepEqual([routeOf(gift.plan, plainText(gift.activation.html)), gift.plan.item.coats, gift.plan.item.coatLasts], ["coat", "self", { value: 1, unit: "minutes" }]);
    const fang = compileItem(source("Viper's Fang"));
    assert.deepEqual([routeOf(fang, plainText(source("Viper's Fang").system.description.value)), fang.item.coats], ["coat", "any"]);
    const lash = foundry.giveItem(rogue, source("Alghollthu Lash"));
    rogue.weapons.push({ ...lash, system: { ...lash.system, equipped: { carryType: "held" } } });
    try {
        const count = foundry.messages.length;
        await foundry.socket(SOCKET)({ action: "activate", itemUuid: lash.uuid, activation: 0, userId: "player" });
        await settle();
        const card = foundry.messages.slice(count).find((message) => message.flags?.[MODULE_ID]?.card?.kind === "poison");
        assert.deepEqual(card.flags[MODULE_ID].card.weapons.map((entry) => entry.name), ["Alghollthu Lash"]);
        assert.match(card.content, /on its next hit/);
        assert.doesNotMatch(card.content, /critical miss wastes it/);
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, weapon: 0, userId: "player" });
        await settle();
        assert.ok(poisonOn(lash.id), "on the lash");
        const before = foundry.posted.length;
        await strike(lash.id, "criticalFailure");
        assert.ok(poisonOn(lash.id), "a critical miss keeps it");
        await strike(lash.id, "success");
        assert.equal(poisonOn(lash.id), undefined, "spent");
        const [posted] = foundry.posted.slice(before);
        assert.deepEqual([posted.plan.resolution.check.against.value, posted.tokens.map((token) => token.name)], [25, ["Ogre"]]);
    } finally {
        rogue.weapons.pop();
    }
});

test("clouds and gusts as the ability module's zones: Smogger's smog on its user (Concealed, 1 minute), Smoke Fan's 5-foot burst of smoke (Concealed, 1 minute), Wind Ocarina's gusts (difficult terrain, 1 minute)", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const { compileItem } = await import("../src/compiler/index.js");
    const summary = (plan) => [plan.builtin, plan.zone.area, plan.zone.centre, plan.zone.lasts.value, plan.zone.lasts.unit, plan.zone.concealed, plan.zone.terrain.length];
    assert.deepEqual(summary(compileActivations(source("Smogger"))[0].plan), ["zone", { type: "emanation", value: 10 }, "self", 1, "minutes", true, 0]);
    assert.deepEqual(summary(compileItem(source("Smoke Fan"))), ["zone", { type: "burst", value: 5 }, "self", 1, "minutes", true, 0]);
    assert.deepEqual(summary(compileItem(source("Wind Ocarina"))), ["zone", { type: "emanation", value: 5 }, "self", 1, "minutes", false, 1]);
});

test("snares that leave an area where they were (the ability module's zone.then): Smoke Screen Snare's smoke (its square and the adjacent ones, or a 20-foot burst), Hampering Snare's 10-foot square of difficult terrain for 1d4 rounds, Shadow Cloak Snare's darkness a note", async () => {
    const { compileItem } = await import("../src/compiler/index.js");
    const then = (name) => {
        const plan = compileItem(source(name));
        assert.deepEqual([plan.builtin, plan.zone.once, plan.zone.saves], ["zone", true, []], name);
        return plan.zone.then;
    };
    assert.deepEqual([then("Smoke Screen Snare (Lesser)").area, then("Smoke Screen Snare (Lesser)").concealed, then("Smoke Screen Snare (Lesser)").lasts.value], [{ type: "square", value: 15 }, true, 1]);
    assert.deepEqual(then("Smoke Screen Snare (Greater)").area, { type: "burst", value: 20 });
    const hampering = then("Hampering Snare");
    assert.deepEqual([hampering.area, hampering.terrain, hampering.lasts.valueRoll, hampering.lasts.unit], [{ type: "square", value: 10 }, [{ movement: ["walk"], difficulty: 2 }], "1d4", "rounds"]);
    const shadow = then("Shadow Cloak Snare");
    assert.deepEqual([shadow.area, shadow.lasts.value, shadow.lasts.unit, shadow.concealed], [{ type: "square", value: 5 }, 1, "minutes", false]);
    assert.match(shadow.notes[0], /^Darkness: Light can't enter the square/);
});

test("Metalmist Spheres' mist (5, 10 and 15 feet, Concealed, 1 minute) and Stoneraiser Javelin's stalagmites (a 5-foot burst within 30 feet for 1 minute: difficult terrain, 4d4 piercing on each move into it, the Reflex save for those there as it appears)", async () => {
    const { compileItem } = await import("../src/compiler/index.js");
    const { compileActivations } = await import("../src/compiler/permanent.js");
    assert.deepEqual(["Lesser", "Moderate", "Greater"].map((grade) => compileItem(source(`Metalmist Sphere (${grade})`)).zone).map((zone) => [zone.area.value, zone.concealed, zone.lasts.value]), [[5, true, 1], [10, true, 1], [15, true, 1]]);
    const [javelin] = compileActivations(source("Stoneraiser Javelin"));
    const zone = javelin.plan.zone;
    assert.deepEqual([zone.area, zone.centre, zone.range, zone.lasts.value, zone.terrain, zone.damage], [{ type: "burst", value: 5 }, "placed", 30, 1, [{ movement: ["walk"], difficulty: 2 }], [{ when: "enter", formulas: ["4d4[piercing]"] }]]);
    const save = zone.saves[0];
    assert.deepEqual([save.when, save.plan.resolution.check.statistic, save.plan.resolution.check.against.value, save.plan.resolution.outcomes.criticalFailure.effects.map((effect) => effect.slug), save.plan.resolution.outcomes.criticalFailure.damage.multiplier], [["initial"], "reflex", 28, ["prone"], 2]);
});

test("the drinker's own save rolls for its user, no targets; a save set off by attackers stays open for the item's time", async () => {
    const { isOwnSave, ATTACKER } = await import("../src/live/poison-card.js");
    const { compileItem } = await import("../src/compiler/index.js");
    const { plainText } = await import("../src/compiler/rows.js");
    const truth = source("Truth Potion");
    assert.equal(isOwnSave(compileItem(truth), plainText(truth.system.description.value)), true);
    const item = foundry.giveItem(rogue, truth);
    const data = item.toObject();
    const use = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: item.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } }, speaker: { actor: rogue.id }, actor: rogue, token: rogue.token.document });
    await foundry.call("createChatMessage", use);
    await settle();
    const card = foundry.messages[foundry.messages.indexOf(use) + 1];
    assert.match(card.content, /Rogue(?:'|&#39;)s own save/);
    const before = foundry.posted.length;
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [], userId: "player" });
    await settle();
    assert.deepEqual(foundry.posted.slice(before)[0].tokens.map((token) => token.name), ["Rogue"]);
    // Oil of Repulsion: "any creature that hits you with a melee Strike must attempt …" — the later card, kept open.
    const oil = source("Oil of Repulsion");
    assert.equal(ATTACKER.test(plainText(oil.system.description.value)), true);
    const { routeOf } = await import("../src/live/route.js");
    assert.equal(routeOf(compileItem(oil), plainText(oil.system.description.value)), "later");
});

test("a creature an item becomes (Wondrous Figurine (Golden Lions)'s pair of Lions, Fossil Fragment's construct, Bismuth Leopards without an Activate block of its own, Beetle Gel's minion): the ability module's conjured tokens (startConjure); without it, the GM places them", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const { compileItem } = await import("../src/compiler/index.js");
    const [lions] = compileActivations(source("Wondrous Figurine (Golden Lions)"));
    assert.deepEqual([lions.plan.builtin, lions.plan.creatures.map((creature) => [creature.name, creature.count, creature.from.uuid, creature.traits, creature.initiative]), lions.plan.max, lions.plan.lasts.value, lions.plan.lasts.unit, lions.plan.vanishAtZero], ["conjure", [["Lion", 2, "Compendium.pf2e.pathfinder-monster-core.Actor.6KF6TQvLHHpE0uAM", ["minion"], null]], 2, 1, "hours", true]);
    assert.ok(lions.plan.notes.includes("It lasts 1 hour: dismiss it when that's up."));
    const [mosquito] = compileActivations(source("Fossil Fragment (Amber Mosquito)"));
    assert.deepEqual([mosquito.plan.creatures[0].name, mosquito.plan.creatures[0].traits, mosquito.plan.lasts.value, mosquito.plan.lasts.unit], ["Giant Mosquito", ["minion", "construct", "earth"], 10, "minutes"]);
    assert.ok(mosquito.plan.notes.some((note) => /^It's immune to bleed, death effects/.test(note)));
    // (No Activate block of its own: the family's, 2 actions, its minion trait.)
    const [leopards] = compileActivations(source("Wondrous Figurine (Bismuth Leopards)"));
    assert.deepEqual([leopards.activation.time, leopards.plan.creatures[0].name, leopards.plan.creatures[0].count, leopards.plan.creatures[0].traits, leopards.plan.lasts.value], ["2", "Leopard", 2, ["minion"], 10]);
    assert.ok(leopards.plan.notes.some((note) => /Dazzled for 1 round unless they succeed at a DC 24 will save/.test(note)));
    // (In a fight, the elephant's 1d4 rounds; the hippopotamus takes its own turns.)
    const [elephant] = compileActivations(source("Wondrous Figurine (Marble Elephant)"));
    assert.deepEqual([elephant.plan.lasts.formula, elephant.plan.lasts.unit], ["1d4", "rounds"]);
    const [hippo] = compileActivations(source("Wondrous Figurine (Ruby Hippopotamus)"));
    assert.deepEqual([hippo.plan.creatures[0].initiative, hippo.plan.creatures[0].traits], ["roll", []]);
    // (Not a hazard, nor a creature its hit makes.)
    assert.notEqual(compileItem(source("Dirt Sea in a Jar"))?.builtin, "conjure");
    assert.notEqual(compileItem(source("Viper Arrow"))?.builtin, "conjure");
    const beetle = compileItem(source("Beetle Gel"));
    assert.deepEqual([beetle.builtin, beetle.creatures[0].name, beetle.creatures[0].traits, beetle.lasts.value], ["conjure", "Flash Beetle", ["minion"], 10]);
    const made = [];
    foundry.ability.live.startConjure = async (options) => made.push(options);
    try {
        await use(foundry.giveItem(rogue, source("Beetle Gel")));
        assert.equal(made.length, 1);
        assert.deepEqual([made[0].item.name, made[0].item.actor, made[0].plan.creatures[0].name, made[0].sourceToken.uuid], ["Beetle Gel", rogue, "Flash Beetle", rogue.token.uuid]);
        const figurine = foundry.giveItem(rogue, source("Wondrous Figurine (Onyx Dog)"));
        await foundry.socket(SOCKET)({ action: "activate", itemUuid: figurine.uuid, activation: 0, userId: "player" });
        await settle();
        assert.deepEqual([made.length, made[1]?.plan?.creatures?.[0]?.name], [2, "Guard Dog"]);
    } finally {
        delete foundry.ability.live.startConjure;
    }
    await use(foundry.giveItem(rogue, source("Beetle Gel")));
    assert.match(foundry.messages.at(-1).content, /place Flash Beetle beside its user by hand/);
});

test("a fragment naming its creature without a link (Fossil Fragment (Petrified Wood)'s awakened tree): found by that name, with the fossils' construct and earth traits", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const [tree] = compileActivations(source("Fossil Fragment (Petrified Wood)"));
    assert.deepEqual([tree.plan.builtin, tree.plan.creatures[0].from, tree.plan.creatures[0].traits, tree.plan.lasts.value], ["conjure", { name: "Awakened Tree" }, ["minion", "construct", "earth"], 1]);
});

test("Doom Switch's Bragging Rights: its user's simple melee attack (Strength, simple proficiency) against AC on the ability module's card, PF2e's own Effects on the target by degree — Success or Better, Failure or Worse (its degree choice preset there); the temporary Hit Points for felling it plan.felled", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const [bragging] = compileActivations(source("Doom Switch"));
    const outcomes = bragging.plan.resolution.outcomes;
    assert.deepEqual([bragging.plan.ownCheck.choose, ...["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => outcomes[degree].nativeEffects[0].label)], [["melee"], "Effect: Bragging Rights (Success or Better)", "Effect: Bragging Rights (Success or Better)", "Effect: Bragging Rights (Failure or Worse)", "Effect: Bragging Rights (Failure or Worse)"]);
    // (Its temporary Hit Points for felling the target the card's since 2026-10-26: plan.felled, test/options-flow.test.js.)
    assert.deepEqual([bragging.plan.notes, bragging.plan.felled.temp], [undefined, { criticalSuccess: 2, success: 1 }]);
    const brawler = foundry.makeActor({ id: "poison-brawler", name: "Brawler", owners: ["player"] });
    foundry.place(brawler, 100, 4600);
    brawler.level = 3;
    brawler.system = { ...brawler.system, proficiencies: { attacks: { simple: { rank: 1 } } }, abilities: { str: { mod: 4 }, dex: { mod: 1 } } };
    const doom = foundry.giveItem(brawler, source("Doom Switch"));
    const count = foundry.messages.length;
    await foundry.socket(SOCKET)({ action: "activate", itemUuid: doom.uuid, activation: 0, userId: "player" });
    await settle();
    const card = foundry.messages.slice(count).find((message) => message.flags?.[MODULE_ID]?.card?.kind === "expose");
    // (Strength +4, trained in simple weapons at level 3: +9.)
    assert.deepEqual(card.flags[MODULE_ID].card.attackChoices, [{ kind: "melee", label: "Melee (simple weapon) +9", modifier: 9 }]);
    const before = foundry.posted.length;
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    await settle();
    const [attack] = foundry.posted.slice(before);
    assert.deepEqual([attack.plan.resolution.check.modifier, attack.plan.resolution.outcomes.failure.nativeEffects[0].uuid], [9, "Compendium.pf2e.equipment-effects.Item.PJUNqF2k9x8IiZhb"]);
});

test("only after its user's successful Feint (Glamorous Buckler's Dazzling Feint): Apply finds its user's latest Feint in the chat — a failure refused, a success Dazzles the target", async () => {
    const { compileActivations } = await import("../src/compiler/permanent.js");
    const [feint] = compileActivations(source("Glamorous Buckler"));
    assert.deepEqual([feint.plan.gate, feint.plan.notes, feint.plan.partial], [{ action: "feint" }, [], undefined]);
    const duelist = foundry.makeActor({ id: "poison-duelist", name: "Duelist", owners: ["player"] });
    foundry.place(duelist, 0, 4800);
    const buckler = foundry.giveItem(duelist, source("Glamorous Buckler"));
    const feintRoll = async (outcome) => {
        const roll = foundry.makeMessage({ flags: { pf2e: { context: { type: "skill-check", outcome, options: ["action:feint"] } } }, speaker: { actor: duelist.id }, actor: duelist, token: duelist.token.document });
        await foundry.call("createChatMessage", roll);
        await settle();
    };
    const useIt = async () => {
        const count = foundry.messages.length;
        await foundry.socket(SOCKET)({ action: "activate", itemUuid: buckler.uuid, activation: 0, userId: "player" });
        await settle();
        return foundry.messages.slice(count).find((message) => message.flags?.[MODULE_ID]?.card?.kind === "expose");
    };
    await feintRoll("failure");
    let card = await useIt();
    const errors = foundry.notifications.length;
    const before = foundry.posted.length;
    try {
        await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    } catch {
        // (The refusal's error: its notification is what's checked.)
    }
    await settle();
    assert.ok(foundry.notifications.slice(errors).some((text) => /Duelist's feint wasn't a success/.test(text)), foundry.notifications.slice(errors).join(" / "));
    assert.equal(foundry.posted.length, before, "nothing applied");
    await feintRoll("success");
    card = await useIt();
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, targets: [ogre.token.uuid], userId: "player" });
    await settle();
    const [posted] = foundry.posted.slice(before);
    assert.deepEqual(posted?.plan.resolution.outcomes.success.effects.map((effect) => effect.slug), ["dazzled"]);
});
