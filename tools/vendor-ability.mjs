#!/usr/bin/env node
// Copies the pure parts of PF2e Automatic Ability Resolution that this module compiles with into src/vendor/ability/,
// so this module loads and compiles without the ability module installed (independence work, 2026-12-21).
//
// What is copied: every file reachable by relative import from ROOTS inside the ability repository (its compiler and
// four pure live helpers). Nothing that touches Foundry is in that set: the test vendor-ability.test.js checks it.
// The only change to a copied file: an import that leaves the ability repository (pf2e-resolution-core) is rewritten
// to reach the same sibling module from the new place. VENDOR.json records the ability commit and each file's hash.
//
//   node tools/vendor-ability.mjs [path-to-ability-repo] [--ref <git ref>] [--check]
//
// --ref reads the files from that commit (git show) instead of the working tree. --check writes nothing and exits 1
// when the vendored copy differs from what the tool would write.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ITEM = path.resolve(HERE, "..");
const OUT = path.join(ITEM, "src/vendor/ability");
export const ROOTS = [
    "src/compiler/index.js",
    "src/compiler/inline.js",
    "src/compiler/checks.js",
    "src/compiler/afflictions.js",
    "src/compiler/gm-fallback.js",
    "src/live/auras.js",
    "src/live/reflect.js",
    "src/live/conjure.js"
];
const IMPORT = /((?:import|export)\s[^;]*?from\s*|import\(\s*)(["'])([^"']+)\2/g;

export function vendorFiles(abilityRepo, ref = null) {
    const read = (rel) => (ref
        ? execFileSync("git", ["-C", abilityRepo, "show", `${ref}:${rel}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
        : fs.readFileSync(path.join(abilityRepo, rel), "utf8"));
    const files = new Map();
    const walk = (rel) => {
        if (files.has(rel)) return;
        const text = read(rel);
        files.set(rel, text);
        for (const match of text.matchAll(IMPORT)) {
            const spec = match[3];
            if (!spec.startsWith(".")) continue;
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
            if (!target.startsWith("..")) walk(target);
        }
    };
    ROOTS.forEach(walk);
    const out = new Map();
    for (const [rel, text] of files) {
        // The same sibling module from src/vendor/ability/<rel> in this repository: three folders deeper than in the ability repository.
        const rewritten = text.replace(IMPORT, (all, head, quote, spec) => {
            if (!spec.startsWith(".")) return all;
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
            if (!target.startsWith("..")) return all;
            const fromNew = path.posix.join("src/vendor/ability", path.posix.dirname(rel));
            return `${head}${quote}${path.posix.relative(fromNew, target)}${quote}`;
        });
        out.set(rel, rewritten);
    }
    return out;
}

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

export function manifestFor(files, commit) {
    return { source: "pf2e-automatic-ability-resolution", commit, roots: ROOTS, files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([rel, text]) => [rel, sha(text)])) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const check = args.includes("--check");
    const refAt = args.indexOf("--ref");
    const ref = refAt >= 0 ? args[refAt + 1] : null;
    const repo = path.resolve(args.find((arg, index) => !arg.startsWith("--") && index !== refAt + 1) ?? path.join(ITEM, "../pf2e-automatic-ability-resolution"));
    const commit = execFileSync("git", ["-C", repo, "rev-parse", ref ?? "HEAD"], { encoding: "utf8" }).trim();
    const files = vendorFiles(repo, ref);
    const manifest = manifestFor(files, commit);
    if (check) {
        const differ = [...files].filter(([rel, text]) => !fs.existsSync(path.join(OUT, rel)) || fs.readFileSync(path.join(OUT, rel), "utf8") !== text).map(([rel]) => rel);
        console.log(differ.length ? `differs: ${differ.join(", ")}` : `matches ${commit}`);
        process.exit(differ.length ? 1 : 0);
    }
    fs.rmSync(OUT, { recursive: true, force: true });
    for (const [rel, text] of files) {
        fs.mkdirSync(path.dirname(path.join(OUT, rel)), { recursive: true });
        fs.writeFileSync(path.join(OUT, rel), text);
    }
    fs.writeFileSync(path.join(OUT, "VENDOR.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.copyFileSync(path.join(repo, "LICENSE"), path.join(OUT, "LICENSE"));
    console.log(`${files.size} files from ${commit}`);
}
