// 2026-12-20, Astra's full Item review spec 9: Lucky Rabbit's Foot rerolls the failed save it was used for, bound when its card was
// posted — not a later roll made before Apply.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readDocuments } from "../../pf2e-automatic-ability-resolution/tools/leveldb.mjs";
import { fakeFoundry, settle } from "./support/fake-foundry.mjs";

const SOCKET = "module.pf2e-automatic-item-resolution";
const PACKS = `${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs`;
const equipment = readDocuments(path.join(PACKS, "equipment")).filter((doc) => doc.collection === "items");
const source = (name) => equipment.find((doc) => doc.name === name);

test("Lucky Rabbit's Foot: the failed Reflex save before its card is rerolled, not a later one", async () => {
    const foundry = await fakeFoundry();
    const hero = foundry.makeActor({ id: "foot-hero", name: "Hero", owners: ["player"] });
    foundry.place(hero, 0, 12000);
    const roll = (outcome) => foundry.makeMessage({ flags: { pf2e: { context: { type: "saving-throw", outcome, domains: ["reflex"] } } }, speaker: { actor: hero.id }, actor: hero });
    const failed = roll("failure");
    const item = foundry.giveItem(hero, source("Lucky Rabbit's Foot"));
    const message = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: item.uuid, sourceId: item.toObject()._stats.compendiumSource, type: item.type } } }, speaker: { actor: hero.id }, actor: hero, token: hero.token.document });
    await foundry.call("createChatMessage", message);
    await settle();
    const card = foundry.messages[foundry.messages.indexOf(message) + 1];
    roll("failure");
    await foundry.socket(SOCKET)({ action: "apply", messageId: card.id, userId: "player" });
    await settle();
    assert.deepEqual(foundry.rerolls.map((entry) => entry.message.id), [failed.id]);
});
