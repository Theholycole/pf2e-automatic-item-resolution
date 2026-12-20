// Volatile Vial's grades, from small inputs shaped like both Alchemists+ layouts: 1.0.1 keeps its four grade rules on the vial; 1.0.3 keeps
// them on Chemical Poliorcetica, the feat that grants it, as alterations of the owner's versatile vials (live play passes the owner's
// through ownerOf). Another feat's description alteration (Quickened Casting's, on spells) never stands in, in either order.
import test from "node:test";
import assert from "node:assert/strict";
import { ownerOf } from "../scripts/foundry.js";
import { compileActivations } from "../src/compiler/permanent.js";

const VIAL_TEXT = "<p><strong>Activate</strong> 1 Interact</p><hr /><p>The volatility of the vial is so destructive, it leaves hazardous fire at an area within 20 feet instead of the normal effects. Creatures that begin their turn in the area or that pass through its space take damage. The hazardous terrain lasts for 1 minute.</p>";
const BOMBER_TEXT = `${VIAL_TEXT}<p>As a bomber, you can also throw this vial as a bomb. If you do, it deals acid damage and acid splash damage, and you can't choose to deal cold, electricity, or fire damage.</p>`;
const grade = (predicate, text) => ({ key: "ItemAlteration", itemType: "weapon", mode: "add", predicate: ["item:slug:versatile-vial", ...predicate], property: "description", value: [{ text }] });
const GRADES = [
    grade([{ lte: ["item:level", 3] }], "The hazardous terrain deals @Damage[2[fire]] damage in a single 5-foot space."),
    grade([{ lte: ["item:level", 11] }, { gte: ["item:level", 4] }], "The hazardous terrain deals @Damage[4[fire]] damage in a single 5-foot space."),
    grade([{ lte: ["item:level", 17] }, { gte: ["item:level", 12] }], "The hazardous terrain deals @Damage[8[fire]] damage and you can target a @Template[type:burst|distance:5] instead of a 5-foot space with your hazardous terrain."),
    grade([{ gte: ["item:level", 18] }], "The hazardous terrain deals @Damage[12[fire]] damage and you can target a @Template[type:burst|distance:10], a @Template[type:burst|distance:5], or a 5-foot space with your hazardous terrain.")
];
// (1.0.3's fifth, for a bomber's field vials: not a grade.)
const FIELD = { key: "ItemAlteration", itemType: "weapon", mode: "override", predicate: ["bomber-field-vials", "item:slug:versatile-vial"], property: "description", value: [{ text: "Field vials." }] };
const QUICKENED = { itemType: "spell", key: "ItemAlteration", mode: "add", predicate: ["spellshape:quickened-casting", { or: ["item:cast:actions:1", "item:cast:actions:2", "item:cast:actions:3"] }], property: "description", value: [{ text: "PF2E.SpecificRule.Spellshape.QuickenedCasting" }] };
const vial = (name, text, rules, level, group = null) => ({ name, type: "weapon", system: { slug: "versatile-vial", level: { value: level }, group, traits: { value: ["alchemical", "consumable", "infused"] }, description: { value: text }, rules } });
const owner = (level, ...feats) => ownerOf({ level, system: { abilities: {} }, itemTypes: { feat: [] }, items: feats.map((rules) => ({ system: { rules } })) });
const read = (item) => {
    const plan = compileActivations(item, {})[0]?.plan;
    if (!plan) return "none";
    if (plan.noteOnly) return "note";
    return plan.builtin === "ways" ? `ways:${plan.ways.map((way) => `${way.plan.zone.area.type}${way.plan.zone.area.value}`).join(",")}:${plan.ways[0].plan.zone.hazard.formulas[0]}` : `zone:${plan.zone.area.type}${plan.zone.area.value}:${plan.zone.hazard.formulas[0]}`;
};
const EXPECTED = { 3: "zone:square5:2[fire]", 4: "zone:square5:4[fire]", 11: "zone:square5:4[fire]", 12: "ways:square5,burst5:8[fire]", 17: "ways:square5,burst5:8[fire]", 18: "ways:square5,burst5,burst10:12[fire]" };

test("1.0.1 layout: the vial's own grades, with or without an unrelated feat before or after", () => {
    for (const [level, expected] of Object.entries(EXPECTED)) {
        const own = vial("Volatile Vial", VIAL_TEXT, GRADES, Number(level));
        for (const feats of [[], [QUICKENED]]) assert.equal(read({ ...own, ...owner(Number(level), ...feats.map((rule) => [rule])) }), expected, `${level}`);
    }
});

test("1.0.3 layout: the owner's Chemical Poliorcetica grades, in either order beside Quickened Casting", () => {
    for (const [level, expected] of Object.entries(EXPECTED)) {
        const bare = vial("Volatile Vial", VIAL_TEXT, [], Number(level));
        assert.equal(read({ ...bare, ...owner(Number(level), [...GRADES, FIELD]) }), expected, `${level} alone`);
        assert.equal(read({ ...bare, ...owner(Number(level), [...GRADES, FIELD], [QUICKENED]) }), expected, `${level} feat first`);
        assert.equal(read({ ...bare, ...owner(Number(level), [QUICKENED], [...GRADES, FIELD]) }), expected, `${level} feat last`);
    }
});

test("no grade anywhere (no owner, or only another feat's alteration): the vial is a note, never a guessed number", () => {
    const bare = vial("Volatile Vial", VIAL_TEXT, [], 5);
    assert.equal(read(bare), "note");
    assert.equal(read({ ...bare, ...owner(5, [QUICKENED]) }), "note");
    // (An owner's rule for another item's slug doesn't count.)
    const elsewhere = GRADES.map((rule) => ({ ...rule, predicate: rule.predicate.map((term) => (term === "item:slug:versatile-vial" ? "item:slug:other-vial" : term)) }));
    assert.equal(read({ ...bare, ...owner(5, elsewhere) }), "note");
});

test("1.0.3's Volatile Vial (Bomber): a bomb whose Activate leaves the same hazardous fire, with a line for throwing it as a bomb", () => {
    for (const [level, expected] of Object.entries(EXPECTED)) {
        const bomber = { ...vial("Volatile Vial (Bomber)", BOMBER_TEXT, [], Number(level), "bomb"), ...owner(Number(level), [QUICKENED], [...GRADES, FIELD]) };
        assert.equal(read(bomber), expected, `${level}`);
    }
    const plan = compileActivations({ ...vial("Volatile Vial (Bomber)", BOMBER_TEXT, [], 1, "bomb"), ...owner(1, GRADES) }, {})[0].plan;
    assert.match(plan.zone.notes.at(-1), /Thrown as a bomb instead.*acid/);
    // (Another bomb keeps the bomb card alone.)
    assert.equal(compileActivations({ ...vial("Acid Flask", VIAL_TEXT, [], 1, "bomb") }, {}).length, 0);
});

test("ownerOf passes only alterations aimed at an item's slug", () => {
    const passed = owner(5, [{ key: "ActiveEffectLike" }, ...GRADES, FIELD], [QUICKENED]).ownerAlterations;
    assert.deepEqual(passed, [...GRADES, FIELD]);
});

// (2026-12-20, Foundry: a thrown vial was never used up.) Every way, and the single square, is used up once its area is placed.
test("a thrown vial's areas are marked to use one up when placed", () => {
    const low = compileActivations(vial("Volatile Vial", VIAL_TEXT, GRADES, 3), {})[0].plan;
    const high = compileActivations(vial("Volatile Vial", VIAL_TEXT, GRADES, 18), {})[0].plan;
    assert.equal(low.spendOnPlace, true);
    assert.deepEqual(high.ways.map((way) => way.plan.spendOnPlace), [true, true, true]);
});
