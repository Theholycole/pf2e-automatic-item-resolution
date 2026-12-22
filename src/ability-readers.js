// The ability module's readers this module compiles with (independence work, 2026-12-21).
//
// This module ships a copy of them in src/vendor/ability/ (tools/vendor-ability.mjs, VENDOR.json), imported here statically so
// everything is in place before Foundry's "init". At "setup" (scripts/main.js), when a compatible PF2e Automatic Ability
// Resolution is active, useAbilityReaders() swaps in that module's own files: the same URLs it loads, so the browser reuses the
// modules it already has. ES module bindings are live, so every file importing from here sees the swap.
//
// (Re-review 12-22: no top-level await here. Foundry starts the game on DOMContentLoaded, which doesn't wait for a module's
// top-level await, so a fetch or dynamic import here could hold this module's hooks past "init" on a slow server.)

import * as vIndex from "./vendor/ability/src/compiler/index.js";
import * as vInline from "./vendor/ability/src/compiler/inline.js";
import * as vChecks from "./vendor/ability/src/compiler/checks.js";
import * as vAfflictions from "./vendor/ability/src/compiler/afflictions.js";
import * as vGmFallback from "./vendor/ability/src/compiler/gm-fallback.js";
import * as vAuras from "./vendor/ability/src/live/auras.js";
import * as vReflect from "./vendor/ability/src/live/reflect.js";
import * as vConjure from "./vendor/ability/src/live/conjure.js";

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

// (Astra's review 12-21: a newer ability module that renamed, dropped or broke any of them — the whole set stays the vendored copy, never a mix.)
async function fromAbilityModule(base) {
    try {
        const modules = await Promise.all(PATHS.map((path) => import(new URL(path, base).href)));
        if (fits(modules)) return modules;
        console.warn(`pf2e-automatic-item-resolution | The active ability module's readers don't match what this module uses: its own copy is used.`);
    } catch (error) {
        console.warn(`pf2e-automatic-item-resolution | The active ability module's readers couldn't be loaded: this module's own copy is used.`, error);
    }
    return null;
}

/** Which readers are in use: "ability" (the active ability module's own files) or "vendored". */
export let READERS = "vendored";
export let compileAbility, compileBasicActions, BASIC_ACTIONS;
export let inlineTags, readableText, readConditions, readDuration, STAGE_CONDITIONS;
export let readPenalties, readAffliction, CORE_PACKS, immunityEffect, isImmune, reflectable, pickable;

function adopt([index, inline, checks, afflictions, gmFallback, auras, reflect, conjure]) {
    ({ compileAbility, compileBasicActions, BASIC_ACTIONS } = index);
    ({ inlineTags, readableText, readConditions, readDuration, STAGE_CONDITIONS } = inline);
    ({ readPenalties } = checks);
    ({ readAffliction } = afflictions);
    ({ CORE_PACKS } = gmFallback);
    ({ immunityEffect, isImmune } = auras);
    ({ reflectable } = reflect);
    ({ pickable } = conjure);
}
adopt([vIndex, vInline, vChecks, vAfflictions, vGmFallback, vAuras, vReflect, vConjure]);

/**
 * At "setup": the active ability module's own readers when it is active and at least MINIMUM, else the vendored copy stays.
 * @param {{ active?: boolean, version?: string, base?: string|URL }} ability  game.modules.get(ABILITY_MODULE)'s active and version.
 * @returns {Promise<"ability"|"vendored">}
 */
export async function useAbilityReaders({ active = false, version = null, base = abilityBase } = {}) {
    if (READERS === "ability" || !active || !newerOrSame(version, MINIMUM)) return READERS;
    const modules = await fromAbilityModule(base);
    if (modules) {
        adopt(modules);
        READERS = "ability";
    }
    return READERS;
}
