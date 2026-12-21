// Injury poisons on a weapon (PF2e leaves it to the table). Using the poison
// posts a card: which piercing or slashing weapon to coat. Apply puts an Effect
// on the user that marks the weapon. That weapon's next Strike that hits exposes
// the target (the poison's save card, the ability module's); a critical miss
// spends it; a miss keeps it ("expend it as normal for an injury poison by
// either hitting a target or critically failing an attack roll"). Pure.

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export const MODULE_KEY = "poison";

// An injury poison's plan: a save against a fixed DC on the creature a Strike hits (the ability compiler's reading).
// (Not a drug with the injury trait, Zerk: that one is injected into a creature, an exposure.)
export const isInjuryPoison = (plan) => plan?.item?.delivery === "injury" && plan.item.category !== "drug" && plan?.resolution?.kind === "save" && plan.trigger?.event === "strike" && plan.resolution.check?.against?.dc === "fixed";

// The weapons a poison can coat: piercing or slashing (or versatile P or S), held ones first.
export function poisonableWeapons(weapons) {
    const deals = (weapon) => {
        const type = weapon?.system?.damage?.damageType;
        const traits = weapon?.system?.traits?.value ?? [];
        return ["piercing", "slashing"].includes(type) || traits.includes("versatile-p") || traits.includes("versatile-s");
    };
    return (weapons ?? [])
        .filter(deals)
        .map((weapon) => ({ id: weapon.id ?? weapon._id, name: weapon.name, held: weapon.system?.equipped?.carryType === "held" }))
        .sort((a, b) => Number(b.held) - Number(a.held));
}

// Any of them, held ones first: what a weapon's own poison or a talisman's coats (src/compiler/hit-delivery.js), whatever its damage.
export function coatableWeapons(weapons) {
    return (weapons ?? []).map((weapon) => ({ id: weapon.id ?? weapon._id, name: weapon.name, held: weapon.system?.equipped?.carryType === "held" })).sort((a, b) => Number(b.held) - Number(a.held));
}

export function createPoisonCard({ plan, item, user, weapons }) {
    return { kind: "poison", status: "open", plan, item, user, weapons, weapon: weapons.length ? 0 : null, results: [] };
}

// "DC 18 Fortitude save", from the poison's plan.
export function saveText(plan) {
    const check = plan?.resolution?.check ?? {};
    // (No roll: what it does, "2d6 fire damage", "grabbed", outright.)
    if (check.roll === "automatic") return `no save: ${outrightText(plan)}`;
    // (A check with the item's own modifier: "Athletics +13 against the target's Fortitude DC", "attack +14 against AC".)
    if (check.roll === "skill") {
        const words = (name) => (name === "ac" ? "AC" : `${String(name ?? "").charAt(0).toUpperCase()}${String(name ?? "").slice(1)}`);
        // (Its user's skill at a fixed DC, its rows on each creature targeted — Mindsponge's surgery, 2026-10-28: "DC 28 Medicine check".)
        if (check.against?.dc === "fixed") return `DC ${check.against.value ?? "?"} ${words([].concat(check.statistic)[0])} check${check.secret ? " (secret)" : ""}`;
        return `${words([].concat(check.statistic)[0])}${Number.isFinite(check.modifier) ? ` +${check.modifier}` : ""} against ${check.against?.statistic === "ac" ? "AC" : `${words(check.against?.statistic)} DC`}`;
    }
    const statistic = String(check.statistic ?? "fortitude");
    // (A skill rolled as the save card's check, its user's own — Essence Prism's DC 30 Arcana, 2026-10-27 —: a check, not a save.)
    // (And Passage Pane's Religion, its user's own skill check rolled as a save is: "DC 40 Religion check", 2026-10-27.)
    // (And Whisperer of Souls' ritual, "DC 37 Occultism check", 2026-10-27.)
    const kind = ["fortitude", "reflex", "will"].includes(statistic) ? "save" : "check";
    return `DC ${check.against?.value ?? "?"} ${statistic.charAt(0).toUpperCase()}${statistic.slice(1)} ${kind}${check.secret ? " (secret)" : ""}`;
}

// An automatic row in words: its damage ("2d6 fire damage", "1d6 persistent bleed damage") and conditions.
export function outrightText(plan) {
    const row = plan?.resolution?.outcomes?.success ?? {};
    const components = plan?.resolution?.sharedDamage?.components ?? [];
    const ids = new Set(row.damage?.sourceComponentIds ?? []);
    const damage = components.filter((component) => ids.has(component.id)).map((component) => {
        const typed = /^(.+?)\[(?:(persistent),)?(\w+)\]$/.exec(component.formula ?? "");
        return typed ? `${typed[1]} ${typed[2] ? "persistent " : ""}${typed[3]} damage` : `${component.formula}${component.category ? ` ${component.category}` : ""}${component.type ? ` ${component.type}` : ""} damage`;
    });
    const conditions = (row.effects ?? []).filter((effect) => effect.kind === "condition").map((effect) => `${effect.slug}${Number.isFinite(effect.value) ? ` ${effect.value}` : ""}`);
    // (And what an ally buff gives: "15 temporary Hit Points", "+1 status to attack-roll".)
    const temp = (row.effects ?? []).filter((effect) => effect.kind === "temp-hp").map((effect) => `${effect.amount ?? effect.formula} temporary Hit Points`);
    const modifiers = (row.modifiers ?? []).map((modifier) => `${modifier.value > 0 ? "+" : "−"}${Math.abs(modifier.value)} ${modifier.type} to ${String(modifier.selector).replace(/-/g, " ")}`);
    return [...damage, ...conditions, ...temp, ...modifiers].join(", ") || "its effect";
}

export function poisonCardHTML(state, { canApply = false } = {}) {
    const open = state.status === "open";
    const weapon = state.weapons[state.weapon];
    const coats = state.plan?.item?.coats ?? null;
    const choice = !state.weapons.length ? `<p class="aar-warning">${escape(state.user.name)} has no ${coats ? "" : "piercing or slashing "}weapon ${coats ? "for it" : "to coat"}.</p>`
        : open && canApply && state.weapons.length > 1
            ? `<p class="aar-actions">Coat: <select data-air-field="weapon">${state.weapons.map((entry, index) => `<option value="${index}"${index === state.weapon ? " selected" : ""}>${escape(entry.name)}</option>`).join("")}</select></p>`
            : `<p class="aar-actions">Coat: ${escape(weapon?.name ?? "")}</p>`;
    const hint = open ? `<p class="aar-hint">Its next Strike that hits exposes the target (${escape(saveText(state.plan))})${coats ? "" : "; a critical miss wastes it"}.</p>` : "";
    const results = state.results.length ? `<ul class="aar-applied">${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    const controls = open && canApply && state.weapons.length ? `<footer class="aar-controls"><button type="button" data-air-action="apply">Coat the weapon</button></footer>` : open && state.weapons.length ? `<p class="aar-hint">Waiting for ${escape(state.user.name)}'s player or the GM to coat it.</p>` : "";
    return `<section class="pf2e-aar-card pf2e-air-card" data-air-status="${escape(state.status)}"><header><strong>${escape(state.item.name)}</strong><span class="aar-check">${coats ? "on its next hit" : "injury poison"}</span></header>${choice}${hint}${results}${controls}</section>`;
}

// The Effect on the user that marks the coated weapon; it lasts until the poison is spent.
export function poisonEffectSource({ state, weapon, description = "", img = null, worldTime = 0, moduleId }) {
    return {
        name: `${state.item.name} (on ${weapon.name})`,
        type: "effect",
        img: img ?? "icons/svg/poison.svg",
        flags: { [moduleId]: { [MODULE_KEY]: { weaponId: weapon.id, weaponName: weapon.name, item: state.item, plan: state.plan } } },
        system: {
            description: { value: `<p>${escape(saveText(state.plan))} on the next creature ${escape(weapon.name)} hits${state.plan?.item?.coats ? "" : "; a critical miss wastes it"}.</p>${description}` },
            // (Its own time, when it has one: Protector's Final Gift's "within the next minute".)
            duration: state.plan?.item?.coatLasts ? { value: state.plan.item.coatLasts.value, unit: state.plan.item.coatLasts.unit, expiry: "turn-start", sustained: false } : { value: -1, unit: "unlimited", expiry: null, sustained: false },
            start: { value: worldTime, initiative: null },
            rules: []
        }
    };
}

// What a Strike with the coated weapon does to the poison: "expose" the target, "spend" it unused, or "keep" it.
// (A weapon's own poison or curse for its next hit, coats: not an injury poison's, so a critical miss doesn't waste it.)
export function poisonStrike(outcome, { coats = null } = {}) {
    if (outcome === "success" || outcome === "criticalSuccess") return "expose";
    if (outcome === "criticalFailure" && !coats) return "spend";
    return "keep";
}

// Contact, inhaled and ingested poisons: exposure to the creatures the presser targets (PF2e's trait rules: contact,
// "the creature must attempt a saving throw immediately when the poison touches its skin" or the first to touch the
// coated item; inhaled, a 10-foot cube cloud for 1 minute, "every creature entering this cloud is exposed"; ingested,
// the creature that eats or drinks it). The save card is the ability module's, as for injury poisons.
export const EXPOSED_BY = Object.freeze({
    contact: "the creature it touches (applied to its skin), or later the first creature to touch the coated item",
    inhaled: "the creatures in the 10-foot cube cloud; for 1 minute, each creature entering it is exposed too (the GM's to call)",
    ingested: "the creature that eats or drinks it",
    injected: "the creature it's injected into"
});

const deliveryOf = (plan) => (plan?.item?.delivery === "injury" && plan.item.category === "drug" ? "injected" : plan?.item?.delivery);

export const isExposurePoison = (plan) => Boolean(EXPOSED_BY[deliveryOf(plan)]) && plan?.resolution?.kind === "save" && plan.resolution.check?.against?.dc === "fixed" && Boolean(plan.resolution.afflictionHandoff);

// Any other item whose save comes on its Use, at creatures other than its user ("Spark Wafer … 5-foot burst", Pyronite,
// a flare beacon): the same card, for the creatures the presser targets. Not one that gives an action or a time to use
// later ("grants you the Energy Breath action for 1 hour", "you can use a 2-action activity to exhale"), nor an aura or a snare.
// (Not "you can use it to Grapple a creature", Kraken's Guard's shield after its cone: a use of the shield, not the save for later.)
const LATER = /\b(?:(?:grants? you|you (?:also )?gain) (?:the|a|an) [\w' -]+? (?:action|activity|reaction|ability)|gives? you access to (?:[\w-]+ ){0,3}activations?|while you(?:'re| are) chewing|you can (?:use|exhale|breathe|spit|release|expel|unleash) (?!the higher\b|it to (?:Grapple|Shove|Trip)\b)|gain (?:a|an) [\d-]+-foot aura|(?:once|twice) (?:during|within|before)|(?<=[(,]\s*)aura(?=\s*[,)]))/i;
// (Not "whenever you issue a command" or "each time you unleash magic": its user's own doing, pressed by hand — Ebon Marionette, Follypops;
// suite review 12-20.)
// (An item with no Activate line — "You can toss sneezing powder at an adjacent creature", a fulu "Upon affixing" — reads as
// passive; it's still used. Not a save something else sets off: a turn in the area, entering a square, passing a door,
// reading the words, each Stride.)
const TRIGGERED = /\b(?:starts? (?:its|their) turn|ends? (?:its|their) turn|passes? through|enters? (?:the|its|that|a|this) (?:square|area|space)|first creature to (?:enter|step)|steps? (?:on|into)|moves? (?:adjacent|into)|is activated when|completes? a|if you are|anyone reading|whenever(?! you\b)|each time(?! you\b)|every round)\b/i;
// The sentence that asks for the save ("… must attempt a DC 15 Fortitude save …"), where a trigger would be named.
// (Or a save given only by its link: Linnorm's Sankeit's cone, "(@Check[reflex|dc:38|basic|…])".)
const saveSentence = (text) => String(text ?? "").split(/(?<=[.!?])\s+(?=[A-Z])/).find((sentence) => /\b(?:must (?:attempt|succeed)|saving throw|save)\b|@Check\[(?:fortitude|reflex|will)\b/i.test(sentence)) ?? "";
// (Never a snare: it's placed, and set off by the first creature to enter its square — Regions, later. By name only for a
// consumable: Snare of Speed is a drum.)
// (A delivery trait with a plain save, no affliction — Sneezing Powder, inhaled — is one too.)
// (A fixed DC, or its owner's, which live play fills in before the card: src/compiler/item-data.js.)
// (A permanent item's activation is pressed by hand when its trigger comes, whatever event it reads: Reactive Mail's creature using a
// manipulate action, "provoke"; Exploding Shield's "The exploding shield is destroyed", "death". Not a Strike's or a zone's.)
const pressedEvent = (plan) => ["use", "passive"].includes(plan.trigger?.event) || (Boolean(plan.item?.activation) && !["strike", "zone"].includes(plan.trigger?.event ?? "use"));
const savedOnUse = (plan) => plan?.resolution?.kind === "save" && pressedEvent(plan) && ["fixed", "owner"].includes(plan.resolution.check?.against?.dc)
    && (!plan.item?.delivery || !plan.resolution.afflictionHandoff) && ((plan.item?.category !== "snare" && !(plan.item?.type === "consumable" && /\bsnare\b/i.test(plan.source?.name ?? ""))) || Boolean(plan.openedTrap));
const useSave = (plan, text) => savedOnUse(plan) && !TRIGGERED.test(saveSentence(text));
// (Suite review 12-20: an item used with no card — its save something else sets off, Apotropaic Fulu's door, Dr. Ushernacht's ink being
// read, Animal Pheromones' animals ending their turn in it — gets a line for the GM saying why, and what to roll then.)
export function manualNote(plan, text = "") {
    const sentence = saveSentence(text);
    const trigger = sentence && TRIGGERED.exec(sentence);
    const dc = plan?.resolution?.check?.against?.value;
    const save = plan?.resolution?.check?.statistic;
    const roll = save && dc ? ` (${save.charAt(0).toUpperCase()}${save.slice(1)} DC ${dc})` : "";
    if (trigger) return `isn't played by a card: its save${roll} comes when its text says ("${trigger[0]}") — roll it at the table then. ${sentence.replace(/@Check\[[^\]]*\]/g, "save")}`;
    return "isn't played by a card — play it from its text.";
}
// (Set off by a creature attacking its user while it lasts — Oil of Repulsion's "For 1 minute after you apply this oil to
// armor, any creature that hits you with a melee Strike must attempt …", Vermin Repellent Agent's "… when attempting to attack
// you": a card kept open for the item's time, used each time.)
// (Or "targets you with an attack or an ability", Draft of Stellar Radiance's; "If a foe attempts to Strike you", Final Scalecloak's.)
export const ATTACKER = /\b(?:any|each|a) creature (?:that|who) (?:hits|attacks|Strikes|damages|grapples|swallows|touches|targets) you\b|\bwhen attempting to attack you\b|\bif a foe attempts to Strike you\b/i;
// (The drinker's own save: Truth Potion's "Upon drinking the potion, attempt a @Check[will|dc:19] save", Matsuki's Medicinal
// Wine's "When you drink a dose of this wine you must succeed at a @Check…", Energy Toxin Bottle's "You drink from the bottle
// and must succeed at a @Check…".)
const OWN_SAVE = /^(?:Upon (?:drinking|consuming|eating|imbibing)[^,]*,\s*(?:you )?attempt an? @Check|When you (?:drink|consume|eat|imbibe)[^,.]*?,? you must (?:succeed at|attempt) an? @Check)|\bYou (?:drink|consume|eat|imbibe)\b[^.]*? and must (?:succeed at|attempt) an? @Check/;
// (Or one its plan says is its user's own, plan.ownSave — a unique item's, src/compiler/legend-readings.js, 2026-10-27: Whisperer of Souls'
// Occultism check at a ritual's DC and its Will save against the glaive, whatever its words.)
const ownSaved = (plan) => plan?.ownSave === true && savedOnUse(plan);
export const isOwnSave = (plan, text = "") => ownSaved(plan) || (useSave(plan, text) && String(text ?? "").split(/(?<=[.!?])\s+(?=[A-Z])/).some((sentence) => OWN_SAVE.test(sentence.replace(/^(?:Activate\b[^.]*?\)\s*|Effect\s+)/, ""))));
export const isUseSave = (plan, text = "") => ownSaved(plan) || (useSave(plan, text) && !LATER.test(text) && !ATTACKER.test(text) && !KILLED.test(text));
// One for later (a breath potion's "grants you the Energy Breath action for 1 hour"; not an aura): the same card, kept
// open until the drinker uses it — then the presser targets the creatures and presses it.
// (One its drinker's attacker sets off is set off by that, whatever else its save's sentence says: Frogskin Tincture's "If you are
// Swallowed Whole …".)
// (And one its target's own later action sets off, Stumbling Fulu's "When the creature to which the fulu is affixed completes a Stride
// action, the creature must attempt …": affixed on use, pressed when it does.)
const AFFIXED_LATER = /\bWhen the creature to which the fulu is affixed (?:completes|takes|uses|attempts)\b/i;
// (And a whetstone's at its wielder's kill, Penultimate Heartbeat's "When you reduce a living creature to 0 Hit Points with a weapon under the
// effect of a penultimate heartbeat": open for its hour, pressed at each such kill — 2026-10-27, src/compiler/heartbeat.js.)
export const KILLED = /\bWhen you reduce a living creature to 0 Hit Points with a weapon under the effect of\b/i;
export const isLaterSave = (plan, text = "") => (useSave(plan, text) && LATER.test(text) && !/\baura\b/i.test(text)) || (savedOnUse(plan) && (ATTACKER.test(text) || AFFIXED_LATER.test(text) || KILLED.test(text)));

export const AREA_WORDS = (area) => (area?.value ? `the creatures in its ${area.value}-foot ${area.type}` : "the creature it targets");

// One used again for the item's time ("After you use Energy Breath, you can't do so again for 1d4 rounds", Roaring
// Potion's "Frequency once every 1d4 rounds"): its later card stays open until then (Frost Breath's one exhale doesn't).
const AGAIN = /\bcan't (?:do so|use (?:it|this|that)(?: [\w' -]+?)?) again for\b|\bFrequency once (?:per|every)\b/i;
export const repeatsLater = (text = "") => AGAIN.test(text) || ATTACKER.test(text) || KILLED.test(text) || Boolean(timesOf(text));
// (A number of uses within its time, Follypops' "up to three times": open until then, or the time is up — suite review 12-20.)
const NUMBERS = { two: 2, three: 3, four: 4, five: 5, six: 6 };
// (One of several types, each its own stages — Follypops' pops: "Type hotpops", a cone, 4d6 then 2d6 then 1d6 fire, a Reflex save each blast.
// Its type picked once, the first time; each use then the next stage — suite review 12-20.)
const FIELD = /@(Template|Damage|Check)\[((?:[^\[\]]|\[[^\]]*\])*)\]/g;
export function stagedOf(plan, html = "") {
    const parts = String(html).split(/<strong>Type<\/strong>\s*/i).slice(1);
    if (parts.length < 2 || plan?.resolution?.kind !== "save") return null;
    const choices = [];
    for (const part of parts) {
        const name = part.replace(/<[^>]+>/g, " ").trim().split(/\s+/)[0];
        let area = null, check = null;
        const damages = [];
        for (const [, kind, body] of part.matchAll(FIELD)) {
            const [first, ...rest] = body.split("|");
            const named = Object.fromEntries(rest.map((one) => one.split(":")).filter((pair) => pair.length > 1));
            if (kind === "Template") area = { type: first, value: Number(named.distance) };
            if (kind === "Damage") damages.push(first);
            if (kind === "Check" && /^(fortitude|reflex|will)$/.test(first)) check = { roll: "save", statistic: first, basic: rest.includes("basic"), against: { dc: "fixed", value: Number(named.dc) } };
        }
        if (!name || !area?.value || !check?.against?.value || damages.length < 2) return null;
        const stage = (formula) => {
            const component = [{ id: "0", formula, type: null, category: null }];
            const row = (multiplier) => ({ damage: { mode: "shared", multiplier, sourceComponentIds: multiplier ? ["0"] : [] }, effects: [] });
            return { ...plan, notes: undefined, targeting: { ...(plan.targeting ?? {}), area }, resolution: { kind: "save", check, sharedDamage: { rollOnce: true, components: component }, outcomes: check.basic ? { criticalSuccess: row(0), success: row(0.5), failure: row(1), criticalFailure: row(2) } : plan.resolution.outcomes } };
        };
        choices.push({ name: name.charAt(0).toUpperCase() + name.slice(1), stages: damages.map(stage) });
    }
    return { choices };
}
export const stagePlan = (state) => (state?.staged && Number.isInteger(state.stagedChoice) ? state.staged.choices[state.stagedChoice]?.stages?.[state.uses ?? 0] ?? null : null);

export function timesOf(text = "") {
    const match = /\bup to (two|three|four|five|six|\d+) times\b/i.exec(String(text));
    return match ? NUMBERS[match[1].toLowerCase()] ?? Number(match[1]) : null;
}

// later: kept for an action the item gives; repeat and until (world time in seconds): used again until then.
// own: the drinker's own save (no targets: the user's own token); attacker: set off by a creature attacking the user.
// attackChoices: a spellgun's attack modifiers its user has, [{ kind, label, modifier }] (scripts/poisons.js).
// when: the moment it's used at each time, its words ("the first time each round {user} uses Fly …", src/compiler/round-burst.js).
// ends: the Effect its use ends on its user ({ uuid, label }: Blight Breath's resistance, gone with the exhale).
export function createExposureCard({ plan, item, user, later = false, repeat = false, until = null, maxUses = null, own = false, attacker = false, attackChoices = null, when = null, ends = null, staged = null, bound = null, gate = null }) {
    return { kind: "expose", status: "open", plan, item, user, ...(staged ? { staged, stagedChoice: null } : {}), ...(bound ? { bound } : {}), ...(gate ? { gate } : {}), delivery: deliveryOf(plan) ?? null, later, ...(later && repeat ? { repeat: true, until, uses: 0, ...(maxUses ? { maxUses } : {}) } : {}), ...(later && when ? { when } : {}), ...(later && ends ? { ends } : {}), ...(own ? { own: true } : {}), ...(attacker ? { attacker: attacker === "touch" ? "touch" : true } : {}), ...(attackChoices ? { attackChoices, attackChoice: 0 } : {}), results: [] };
}

// The plan with the check picked: Twisting Twine's Trip in place of its Disarm (plan.checkChoices [{ label, resolution }]).
export function withCheckChoice(plan, index = 0) {
    const choice = plan?.checkChoices?.[index];
    return choice ? { ...plan, resolution: choice.resolution } : plan;
}

// The save with its result one degree worse (Miniaturization Device's after a critical hit, plan.thenCritical "worse"): each degree's row the one
// below it, a critical failure's its own. Pure.
export function worseSave(plan) {
    const rows = plan?.resolution?.outcomes;
    if (!rows) return plan;
    return { ...plan, resolution: { ...plan.resolution, outcomes: { criticalSuccess: rows.success, success: rows.failure, failure: rows.criticalFailure, criticalFailure: rows.criticalFailure } } };
}

// The plan with the attack modifier picked: a spellgun's check at its user's spell or firearm attack modifier.
// (state.attackPenalty: what its target's distance takes off — range increments past the first, a volley's –2 — src/compiler/thrown.js.)
export function withAttackChoice(plan, state) {
    const choice = state?.attackChoices?.[state.attackChoice ?? 0];
    if (!plan?.ownCheck?.choose || !choice) return plan;
    const penalty = Number(state.attackPenalty) || 0;
    // (The weapon's own item bonus on top, Hunter's Dawn's conjured javelin with the club's +3: ownCheck.itemBonus, 2026-10-27.)
    const bonus = Number(plan.ownCheck.itemBonus) || 0;
    return { ...plan, resolution: { ...plan.resolution, check: { ...plan.resolution.check, statistic: `${choice.kind} attack${bonus ? ` (+${bonus} item)` : ""}${penalty ? ` (–${penalty} for distance)` : ""}`, modifier: choice.modifier + bonus - penalty } } };
}

// The attack's penalty for its target's distance in feet → { penalty, words } or { out } past six range increments.
export function distancePenalty(ownCheck, feet) {
    const increment = Number(ownCheck?.increment) || null;
    if (increment && feet > increment * 6) return { out: `that target is ${feet} feet away, past six range increments of ${increment} feet` };
    if (ownCheck?.within && feet > ownCheck.within) return { out: `that target is ${feet} feet away (it reaches ${ownCheck.within})` };
    const steps = increment && feet > increment ? Math.ceil(feet / increment) - 1 : 0;
    const volley = ownCheck?.volley && feet <= ownCheck.volley ? 2 : 0;
    const words = [steps ? `–${2 * steps} for ${steps} range increment${steps === 1 ? "" : "s"} past the first` : null, volley ? `–2 volley within ${ownCheck.volley} feet` : null].filter(Boolean);
    return { penalty: 2 * steps + volley, words };
}

// Its weapon traits' lines (src/compiler/thrown.js): deadly, volley.
export function traitLines(plan) {
    return [
        plan?.ownCheck?.deadly ? `Deadly ${plan.ownCheck.deadly}: 1${plan.ownCheck.deadly} more on a critical hit (not doubled)` : null,
        plan?.ownCheck?.volley ? `Volley ${plan.ownCheck.volley} feet: –2 to the attack at a target within ${plan.ownCheck.volley} feet (taken off on Apply)` : null,
        plan?.ownCheck?.increment ? `Range increment ${plan.ownCheck.increment} feet: –2 for each past the first, out to ${plan.ownCheck.increment * 6} feet (taken off on Apply)` : null,
        plan?.ownCheck?.within ? `At a creature within ${plan.ownCheck.within} feet` : null
    ].filter(Boolean);
}

// After a use: still open for a repeatable later card within its time, else done.
export function afterExposure(state, lines, worldTime) {
    const uses = (state.uses ?? 0) + 1;
    const keep = Boolean(state.later && state.repeat) && (state.until === null || state.until === undefined || worldTime < state.until) && !(state.maxUses && uses >= state.maxUses);
    return { ...state, status: keep ? "open" : "applied", ...(state.repeat ? { uses } : {}), results: [...(state.results ?? []), ...lines].slice(-6) };
}

export function exposureCardHTML(original, { canApply = false } = {}) {
    // (Its stage now, once its type is picked — Follypops'.)
    const state = stagePlan(original) ? { ...original, plan: stagePlan(original) } : original;
    const open = state.status === "open";
    const automatic = state.plan?.resolution?.check?.roll === "automatic";
    const checked = state.plan?.resolution?.check?.roll === "skill";
    const who = EXPOSED_BY[state.delivery] ?? AREA_WORDS(state.plan?.targeting?.area);
    const used = state.uses ? ` (used ${state.uses} time${state.uses === 1 ? "" : "s"}${state.maxUses ? ` of ${state.maxUses}` : ""})` : state.maxUses ? ` (up to ${state.maxUses} times)` : "";
    // (Until its user's rage ends, Instinct Crown (Dragon)'s.)
    const again = !state.repeat ? "" : state.plan?.retaliation?.untilRage ? ` It stays open until ${state.user?.name ?? "its user"}'s rage ends${used}.` : state.attacker || state.when ? ` It stays open until its time is up${used}.` : state.maxUses ? ` It can be used${used} until its time is up.` : ` It can be used again${used} until its time is up, after each recharge.`;
    const staged = state.staged ?? null;
    const stage = staged && Number.isInteger(state.stagedChoice) ? `${staged.choices[state.stagedChoice].name}: use ${(state.uses ?? 0) + 1} of ${staged.choices[state.stagedChoice].stages.length}. ` : "";
    const gated = state.gate === "gm-failed" && state.bound;
    const hint = !open ? "" : staged && !Number.isInteger(state.stagedChoice)
        ? `<p class="aar-hint">Kept for later: its type is picked once, at the first use (${escape(staged.choices.map((choice) => `${choice.name}: ${choice.stages[0].targeting.area.value}-foot ${choice.stages[0].targeting.area.type}, ${saveText(choice.stages[0])}`).join("; "))}). Each time ${escape(state.user.name)} uses it, target the creatures in its area and press the button.${escape(again)}</p>`
        : gated
        ? `<p class="aar-hint">Each time ${escape(state.user.name)} Sustains it to give ${escape(state.bound.name)} another command: the GM confirms its last save failed and that command is spent, then presses Apply (${escape(saveText(state.plan))}). A success ends it.${escape(again)}</p>`
        : stage
        ? `<p class="aar-hint">${escape(stage)}Target the creatures in its ${escape(String(state.plan.targeting.area.value))}-foot ${escape(state.plan.targeting.area.type)} (${escape(saveText(state.plan))}) and press the button.${escape(again)}</p>`
        : state.step === "then"
        ? `<p class="aar-hint">If the attack hit: target the creature hit and press the button for its ${escape(saveText(state.plan.thenSave))}.</p>${state.plan.thenCritical === "worse" && canApply ? `<p class="aar-actions"><label><input type="checkbox" data-air-field="critical"> It was a critical hit: its save one degree worse</label></p>` : ""}`
        : state.own
        ? `<p class="aar-hint">${escape(state.user.name)}'s own ${/ save\b/.test(saveText(state.plan)) ? "save" : "check"} (${escape(saveText(state.plan))}).</p>`
        : state.attacker && state.plan?.retaliation?.who
        ? `<p class="aar-hint">Each time ${escape(state.plan.retaliation.who.replace("{user}", state.user.name))} while it lasts, target that creature (${escape(saveText(state.plan))}) and press the button.${escape(again)}</p>`
        : state.attacker
        ? `<p class="aar-hint">Each time a creature ${state.attacker === "touch" ? `touches ${escape(state.user.name)}${state.plan?.retaliation?.adjacentMelee ? ", or hits it with a melee weapon Strike from next to it," : ""}` : `attacks ${escape(state.user.name)}`} while it lasts, target that creature (${escape(saveText(state.plan))}) and press the button.${escape(again)}</p>`
        // (Once each round at a moment of its own, Phoenix Flask's feathers: plan.again's when.)
        : state.later && state.when
        ? `<p class="aar-hint">Each time, ${escape(state.when.replace("{user}", state.user.name))}: target ${escape(who)} (${escape(saveText(state.plan))}) and press the button.${escape(again)}</p>`
        : state.later
        ? `<p class="aar-hint">Kept for later: when ${escape(state.user.name)} uses it, target ${escape(who)} (${escape(saveText(state.plan))}) and press the button.${escape(again)}</p>`
        : `<p class="aar-hint">${state.delivery ? "Exposes" : automatic ? "For" : checked ? "A check at" : "A save for"} ${escape(who)} (${escape(saveText(state.plan))}). Target them, then press the button.</p>`;
    const results = state.results.length ? `<ul class="aar-applied">${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    const controls = open && canApply ? `<footer class="aar-controls"><button type="button" data-air-action="apply">${gated ? "Apply" : state.step === "then" ? "Its save: my targets" : state.own ? (/ save\b/.test(saveText(state.plan)) ? "Roll the save" : "Roll the check") : state.delivery ? "Expose my targets" : state.later ? "Use it: my targets" : automatic ? "Apply to my targets" : checked ? "Check: my targets" : "Save: my targets"}</button></footer>` : open ? `<p class="aar-hint">Waiting for ${escape(state.user.name)}'s player or the GM.</p>` : "";
    // (Saves for the creatures around the one targeted, src/compiler/hit-around.js aroundAllies: said before Apply.)
    // (And a condition its user lowers beside it, Grim Ring's drained.)
    const ownLowered = state.plan?.allyArea ? [] : (state.plan?.item?.reduce ?? []).filter((one) => !one.who && one.slug).map((one) => `${state.user.name}: ${one.slug} lowered by ${one.by === "all" ? "all of it" : one.by}.`);
    const aroundLines = [...(state.plan?.around ?? []).map((entry) => `Then ${saveText(entry.plan)} for ${entry.allies ? "its allies" : "the creatures"} within ${entry.radius} feet of it.`), ...ownLowered, ...(state.step === "then" ? [] : traitLines(state.plan)), ...(state.plan?.then ? [`Then: ${state.plan.then}.`] : []), ...(state.plan?.gate?.action ? [`Only after a successful ${state.plan.gate.action.replace(/-/g, " ")}: Apply checks ${state.user.name}'s latest one in the chat.`] : state.plan?.gate?.strike || state.plan?.gate?.twoUnarmed ? [`After ${state.plan.gate.twoUnarmed ? "two unarmed hits on one creature" : "a hit with it"}, checked when it was activated${state.plan.struckToken ? "; with none targeted, it's at the creature struck" : ""}.`] : [])];
    const notes = open && [...aroundLines, ...(state.plan?.notes ?? [])].length ? `<ul class="aar-notes">${[...aroundLines, ...(state.plan?.notes ?? [])].map((note) => `<li>${escape(note)}</li>`).join("")}</ul>` : "";
    // (Its type, picked once — Follypops'.)
    const typePick = open && canApply && staged && !Number.isInteger(state.stagedChoice)
        ? `<p class="aar-actions">Type: <select data-air-field="stagedChoice">${staged.choices.map((choice, index) => `<option value="${index}">${escape(choice.name)}</option>`).join("")}</select></p>`
        : "";
    // (The GM's word on the last save, Ebon Marionette's Sustain: failed and its command spent, or a success that ends it.)
    const lastPick = open && canApply && gated
        ? `<p class="aar-actions">Last save (GM): <select data-air-field="last"><option value="">—</option><option value="failed">failed, its command spent</option><option value="succeeded">succeeded: it ends</option></select></p>`
        : "";
    // (A check to pick — Twisting Twine's Disarm or Trip: a picker.)
    const checkPick = open && canApply && (state.plan?.checkChoices?.length ?? 0) > 1
        ? `<p class="aar-actions">Check: <select data-air-field="checkChoice">${state.plan.checkChoices.map((choice, index) => `<option value="${index}"${index === (state.checkChoice ?? 0) ? " selected" : ""}>${escape(choice.label)}</option>`).join("")}</select></p>`
        : "";
    // (A damage to pick — Necklace of Fireballs' bead: a picker.)
    const pick = open && canApply && (state.plan?.damageChoices?.length ?? 0) > 1
        ? `<p class="aar-actions">Damage: <select data-air-field="damageChoice">${state.plan.damageChoices.map((choice, index) => `<option value="${index}"${index === (state.damageChoice ?? 0) ? " selected" : ""}>${escape(choice.label)}</option>`).join("")}</select></p>`
        : "";
    // (Damage only the table knows the amount of — Twisting Gale's Strike damage, Conflagration Club's charges: typed, src/compiler/scaled.js.)
    const scaled = state.plan?.scaled ?? null;
    const scaledWords = scaled ? (scaled.die ? `1${scaled.die} per ${scaled.of}` : scaled.of) : "";
    const amount = !scaled || state.step === "then" ? ""
        : open && canApply ? `<p class="aar-actions">Amount (${escape(scaledWords)}): <input type="number" min="0" data-air-field="scaled" value="${escape(state.scaledAmount ?? "")}" style="width:4em"></p>`
            : Number.isFinite(state.scaledAmount) ? `<p class="aar-actions">Amount (${escape(scaledWords)}): ${escape(state.scaledAmount)}</p>` : "";
    // (A spellgun's attack: the user's spell or firearm attack, a picker; none, the GM's roll.)
    const attack = !open || !state.plan?.ownCheck?.choose || state.step === "then" ? ""
        : (state.attackChoices ?? []).length > 1 && canApply
            ? `<p class="aar-actions">Attack: <select data-air-field="attackChoice">${state.attackChoices.map((choice, index) => `<option value="${index}"${index === (state.attackChoice ?? 0) ? " selected" : ""}>${escape(choice.label)}</option>`).join("")}</select></p>`
            : (state.attackChoices ?? []).length ? `<p class="aar-actions">Attack: ${escape(state.attackChoices[0].label)}</p>`
                : `<p class="aar-hint">${escape(state.user.name)} has no spell attack or firearm Strike: the GM rolls the attack.</p>`;
    return `<section class="pf2e-aar-card pf2e-air-card" data-air-status="${escape(state.status)}"><header><strong>${escape(state.item.name)}</strong><span class="aar-check">${staged && !Number.isInteger(state.stagedChoice) ? `DC ${escape(String(staged.choices[0].stages[0].resolution.check.against.value))} basic save` : state.delivery ? `${escape(state.delivery)} poison` : automatic ? "No save" : checked ? "Check" : escape(saveText(state.plan))}</span></header>${hint}${typePick}${lastPick}${attack}${checkPick}${pick}${amount}${notes}${results}${controls}</section>`;
}

