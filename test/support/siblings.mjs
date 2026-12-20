// The spell module's tree next to this one, for tests that use its compiler or its claims. Its folder is named after its Foundry
// id (pf2e-automatic-resolution: how Foundry installs it) or after its repository (pf2e-automatic-spell-resolution: a plain clone).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const parent = new URL("../../../", import.meta.url);
export const spellRoot = ["pf2e-automatic-resolution", "pf2e-automatic-spell-resolution"]
    .map((name) => new URL(`${name}/`, parent))
    .find((url) => existsSync(fileURLToPath(new URL("module.json", url)))) ?? null;

export const spellModule = (file) =>
    spellRoot ? import(new URL(file, spellRoot).href) : Promise.reject(new Error("the spell module's tree isn't next to this one (pf2e-automatic-resolution or pf2e-automatic-spell-resolution)"));

// (An optional use: null only when the tree isn't there; a tree that's there but fails to load is an error, not an absence.)
export const optionalSpellModule = (file) => (spellRoot ? import(new URL(file, spellRoot).href) : Promise.resolve(null));
