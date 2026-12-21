// The ability module's readers this module compiles with (independence work, 2026-12-21).
//
// With a compatible PF2e Automatic Ability Resolution active, its own files are used: the same URLs it loads, so the browser
// reuses the modules it already has and loads no second compiler. Without it — not installed, not active, or older than
// MINIMUM — the copy in src/vendor/ability/ (tools/vendor-ability.mjs, VENDOR.json) is loaded instead, and only then.
//
// Foundry adds a <script type="module"> for each active module's esmodules and for no other, before any of them runs, so the
// page itself says whether the ability module is active while this file is evaluated (game doesn't exist yet). Its version
// is read from its module.json. Outside a browser (the tests) the vendored copy is used.

export const ABILITY_MODULE = "pf2e-automatic-ability-resolution";
// The ability release the vendored copy was taken from (VENDOR.json): an active ability module at least this new is used.
export const MINIMUM = "0.10.0";

const abilityBase = new URL(`../../${ABILITY_MODULE}/`, import.meta.url);

export function newerOrSame(version, minimum) {
    const parts = (text) => String(text ?? "").split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
    const [a, b] = [parts(version), parts(minimum)];
    for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index];
    return true;
}

async function abilityUsable() {
    try {
        if (typeof window === "undefined" || typeof document?.querySelector !== "function" || typeof fetch !== "function") return false;
        if (!document.querySelector(`script[src*="modules/${ABILITY_MODULE}/"]`)) return false;
        const manifest = await (await fetch(new URL("module.json", abilityBase))).json();
        return manifest?.id === ABILITY_MODULE && newerOrSame(manifest.version, MINIMUM);
    } catch {
        return false;
    }
}

const PATHS = [
    "src/compiler/index.js",
    "src/compiler/inline.js",
    "src/compiler/checks.js",
    "src/compiler/afflictions.js",
    "src/compiler/gm-fallback.js",
    "src/live/auras.js",
    "src/live/reflect.js",
    "src/live/conjure.js"
];
// What this module uses of each file, and of what kind: the active ability module's files are taken only when all of them are there.
const NEEDS = [
    { compileAbility: "function", compileBasicActions: "function", BASIC_ACTIONS: "array" },
    { inlineTags: "function", readableText: "function", readConditions: "function", readDuration: "function", STAGE_CONDITIONS: "array" },
    { readPenalties: "function" },
    { readAffliction: "function" },
    { CORE_PACKS: "set" },
    { immunityEffect: "function", isImmune: "function" },
    { reflectable: "function" },
    { pickable: "function" }
];
const fits = (modules) => modules.every((module, index) => Object.entries(NEEDS[index]).every(([name, kind]) =>
    (kind === "array" ? Array.isArray(module?.[name]) : kind === "set" ? typeof module?.[name]?.has === "function" : typeof module?.[name] === kind)));

const vendored = () => Promise.all(PATHS.map((path) => import(`./vendor/ability/${path}`)));
// (Astra's review 12-21: a newer ability module that renamed, dropped or broke any of them — the whole set from the vendored copy, never a mix.)
async function fromAbilityModule() {
    try {
        const modules = await Promise.all(PATHS.map((path) => import(new URL(path, abilityBase).href)));
        if (fits(modules)) return modules;
        console.warn(`pf2e-automatic-item-resolution | The active ability module's readers don't match what this module uses: its own copy is used.`);
    } catch (error) {
        console.warn(`pf2e-automatic-item-resolution | The active ability module's readers couldn't be loaded: this module's own copy is used.`, error);
    }
    return null;
}

const theirs = (await abilityUsable()) ? await fromAbilityModule() : null;
/** Which readers are in use: "ability" (the active ability module's own files) or "vendored". */
export const READERS = theirs ? "ability" : "vendored";
const [index, inline, checks, afflictions, gmFallback, auras, reflect, conjure] = theirs ?? (await vendored());

export const { compileAbility, compileBasicActions, BASIC_ACTIONS } = index;
export const { inlineTags, readableText, readConditions, readDuration, STAGE_CONDITIONS } = inline;
export const { readPenalties } = checks;
export const { readAffliction } = afflictions;
export const { CORE_PACKS } = gmFallback;
export const { immunityEffect, isImmune } = auras;
export const { reflectable } = reflect;
export const { pickable } = conjure;
