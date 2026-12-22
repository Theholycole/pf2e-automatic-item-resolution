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

test("only Core is required and activation does not suggest optional modules", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "module.json"), "utf8"));
    const requires = manifest.relationships.requires.map((entry) => entry.id);
    assert.deepEqual(requires, ["pf2e-resolution-core"]);
    assert.deepEqual(manifest.relationships.recommends ?? [], []);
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

test("readers: the vendored copy at load; at setup the active, compatible ability module's own files, else the vendored copy stays", async () => {
    // (A fresh instance of the readers each time, as each page load is.)
    const fresh = () => import(`../src/ability-readers.js?case=${Math.random()}`);
    const vendoredIndex = await import("../src/vendor/ability/src/compiler/index.js");
    {
        const readers = await fresh();
        assert.equal(readers.READERS, "vendored");
        assert.equal(readers.compileAbility, vendoredIndex.compileAbility, "in place before any hook runs");
        assert.equal(await readers.useAbilityReaders({ active: false, version: "0.10.0", base: `file://${ABILITY}/` }), "vendored");
        assert.equal(await readers.useAbilityReaders({ active: true, version: "0.9.8", base: `file://${ABILITY}/` }), "vendored");
        assert.equal(readers.compileAbility, vendoredIndex.compileAbility);
    }
    if (fs.existsSync(path.join(ABILITY, "src/compiler/index.js"))) {
        const readers = await fresh();
        assert.equal(await readers.useAbilityReaders({ active: true, version: "0.10.1", base: `file://${ABILITY}/` }), "ability");
        const theirs = await import(`file://${ABILITY}/src/compiler/index.js`);
        assert.equal(readers.compileAbility, theirs.compileAbility, "the very module the ability module loads");
        assert.equal(readers.READERS, "ability");
    }
    // (A newer ability module missing one reader, one with a reader of the wrong kind, or one that throws on load: the whole vendored
    // set stays. Each in its own folder of plain stand-alone modules, so no URL is loaded twice.)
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
    const cases = [
        [{}, "ability"],
        [{ "src/live/reflect.js": "export const somethingElse = 1;" }, "vendored"],
        [{ "src/compiler/gm-fallback.js": "export const CORE_PACKS = ['pf2e.pathfinder-bestiary'];" }, "vendored"],
        [{ "src/compiler/inline.js": fine["src/compiler/inline.js"].replace("STAGE_CONDITIONS = []", "STAGE_CONDITIONS = {}") }, "vendored"],
        [{ "src/live/conjure.js": "throw new Error('broken');" }, "vendored"]
    ];
    const warn = console.warn;
    console.warn = () => {};
    try {
        for (const [changes, expected] of cases) {
            const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "aar-stub-"));
            try {
                for (const [file, text] of Object.entries({ ...fine, ...changes })) {
                    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
                    fs.writeFileSync(path.join(dir, file), text);
                }
                const readers = await fresh();
                assert.equal(await readers.useAbilityReaders({ active: true, version: "0.11.0", base: `file://${dir}/` }), expected, JSON.stringify(Object.keys(changes)));
                if (expected === "vendored") assert.ok(readers.BASIC_ACTIONS.includes("trip"), "the real vendored set, not the stubs");
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }
    } finally {
        console.warn = warn;
    }
});

test("no runtime file waits at load (a top-level await would let Foundry's init run before this module's hooks are registered)", () => {
    const files = [...walk(path.join(ROOT, "scripts")), ...walk(path.join(ROOT, "src"))].filter((file) => file.endsWith(".js") && !file.includes(`${path.sep}vendor${path.sep}`));
    const waiting = files.filter((file) => /^(?:export[ \t]+)?(?:(?:const|let|var)[ \t][^\n=]*=[ \t]*)?\(?await\b/m.test(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "")));
    assert.deepEqual(waiting.map((file) => path.relative(ROOT, file)), []);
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
