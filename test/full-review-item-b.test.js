// 2026-12-20, Astra's full Item review B/C: splash and reach measured on the token's own scene and Level (not the viewed canvas), hidden
// creatures only when asked for and marked, and an expired readied Strike ignored.
import assert from "node:assert/strict";
import test from "node:test";

const creature = (name) => ({ name, uuid: `Actor.${name}`, isOfType: (type) => type === "creature" });
const tok = (name, x, extra = {}) => ({ uuid: `Scene.s.Token.${name}`, name, x, y: 0, width: 1, height: 1, elevation: 0, hidden: false, actor: creature(name), ...extra });
const { creaturesNear } = await import("../scripts/foundry.js");
// (The suites share one process: the viewed canvas swapped for these tests only.)
const viewingAnother = (work) => () => {
    const prior = globalThis.canvas;
    globalThis.canvas = { ready: true, scene: { id: "other" }, grid: { size: 100 }, dimensions: { distance: 5 }, tokens: { placeables: [] } };
    try { return work(); } finally { globalThis.canvas = prior; }
};

test("splash reads the token's own scene while the GM views another; another Level is out; hidden only on request, marked", viewingAnother(() => {
    const scene = { id: "s", grid: { size: 100, distance: 5 }, tokens: [] };
    const target = tok("Target", 0, { parent: scene, level: "A" });
    const same = tok("Same", 100, { parent: scene, level: "A" });
    const upstairs = tok("Upstairs", 100, { parent: scene, level: "B" });
    const lurker = tok("Lurker", 0, { parent: scene, level: "A", y: 100, hidden: true });
    const far = tok("Far", 1000, { parent: scene, level: "A" });
    scene.tokens.push(target, same, upstairs, lurker, far);
    assert.deepEqual(creaturesNear(target, 5).map((entry) => entry.name), ["Same"]);
    const all = creaturesNear(target, 5, { includeHidden: true });
    assert.deepEqual(all.map((entry) => [entry.name, Boolean(entry.hidden)]), [["Same", false], ["Lurker", true]]);
}));

test("height counts: a creature 20 feet up isn't within 5 feet", viewingAnother(() => {
    const scene = { id: "s", grid: { size: 100, distance: 5 }, tokens: [] };
    const target = tok("Target", 0, { parent: scene });
    const flier = tok("Flier", 0, { parent: scene, elevation: 20 });
    scene.tokens.push(target, flier);
    assert.deepEqual(creaturesNear(target, 5), []);
}));
