// (2026-12-20, Astra's batch-5 review, standards 3: the socket's placed area read on its own.)
import test from "node:test";
import assert from "node:assert/strict";
import { zoneSpotOf } from "../src/live/zone-spot.js";

test("a placed area from the socket: kept as sent; malformed, null", () => {
    const shapes = [{ type: "circle", x: 900, y: 900, radius: 100 }];
    assert.deepEqual(zoneSpotOf({ sceneId: "s", shapes, levels: [1], elevation: { bottom: 0, top: "x" } }), { sceneId: "s", shapes, levels: ["1"], elevation: { bottom: 0 } });
    for (const bad of [null, "s", { sceneId: 1, shapes }, { sceneId: "s", shapes: [] }, { sceneId: "s", shapes: [null] }, { sceneId: "s", shapes: [[1]] }, { sceneId: "s", shapes: Array(9).fill({}) }]) assert.equal(zoneSpotOf(bad), null);
});
