// Suite review 12-20: the items left without a card. Ebon Marionette's and Follypops' saves come from their user's own doing ("whenever you
// issue a command", "each time you unleash magic"), so they get their cards; the rest — a save something else sets off — get a line to the
// GMs saying so (scripts/live.js), never silence.

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readDocuments } from "../../pf2e-automatic-ability-resolution/tools/leveldb.mjs";
import { compileItem, spellIndex } from "../src/compiler/index.js";
import { compileActivations } from "../src/compiler/permanent.js";
import { routeOf } from "../src/live/route.js";
import { manualNote } from "../src/live/poison-card.js";

const PACKS = `${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs`;
const documents = (pack) => readDocuments(path.join(PACKS, pack)).filter((doc) => doc.collection === "items");
const equipment = documents("equipment");
const options = { spells: spellIndex(documents("spells")) };
const plain = (html) => String(html ?? "").replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const item = (name) => {
    const doc = equipment.find((entry) => entry.name === name);
    return { ...doc, ownerLevel: Number(doc.system.level?.value) || 1 };
};

test("Ebon Marionette's command and Follypops' magic: their cards, read with their own text", () => {
    const [marionette] = compileActivations(item("Ebon Marionette"), options);
    assert.equal(routeOf(marionette.plan, plain(marionette.activation.html)), "save");
    const follypops = item("Follypops");
    assert.equal(routeOf(compileItem(follypops, options), plain(follypops.system.description.value)), "later");
});

test("a save something else sets off: no card, a line to the GMs naming when and what to roll", () => {
    for (const [name, when, roll] of [["Apotropaic Fulu", "passes through", "Fortitude DC 17"], ["Dr. Ushernacht's Astonishing Ink (Minor)", "Anyone reading", "Will DC 18"], ["Animal Pheromones (Lesser)", "ends its turn", "Will DC 19"], ["Anathema Fulu", "starts its turn", "Fortitude DC 30"]]) {
        const doc = item(name), text = plain(doc.system.description.value), plan = compileItem(doc, options);
        assert.equal(routeOf(plan, text), null, name);
        const note = manualNote(plan, text);
        assert.ok(note.includes(when) && note.includes(roll) && !note.includes("@Check"), `${name}: ${note}`);
    }
    assert.equal(manualNote({ resolution: { kind: "effect" } }, "A plain line."), "isn't played by a card — play it from its text.");
});

test("used live: the GMs get the line, whispered; no card", async () => {
    const { fakeFoundry, settle } = await import("./support/fake-foundry.mjs");
    const foundry = await fakeFoundry();
    const user = foundry.makeActor({ id: "unrouted-user", name: "Mei", owners: ["player"] });
    foundry.place(user, 0, 4000);
    const fulu = foundry.giveItem(user, equipment.find((entry) => entry.name === "Apotropaic Fulu"));
    const data = fulu.toObject();
    const message = foundry.makeMessage({ flags: { pf2e: { origin: { uuid: fulu.uuid, sourceId: data._stats.compendiumSource, type: "consumable" } } }, rolls: [], speaker: { actor: user.id }, actor: user, token: user.token.document });
    await foundry.call("createChatMessage", message);
    await settle();
    const after = foundry.messages[foundry.messages.indexOf(message) + 1];
    assert.ok(after, "a line posted");
    assert.equal(after.flags?.["pf2e-automatic-item-resolution"]?.card, undefined, "not a card");
    assert.ok((after.whisper ?? []).length > 0 && after.content.includes("passes through") && after.content.includes("Fortitude DC 17"), after.content);
});

test("Follypops' later card: open for its hour, up to three uses", async () => {
    const { timesOf, afterExposure, createExposureCard, repeatsLater } = await import("../src/live/poison-card.js");
    const text = plain(item("Follypops").system.description.value);
    assert.deepEqual([timesOf(text), repeatsLater(text)], [3, true]);
    let state = createExposureCard({ plan: { resolution: {} }, item: {}, user: { name: "Mei" }, later: true, repeat: true, until: 3600, maxUses: 3 });
    for (const expected of ["open", "open", "applied"]) {
        state = afterExposure(state, [], 10);
        assert.equal(state.status, expected);
    }
    assert.equal(afterExposure(createExposureCard({ plan: { resolution: {} }, item: {}, user: {}, later: true, repeat: true, until: 3600, maxUses: 3 }), [], 4000).status, "applied", "its hour up");
});
