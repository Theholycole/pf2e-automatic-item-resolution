// The spell module's checkout beside this one, for the census tools: its folder name here, else its older one; null with neither.
// One checkout for every import; one there that fails to load is an error, not a census without its claims (suite review 12-20).
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const NAMES = ["pf2e-automatic-spell-resolution", "pf2e-automatic-resolution"];
export const spellCheckout = NAMES.map((name) => new URL(`../../${name}/`, import.meta.url)).find((url) => fs.existsSync(fileURLToPath(new URL("src/compiler/item-claims.js", url)))) ?? null;
export const spellImport = (file) => (spellCheckout ? import(new URL(file, spellCheckout).href) : Promise.resolve(null));
