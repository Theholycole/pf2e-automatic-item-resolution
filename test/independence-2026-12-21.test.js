// Independence 12-21: this module loads, compiles and plays without PF2e Automatic Ability Resolution. Its readers come from the active
// ability module when it's compatible (src/ability-readers.js), else from the vendored copy (src/vendor/ability, tools/vendor-ability.mjs);
// nothing it does needs the ability module's cards in silence.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ABILITY = path.resolve(ROOT, "../pf2e-automatic-ability-resolution");
const ABILITY_ID = "pf2e-automatic-ability-resolution";
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
const runtime = [...walk(path.join(ROOT, "scripts")), ...walk(path.join(ROOT, "src"))].filter((file) => file.endsWith(".js"));

test("the manifest: core required, the ability module only recommended", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "module.json"), "utf8"));
    const requires = manifest.relationships.requires.map((entry) => entry.id);
    const recommends = manifest.relationships.recommends.map((entry) => entry.id);
    assert.ok(requires.includes("pf2e-resolution-core"));
    assert.ok(!requires.includes(ABILITY_ID));
    assert.ok(recommends.includes(ABILITY_ID));
});

test("no runtime file reaches into the ability module's files except the readers' guarded import", () => {
    const outside = runtime.filter((file) => !file.includes(`${path.sep}vendor${path.sep}`) && file !== path.join(ROOT, "src/ability-readers.js"))
        .filter((file) => /from\s*["'][^"']*pf2e-automatic-ability-resolution\//.test(fs.readFileSync(file, "utf8")));
    assert.deepEqual(outside.map((file) => path.relative(ROOT, file)), []);
});

test("the vendored copy is pure (no Foundry globals) and imports only itself and the core", () => {
    for (const file of walk(path.join(ROOT, "src/vendor/ability")).filter((name) => name.endsWith(".js"))) {
        const text = fs.readFileSync(file, "utf8");
        assert.doesNotMatch(text, /\b(?:game|canvas|Hooks|ui|ChatMessage|fromUuid)\s*[.(]/, path.relative(ROOT, file));
        for (const [, spec] of text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](\.[^"']+)["']/gm)) {
            const target = path.resolve(path.dirname(file), spec);
            assert.ok(target.startsWith(path.join(ROOT, "src/vendor/ability")) || target.startsWith(path.resolve(ROOT, "../pf2e-resolution-core")), `${path.relative(ROOT, file)} → ${spec}`);
            assert.ok(fs.existsSync(target), `${path.relative(ROOT, file)} → ${spec} exists`);
        }
    }
});

test("the vendored copy is exactly the ability release VENDOR.json names", { skip: !fs.existsSync(path.join(ABILITY, ".git")) && "no ability checkout beside this one" }, () => {
    const vendor = JSON.parse(fs.readFileSync(path.join(ROOT, "src/vendor/ability/VENDOR.json"), "utf8"));
    const out = execFileSync(process.execPath, [path.join(ROOT, "tools/vendor-ability.mjs"), ABILITY, "--ref", vendor.commit, "--check"], { encoding: "utf8" });
    assert.match(out, /^matches /);
});

test("outside a browser the vendored readers are used; versions compare by number", async () => {
    const readers = await import("../src/ability-readers.js");
    assert.equal(readers.READERS, "vendored");
    assert.equal(typeof readers.compileAbility, "function");
    assert.ok(readers.BASIC_ACTIONS.includes("trip"));
    assert.equal(readers.newerOrSame("0.10.0", "0.10.0"), true);
    assert.equal(readers.newerOrSame("0.10.2", "0.10.0"), true);
    assert.equal(readers.newerOrSame("0.9.12", "0.10.0"), false);
    assert.equal(readers.newerOrSame("1.0.0", "0.10.0"), true);
});

test("in a browser page: the active, compatible ability module's own files; an old or absent one, the vendored copy", async () => {
    const source = fs.readFileSync(path.join(ROOT, "src/ability-readers.js"), "utf8");
    // (Evaluated afresh each time, as a page load is: a data: URL can't import relatives, so its imports are made absolute.)
    const absolute = source.replace("new URL(`../../${ABILITY_MODULE}/`, import.meta.url)", "new URL(globalThis.__abilityBase)")
        .replace("import(`./vendor/ability/${path}`)", "import(new URL(`vendor/ability/${path}`, globalThis.__itemSrc).href)");
    const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
    globalThis.__itemSrc = `file://${path.join(ROOT, "src")}/`;
    globalThis.__abilityBase = `file://${ABILITY}/`;
    const load = async ({ script, version }) => {
        globalThis.window = {};
        globalThis.document = { querySelector: (selector) => (script && selector.includes(ABILITY_ID) ? {} : null) };
        globalThis.fetch = async () => ({ json: async () => ({ id: ABILITY_ID, version }) });
        return import(`data:text/javascript,${encodeURIComponent(absolute)}%2F%2F${Math.random()}`);
    };
    try {
        assert.equal((await load({ script: false, version: "0.10.0" })).READERS, "vendored");
        assert.equal((await load({ script: true, version: "0.9.8" })).READERS, "vendored");
        if (fs.existsSync(path.join(ABILITY, "src/compiler/index.js"))) {
            const used = await load({ script: true, version: "0.10.0" });
            assert.equal(used.READERS, "ability");
            const theirs = await import(`file://${ABILITY}/src/compiler/index.js`);
            assert.equal(used.compileAbility, theirs.compileAbility, "the very module the ability module loads");
        }
        // (A newer ability module missing one reader, one with a reader of the wrong kind, or one that throws on load: the whole vendored
        // set. Each in its own folder of plain stand-alone modules, so no URL is loaded twice.)
        const fine = {
            "src/compiler/index.js": "export const compileAbility = () => null, compileBasicActions = () => ({}), BASIC_ACTIONS = [];",
            "src/compiler/inline.js": "export const inlineTags = () => [], readableText = () => '', readConditions = () => [], readDuration = () => null, STAGE_CONDITIONS = [];",
            "src/compiler/checks.js": "export const readPenalties = () => [];",
            "src/compiler/afflictions.js": "export const readAffliction = () => null;",
            "src/compiler/gm-fallback.js": "export const CORE_PACKS = new Set();",
            "src/live/auras.js": "export const immunityEffect = () => ({}), isImmune = () => false;",
            "src/live/reflect.js": "export const reflectable = () => false;",
            "src/live/conjure.js": "export const pickable = () => true;"
        };
        const stubs = (changes) => {
            const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "aar-stub-"));
            for (const [file, text] of Object.entries({ ...fine, ...changes })) {
                fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
                fs.writeFileSync(path.join(dir, file), text);
            }
            return dir;
        };
        const cases = [
            [{}, "ability"],
            [{ "src/live/reflect.js": "export const somethingElse = 1;" }, "vendored"],
            [{ "src/compiler/gm-fallback.js": "export const CORE_PACKS = ['pf2e.pathfinder-bestiary'];" }, "vendored"],
            [{ "src/compiler/inline.js": fine["src/compiler/inline.js"].replace("STAGE_CONDITIONS = []", "STAGE_CONDITIONS = {}") }, "vendored"],
            [{ "src/live/conjure.js": "throw new Error('broken');" }, "vendored"]
        ];
        for (const [changes, expected] of cases) {
            const dir = stubs(changes);
            try {
                globalThis.__abilityBase = `file://${dir}/`;
                const loaded = await load({ script: true, version: "0.11.0" });
                assert.equal(loaded.READERS, expected, JSON.stringify(Object.keys(changes)));
                if (expected === "vendored") assert.ok(loaded.BASIC_ACTIONS.includes("trip"), "the real vendored set, not the stubs");
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }
    } finally {
        Object.assign(globalThis, saved);
        delete globalThis.__itemSrc;
        delete globalThis.__abilityBase;
    }
});

test("without the ability module: a trail goes to the GM to do by hand, not dropped", async () => {
    const { fakeFoundry } = await import("./support/fake-foundry.mjs");
    const foundry = await fakeFoundry();
    const saved = game.modules.get(ABILITY_ID);
    game.modules.delete(ABILITY_ID);
    try {
        const { setUpTrails } = await import("../scripts/trails.js");
        setUpTrails();
        const walker = foundry.makeActor({ id: "ind-walker", name: "Walker" });
        foundry.place(walker, 100, 52000);
        await walker.createEmbeddedDocuments("Item", [{ type: "effect", name: "Instinct Crown", flags: { "pf2e-automatic-item-resolution": { trail: { label: "Breach trail", lasts: { mode: "fixed", value: 1, unit: "minutes" } } } }, system: { context: {} } }]);
        const before = foundry.messages.length;
        for (const handler of foundry.hooks.get("moveToken") ?? []) handler(walker.token.document, { origin: { x: 100, y: 52000 }, destination: { x: 300, y: 52000, action: "walk" } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const note = foundry.messages.slice(before).find((message) => /Breach trail/.test(message.content ?? ""));
        assert.ok(note, "a GM note for the trail");
        assert.match(note.content, /difficult terrain by hand/);
        assert.ok(note.whisper?.length);
    } finally {
        game.modules.set(ABILITY_ID, saved);
    }
});
