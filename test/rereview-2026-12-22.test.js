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
