// Where tests that read installed PF2e and module packs find them. Set FOUNDRY_DATA to a Foundry Data folder (a versioned snapshot or the
// isolated test install) for an explicit compatibility run: then a pack a test asks for must be there, or the test fails. Without it,
// the isolated test install at ~/foundry-feat-test/Data, when present; a test whose content isn't installed says so and skips.
// (Being migrated file by file from the old fixed path; see docs/testing.md.)
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const HOME = process.env.HOME ?? "";
export const explicit = Boolean(process.env.FOUNDRY_DATA);
export const DATA = process.env.FOUNDRY_DATA ?? path.join(HOME, "foundry-feat-test", "Data");
export const PACKS = path.join(DATA, "systems", "pf2e", "packs");
export const MODULES = path.join(DATA, "modules");

const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
export const systemVersion = () => read(path.join(DATA, "systems", "pf2e", "system.json"))?.version ?? null;
export const moduleVersion = (id) => read(path.join(MODULES, id, "module.json"))?.version ?? null;

// (A test's installed content: present, or a visible skip — a failure when FOUNDRY_DATA asked for this install.)
export function needs(t, what, found) {
    if (found) return true;
    const why = `${what} isn't installed in ${DATA}`;
    if (explicit) throw new Error(`${why} (FOUNDRY_DATA was set, so this check is required)`);
    t.skip(why);
    return false;
}
