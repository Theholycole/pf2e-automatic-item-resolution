# Testing

`npm test` runs every test file in test/.

## Sibling modules
Some tests use the other modules' code from folders next to this one:
- pf2e-resolution-core
- pf2e-automatic-ability-resolution
- the spell module, as pf2e-automatic-resolution (its Foundry id) or pf2e-automatic-spell-resolution (a plain clone); test/support/siblings.mjs finds either.

A test that needs the spell module fails clearly when it's missing. The claims tests run without it, but a spell module that's present and fails to load is an error, not an absence.

## Installed packs
Some tests read installed PF2e and third-party packs, read-only.
- **The data root.** test/support/foundry-data.mjs says where to find them. Set `FOUNDRY_DATA` to a Foundry Data folder for an explicit compatibility run (for example, to check another Alchemists+ version); then any content a test asks for must be installed, or that test fails. Without it, the isolated test install at ~/foundry-feat-test/Data is used, and missing content shows as a skip. The data folder, the PF2e version and the module versions it used are printed.
- **Migration.** Files are being moved to the resolver one at a time; b5-areas is the first. Others still read ~/.local/share/FoundryVTT/Data directly.
- **Regression cases.** Routine regression cases use small inputs written in the tests (test/vial-grades.test.js: both Alchemists+ vial layouts, the Bomber copy, and an unrelated feat's alteration). They need no install. Commercial packs are never copied into this repo.

## Spell module tests
The spell module's own suite needs its .cache fixture data (PF2e 8.5 and 8.6.1, plus third-party packs). See its docs.
