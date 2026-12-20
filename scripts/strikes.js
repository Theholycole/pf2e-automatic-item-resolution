// Live play for an item used by Striking (src/compiler/strikes.js, src/live/strike-card.js): Apply readies the user's next
// Strike this turn (an Effect marks it, until the end of the turn, with PF2e's rules for the extra dice or bonus it
// gives); that Strike's attack roll (PF2e's, on the active GM's client) then puts the riders for its degree on the target
// (scripts/foundry.js applyRiders) and posts the save the Strike calls for on a hit (the ability module's
// api.live.postCard); a miss spends it. With extra dice, a hit keeps the Effect for that Strike's damage roll, which
// spends it. A melee one waits for a melee Strike (PF2e's "item:melee" / "item:ranged" roll options), the item's own
// weapon for a Strike with it ("item:id:…").

import { postEndEarlyAt } from "./end-early.js";
import { markDrained } from "./drain.js";
import { postCounteractAt } from "./counteract.js";
import { afterEndsEffectSource } from "../src/live/card.js";
import { MODULE_KEY, createStrikeCard, degreeAgainst, degreeWords, dieText, insteadDamagePlan, isMetalTarget, itemIdOf, riderFor, rolledCriticalRules, strikeCardHTML, strikeEffectSource, strikeHint, strikeWord, withFeatDie } from "../src/live/strike-card.js";
import { saveText } from "../src/live/poison-card.js";
import { bombCardHTML, createBombCard } from "../src/live/bomb-card.js";
import { postActionCard } from "./item-actions.js";
import { USES, now } from "./activations.js";
import { withoutUse } from "../src/live/activations-card.js";
import { ABILITY_ID, CORE_ID, FLAG, MODULE_ID, applyRiders, creaturesNear, damageRollClass, entryOf, isActiveGM, recover, startInitiative, stateOf } from "./foundry.js";
import { planFor, withoutAloftProne } from "../src/live/if-target.js";

import { noticeImmunity } from "./immunity-notice.js";
const SPELL_ID = "pf2e-automatic-resolution";

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

// The save with the failure's conditions of those slugs on its success row too (Rhino Shot's critical hit). Pure.
export function criticalWorse(save, slugs) {
    const outcomes = save.resolution.outcomes;
    const taken = (outcomes.failure?.effects ?? []).filter((effect) => slugs.includes(effect.slug));
    return { ...save, resolution: { ...save.resolution, outcomes: { ...outcomes, success: { ...outcomes.success, effects: [...(outcomes.success?.effects ?? []), ...taken] } } } };
}

export async function postStrikeCard({ message, plan, used, actor, token }) {
    const state = createStrikeCard({ plan, item: { name: used.data.name, uuid: used.data.uuid ?? null, img: used.data.img ?? null }, user: entryOf(token, actor) });
    return ChatMessage.create({ content: strikeCardHTML(state, { canApply: true }), speaker: message?.speaker ?? ChatMessage.getSpeaker({ actor }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// choices.targets: the presser's targets — a volley against each creature in an area readies one Strike at each (src/compiler/volley.js).
export async function applyStrikeCard(message, choices = {}) {
    const state = stateOf(message);
    if (!state || state.kind !== "strike" || state.status !== "open") return null;
    const actor = await fromUuid(state.user.actorUuid).catch(() => null);
    if (!actor) throw new Error(`${state.user.name} isn't there any more.`);
    const volley = state.plan.strike?.volley;
    const targets = volley?.each ? [...new Set(choices.targets ?? [])] : null;
    if (targets && !targets.length) throw new Error(`Target each ${volley.each} ${volley.area ? `in the ${volley.area}` : "in the area"} first, then ready the Strikes.`);
    // (One roll at several, Hippopotamus Klar's: that many creatures targeted, one Strike. Its count null, as many as its area holds —
    // Penetrating Ammunition's line, 2026-10-28.)
    if (volley?.oneRoll && Number.isFinite(volley.oneRoll.count) && (volley.oneRoll.upTo ? targets.length > volley.oneRoll.count : targets.length !== volley.oneRoll.count)) throw new Error(`Target ${volley.oneRoll.upTo ? "up to " : "the "}${volley.oneRoll.count} creatures${volley.oneRoll.adjacent ? " adjacent to each other" : ""}${volley.oneRoll.within ? ` within ${volley.oneRoll.within} feet of the first target` : ""} first, then ready the Strike.`);
    // (One readied Strike at a time: a new one replaces the old.)
    const old = (actor.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.[MODULE_KEY]);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((effect) => effect.id));
    const weaponId = state.plan.strike?.own ? itemIdOf(state.item.uuid) : null;
    const ammoId = state.plan.strike?.ammo ? itemIdOf(state.item.uuid) : null;
    // (Resistance its damage ignores in part, Awakened Adamantine Shot's 20: the resolution core's flag on the readied Strike's Effect, for that
    // shot's damage roll alone — src/live/strike-card.js strikeEffectSource; kept for the hit's damage roll, addsToDamage. Before 2026-10-27 it
    // went on the shot, and every later shot of its stack kept it.)
    // (A bonus only against metal, Lodestone Pellet's: whether the creature targeted now is made of metal or wears metal armor.)
    let ready = state;
    if (state.plan.strike?.attack?.against === "metal") {
        const aimed = choices.targets?.length ? await Promise.all(choices.targets.map((uuid) => fromUuid(uuid).catch(() => null))) : [...(game.user.targets ?? [])].map((token) => token.document ?? token);
        const actors = aimed.map((token) => token?.actor ?? null).filter(Boolean);
        ready = { ...state, plan: { ...state.plan, strike: { ...state.plan.strike, attack: { ...state.plan.strike.attack, metalTarget: actors.length ? actors.every(isMetalTarget) : null } } } };
    }
    const uses = targets && !volley.oneRoll ? targets.length : null;
    await actor.createEmbeddedDocuments("Item", [strikeEffectSource({ state: ready, img: state.item.img, worldTime: game.time.worldTime, initiative: startInitiative(actor), moduleId: MODULE_ID, weaponId, ammoId, coreId: CORE_ID, ...(targets ? { uses: uses ?? 1, targets } : {}) })]);
    // (A Strike that already hit: its riders on the creature struck now, Grisly Scythe's Sickened 1 — 2026-10-27.)
    const struck = state.plan.strike?.hit ? await hitRiders(ready, actor, weaponId) : null;
    const next = { ...ready, status: "applied", results: [`${strikeHint(ready.plan, state.user.name, { uses })}${old.length ? " (The one readied before is gone.)" : ""}`, ...(struck ? [struck] : [])] };
    return message.update({ content: strikeCardHTML(next, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: next });
}

// Its riders for an attack already rolled (src/compiler/trigger-readings.js, Grisly Scythe's critical hit): its user's latest attack roll with
// the weapon in the recent chat, a hit, that degree's row on its target (scripts/foundry.js applyRiders) — a line of what was applied, or why not.
async function hitRiders(state, actor, weaponId) {
    const rows = state.plan.resolution?.outcomes ?? {};
    if (!Object.values(rows).some((row) => (row?.effects ?? []).length || (row?.noteEffects ?? []).length)) return null;
    const latest = (game.messages?.contents ?? []).slice(-12).reverse().find((entry) => entry.actor?.uuid === actor.uuid && entry.flags?.pf2e?.context?.type === "attack-roll" && (!weaponId || (entry.flags.pf2e.context.options ?? []).includes(`item:id:${weaponId}`)));
    const context = latest?.flags?.pf2e?.context;
    if (!context || !["success", "criticalSuccess"].includes(context.outcome)) return "No hit with it in the recent chat: apply its riders by hand.";
    const targetUuid = context.target?.token ?? latest.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    if (!targetToken?.actor) return "Its hit had no target: apply its riders by hand.";
    const lines = await applyRiders({ plan: state.plan, degree: context.outcome, user: state.user, target: entryOf(targetToken.object ?? targetToken, targetToken.actor), item: state.item });
    return (lines ?? []).filter(Boolean).join("; ") || null;
}

// (A readied Strike never made, Flashblade's Prepare Flash: its Effect gone with its time, the activation's use given back — on the active GM's
// client.)
export function setUpReadiedRefund() {
    Hooks.on("deleteItem", (item) => {
        const rider = item?.type === "effect" ? item.flags?.[MODULE_ID]?.[MODULE_KEY] : null;
        if (!rider?.plan?.strike?.readied || rider.made || !item.actor || !isActiveGM()) return;
        refundUse(rider, item.actor).then((refunded) => refunded && ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: item.actor }), content: `<p><strong>${escape(rider.item?.name ?? "The item")}</strong>: its readied Strike wasn't made, so the activation's use is given back.</p>` })).catch((error) => console.error(`${MODULE_ID} | readied refund`, error));
    });
}

// The activation's use given back on its item's record (scripts/activations.js): true when there was one.
async function refundUse(rider, actor) {
    const item = rider.item?.uuid ? await fromUuid(rider.item.uuid).catch(() => null) : null;
    const index = rider.plan.item?.activation?.index;
    const frequency = rider.plan.trigger?.frequency ?? rider.plan.item?.activation?.frequency ?? null;
    if (!item || index === undefined || index === null || !frequency?.max) return false;
    const record = item.getFlag(MODULE_ID, USES) ?? {};
    const next = withoutUse(record, index, frequency, now(actor));
    if (next === record || JSON.stringify(next) === JSON.stringify(record)) return false;
    await item.setFlag(MODULE_ID, USES, next);
    return true;
}

// The second Strike's damage, at the outcome of the one roll: PF2e's Strike of that weapon, its damage (or critical) roll and message.
export async function secondStrikeDamage(actor, message, outcome, rider) {
    const weaponId = rider.weaponId ?? message.item?.id ?? null;
    const strike = (actor?.system?.actions ?? []).find((action) => action?.type === "strike" && (weaponId ? action.item?.id === weaponId : true) && typeof action.damage === "function");
    if (!strike) {
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p><strong>${escape(rider.item.name)}</strong>: roll the second Strike's damage by hand (no Strike of it on ${escape(actor?.name)}).</p>` });
        return null;
    }
    // (No damage dialog: PF2e reads it from the event, Shift flipping the user's setting.)
    const event = { shiftKey: Boolean(game.user?.settings?.showDamageDialogs), ctrlKey: false, metaKey: false };
    return outcome === "criticalSuccess" ? strike.critical({ event }) : strike.damage({ event });
}

// One Strike of the readied ones used: the Effect gone with the last, else one fewer left.
async function useOne(actor, effect, rider) {
    // (Every Strike for a while, strike.every — Nightmare Cudgel's minute: kept till its time is up, its damage roll's wait over.)
    if (rider.plan?.strike?.every) return effect.update({ [`flags.${MODULE_ID}.${MODULE_KEY}.awaiting`]: false });
    const left = (Number(rider.uses) || 1) - 1;
    // (A readied one made: marked so, so that its going isn't taken for its time running out — setUpReadiedRefund.)
    if (left <= 0 && rider.plan?.strike?.readied) await effect.update({ [`flags.${MODULE_ID}.${MODULE_KEY}.made`]: true });
    if (left <= 0) return actor.deleteEmbeddedDocuments("Item", [effect.id]);
    return effect.update({ [`flags.${MODULE_ID}.${MODULE_KEY}.uses`]: left, [`flags.${MODULE_ID}.${MODULE_KEY}.awaiting`]: false });
}

const expiredEffect = (effect) => Boolean(effect?.isExpired || effect?.system?.expired || effect?._source?.system?.expired);

// PF2e's attack roll by a creature with a readied Strike: its riders on a hit, spent either way — after the hit's damage
// roll when its Effect gives that roll something. PF2e's damage roll then spends it (an item whose Strike already hit
// readies the damage roll alone).
export async function strikeWithRider(message) {
    const context = message?.flags?.pf2e?.context;
    if (context?.type === "damage-roll") return damageWithRider(message);
    if (context?.type !== "attack-roll" || !context.outcome) return;
    const actor = message.actor;
    // (2026-12-20, Astra's full Item review spec 4: an expired readying — PF2e's isExpired or system.expired, kept with automatic removal
    // off — does nothing, and is removed.)
    const readied = (actor?.itemTypes?.effect ?? []).filter((entry) => entry.flags?.[MODULE_ID]?.[MODULE_KEY]);
    const stale = readied.filter(expiredEffect);
    if (stale.length) await actor.deleteEmbeddedDocuments?.("Item", stale.map((entry) => entry.id)).catch(() => null);
    const effect = readied.find((entry) => !expiredEffect(entry));
    if (!effect) return;
    const rider = effect.flags[MODULE_ID][MODULE_KEY];
    const options = context.options ?? [];
    const what = riderFor(rider.plan, { ranged: options.includes("item:ranged") && !options.includes("item:melee"), outcome: context.outcome, options, weaponId: rider.weaponId ?? null, ammoId: rider.ammoId ?? null });
    if (!what || what === "keep") return;
    // (Several at once, src/compiler/volley.js: each at a creature it hasn't struck — against each creature in an area, one of those targeted
    // when it was readied; a Strike at another isn't one of them. Each one made deals its user that damage, Caress of the Great Serpent's.)
    const volley = rider.plan.strike?.volley;
    // (One attack roll at several, Hippopotamus Klar's: its degree against each other creature targeted when it was readied, said first — the
    // rolled target's own riders follow as for any Strike.)
    if (volley?.oneRoll) {
        const at = context.target?.token ?? message.flags?.pf2e?.target?.token ?? null;
        const roll = message.rolls?.[0];
        const natural = roll?.dice?.[0]?.total ?? null;
        // (Its natural 20 only the first target's, Penetrating Ammunition's line — the creature rolled at: the others without it, 2026-10-28.)
        const theirs = volley.oneRoll.naturalFirst && Number(natural) === 20 ? null : natural;
        const others = await Promise.all((rider.targets ?? []).filter((uuid) => uuid !== at).map((uuid) => fromUuid(uuid).catch(() => null)));
        const said = others.filter(Boolean).map((token) => {
            const degree = degreeAgainst({ total: roll?.total, natural: theirs, dc: token.actor?.attributes?.ac?.value ?? token.actor?.system?.attributes?.ac?.value });
            return `${token.name}: ${degree ? degreeWords(degree) : "compare the roll to its AC by hand"}`;
        });
        if (said.length) await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p><strong>${escape(rider.item.name)}</strong>: the same attack roll (${escape(roll?.total ?? "?")}) — ${escape(said.join("; "))}. One damage roll for all: apply it to each one hit (double to one critically hit).</p>` });
    } else if (volley) {
        const at = context.target?.token ?? message.flags?.pf2e?.target?.token ?? null;
        const struck = rider.struck ?? [];
        const outside = Boolean(at) && (rider.targets ?? []).length > 0 && !rider.targets.includes(at);
        const again = Boolean(at) && struck.includes(at) && Boolean(volley.different || volley.each);
        if (outside || again) {
            await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p><strong>${escape(rider.item.name)}</strong>: ${again ? "that creature was already struck by it" : "that creature isn't one of those targeted for it"}, so this Strike isn't one of them (nothing spent).</p>` });
            return;
        }
        if (at) await effect.update({ [`flags.${MODULE_ID}.${MODULE_KEY}.struck`]: [...struck, at] });
        if (volley.selfDamage) await volleyDamage(actor, rider, volley.selfDamage);
        // (Two Strikes on one roll, Coldstar Pistols': on a hit, the second Strike's damage rolled too — PF2e's own damage roll for that weapon.)
        if (volley.twin && what === "hit") await secondStrikeDamage(actor, message, context.outcome, rider);
    }
    // (Only a living creature carries it, Ghoul Stiletto's "the next living target struck", src/compiler/hit-auras.js: a hit at an undead or a
    // construct, PF2e's mode of being, isn't the one — nothing spent.)
    if (rider.plan.strike?.livingOnly && what === "hit") {
        const at = context.target?.token ?? message.flags?.pf2e?.target?.token ?? null;
        const struck = at ? await fromUuid(at).catch(() => null) : null;
        const mode = struck?.actor?.modeOfBeing;
        if (mode && mode !== "living") {
            await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(struck.name ?? struck.actor.name)} isn't living (${escape(mode)}), so it doesn't take; the next living creature hit does (nothing spent).</p>` });
            return;
        }
    }
    // (Splash for this Strike, the splash trait's — Jistkan War Crossbow's, Drake Rifle's: the creatures within 5 feet of the target take it
    // on a hit, PF2e's damage roll giving the target its own, and the target too on a failure — the bomb card's splash list, ticked, its
    // Apply that splash damage.)
    if (rider.plan.strike?.splash && ["criticalSuccess", "success", "failure"].includes(context.outcome)) await postStrikeSplash({ message, context, rider });
    if (rider.plan.strike?.instead) return strikeInstead({ message, context, actor, effect, rider, what });
    // (A failure that deals the weapon's own dice, Brutal Finish's: that many of the Strike's weapon's dice, of its type, as damage in place.)
    // (Half its extra damage on a failure, Energizing Lattice's: the ability module's card at half.)
    if (what === "failure" && rider.plan.strike?.failHalf) return strikeInstead({ message, context, actor, effect, rider: { ...rider, plan: { ...rider.plan, strike: { ...rider.plan.strike, instead: { hit: null, failure: { ...rider.plan.strike.failHalf, multiplier: 0.5 } } } } }, what });
    if (what === "failure" && rider.plan.strike?.failDice) {
        const weapon = message.item ?? (message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null);
        const die = weapon?.system?.damage?.die;
        const type = weapon?.system?.damage?.damageType;
        // (And a feat's own die, Iron Cudgel's with Brutal Finish: when its user has that feat.)
        const featDie = rider.plan.strike.featDie;
        const count = rider.plan.strike.failDice + (featDie && actor?.rollOptions?.all?.[`feat:${featDie.slug}`] ? featDie.diceNumber : 0);
        if (die && type) return strikeInstead({ message, context, actor, effect, rider: { ...rider, plan: { ...rider.plan, strike: { ...rider.plan.strike, instead: { hit: null, failure: { formula: `${count}${die}`, type } } } } }, what });
        await useOne(actor, effect, rider);
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id), content: `<p><strong>${escape(rider.item.name)}</strong>: the Strike failed — ${count} of the weapon's damage dice at its target (by hand).</p>` });
        return;
    }
    // (Weapon Shot's striking rune counts: the damage roll's dice are its; so does flat splash damage, Jistkan War Crossbow's, and
    // a precious material, Quicksilver Cloak's silver.)
    const rolled = addsToDamage(rider.plan);
    // (A hit whose damage roll the Effect adds to: kept for it.)
    if (what === "hit" && rolled) await effect.update({ [`flags.${MODULE_ID}.${MODULE_KEY}.awaiting`]: true });
    else await useOne(actor, effect, rider);
    // (Its dice only when the roll itself was a critical hit, Pham Lê Ngọc's Ceremonial Sword's: the roll option they wait for, on the Effect
    // before its damage roll — src/live/strike-card.js rolledCriticalRules, 2026-10-28.)
    const rolledCritical = what === "hit" && rolled ? rolledCriticalRules(rider.plan, context, effect.toObject?.().system?.rules ?? effect.system?.rules ?? []) : null;
    if (rolledCritical) await effect.update({ "system.rules": rolledCritical });
    const speaker = ChatMessage.getSpeaker({ actor });
    if (what === "spend") {
        // (Hydra Head Club's: a miss gives the activation's use back on the item's record.)
        const refunded = rider.plan.strike?.missRefund ? await refundUse(rider, actor) : false;
        await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: the Strike missed; it's spent.${refunded ? " The activation doesn't count against its frequency: its use is given back." : ""}</p>` });
        return;
    }
    // (A second Strike card after the hit, Splithead Bow's Five-Headed Arrow: its pieces' one roll at the others its user targets then.)
    const then = rider.plan.strike?.thenStrike;
    if (then && what === "hit") {
        const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
        await postStrikeCard({ message: null, plan: then, used: { data: { name: then.source?.name ?? rider.item.name, uuid: rider.item.uuid ?? null, img: rider.item.img ?? null } }, actor, token: sourceToken?.object ?? sourceToken });
    }
    // (A maneuver after the hit, Iron Cube's Trip: its own card, PF2e's action at the creature the Strike hit — still targeted.)
    const follow = rider.plan.strike?.follow;
    if (follow && what === "hit") {
        const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
        // (A feat's die for its damage, Iron Cube's Slam Down: the Strike's weapon's, when bigger and its user has the feat.)
        const weapon = follow.featDie ? message.item ?? (message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null) : null;
        const plan = follow.featDie ? withFeatDie(follow, { hasFeat: Boolean(actor?.rollOptions?.all?.[`feat:${follow.featDie.slug}`]), weaponDie: weapon?.system?.damage?.die ?? null }) : follow;
        await postActionCard({ message: null, plan, used: { data: { name: rider.item.name, uuid: rider.item.uuid ?? null } }, actor, token: sourceToken?.object ?? sourceToken });
    }
    // (Temporary Hit Points from the damage the hit deals, Reaper's Toll's Reaper's Claim — src/compiler/strike-damage.js: the creature hit marked
    // before its damage roll, scripts/drain.js giving its user that share of what the damage takes off it, after its resistances.)
    const drained = rider.plan.strike?.drain && what === "hit" ? await drainOnHit({ drain: rider.plan.strike.drain, message, context, actor, rider }) : null;
    // (Nothing for the target on this degree: the hit, and what its damage roll adds. A zone on the hit is something — 2026-10-28, Godsbreath Bow's.)
    const row = rider.plan.resolution?.outcomes?.[context.outcome];
    // (A note for the creature hit counts: Magekiller Bullet's curse.)
    if (!rider.plan.strike?.save && !rider.plan.strike?.zone && !(rider.plan.ifTarget ?? []).length && !rider.plan.strike?.cast && !rider.plan.strike?.counteract && !rider.plan.strike?.recover?.[context.outcome] && !(rider.plan.strike?.around ?? []).length && !(row?.effects ?? []).length && !(row?.modifiers ?? []).length && !row?.forcedMovement && !(row?.noteEffects ?? []).length) {
        const adds = (rider.plan.strike?.damage ?? []).map((entry) => `+${dieText(entry)}`).join(", ");
        await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: the Strike hit${adds ? `; its damage roll adds ${escape(adds)}` : ""}${follow ? `; its ${escape(follow.action?.name ?? "maneuver")} card follows` : ""}${drained ? `; ${escape(drained)}` : ""}.</p>` });
        return;
    }
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    if (!targetToken?.actor) {
        await ChatMessage.create({ speaker, whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id), content: `<p><strong>${escape(rider.item.name)}</strong>: the Strike hit, but had no target; apply its riders by hand.</p>` });
        return;
    }
    const target = entryOf(targetToken.object ?? targetToken, targetToken.actor);
    // (Its Prone only for a creature on the ground, Drake Shot's: src/live/if-target.js.)
    const elevation = Number(targetToken.document?.elevation ?? targetToken.elevation) || 0;
    // (A rider of its own only for some creatures, Awakened Adamantine Shot's Off-Guard at a construct or one adamantine gets past: the target's
    // own plan, src/live/if-target.js.)
    // (Two of its kinds at once, a golem adamantine gets past: its Off-Guard once.)
    const once = (plan) => ({ ...plan, resolution: { ...plan.resolution, outcomes: Object.fromEntries(Object.entries(plan.resolution?.outcomes ?? {}).map(([degree, row]) => [degree, row?.effects ? { ...row, effects: row.effects.filter((effect, index) => row.effects.findIndex((other) => JSON.stringify(other) === JSON.stringify(effect)) === index) } : row])) } });
    const own = (rider.plan.ifTarget ?? []).length ? once(planFor(rider.plan, targetToken.actor) ?? rider.plan) : rider.plan;
    const lines = await applyRiders({ plan: withoutAloftProne(own, elevation), degree: context.outcome, user: rider.user, target, item: rider.item });
    // (Its persistent damage of some types ended on this degree, Extinguishing Ball's: PF2e's conditions deleted — all of them, or one.)
    const recovery = rider.plan.strike?.recover?.[context.outcome];
    if (recovery) lines.push(...await recover(targetToken.actor, target.name, recovery));
    if (drained) lines.push(drained);
    // (Pulled out of the creature it hit, Beacon Shot's Athletics check: the end-early card, scripts/end-early.js.)
    if (rider.plan.strike?.endEarly && ["success", "criticalSuccess"].includes(context.outcome)) await postEndEarlyAt({ endEarly: rider.plan.strike.endEarly, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, user: rider.user, creatures: [{ actorUuid: targetToken.actor.uuid, tokenUuid: targetToken.uuid, name: target.name }] }).catch((error) => console.error(`${MODULE_ID} | end early`, error));
    if (rider.plan.strike?.groundedProne && elevation > 0) lines.push(`${target.name} isn't on the ground: it doesn't fall Prone`);
    // (A critical hit's harder save, Blister Ammunition's: its DC then.)
    const plain = rider.plan.strike?.save;
    const harder = plain && rider.plan.strike.criticalDC && context.outcome === "criticalSuccess" ? { ...plain, resolution: { ...plain.resolution, check: { ...plain.resolution.check, against: { ...plain.resolution.check.against, value: rider.plan.strike.criticalDC } } } } : plain;
    // (Shot from a weapon with that property rune, Storm Arrow's shock: its DC then.)
    const runeDC = harder ? rider.plan.strike.runeDC : null;
    const bow = runeDC ? message.item ?? (message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null) : null;
    const runed = runeDC && (bow?.system?.runes?.property ?? []).includes(runeDC.rune) ? { ...harder, resolution: { ...harder.resolution, check: { ...harder.resolution.check, against: { ...harder.resolution.check.against, value: runeDC.dc } } } } : harder;
    // (After a critical hit only its critical success escapes, Rhino Shot's: the failure's conditions on the success row too.)
    const worsened = runed && (rider.plan.strike.criticalWorse ?? []).length && context.outcome === "criticalSuccess" ? criticalWorse(runed, rider.plan.strike.criticalWorse) : runed;
    // (After a critical hit, a penalty to the save, Blindpepper Bolt's: the core's own save bonus.)
    const worse = worsened && rider.plan.strike.criticalSaveBonus && context.outcome === "criticalSuccess" ? { ...worsened, resolution: { ...worsened.resolution, check: { ...worsened.resolution.check, bonus: rider.plan.strike.criticalSaveBonus } } } : worsened;
    // (Its conditions longer after a critical hit, Rattling Bolt's 1 minute: each of the save's rows' times then, src/compiler/strikes.js.)
    const longer = worse && rider.plan.strike.criticalTime && context.outcome === "criticalSuccess" ? criticalTimed(worse, rider.plan.strike.criticalTime) : worse;
    // (Pulled free at a harder DC after a critical hit, Antler Arrow's: its end-early card's tick set, the archer's specialization the card's to untick.)
    const timed = longer?.endEarly?.how?.criticalDC && context.outcome === "criticalSuccess" ? { ...longer, endEarly: { ...longer.endEarly, critical: true } } : longer;
    // (The save only for a creature its damage harms, Gravebane Ammunition's void healing: no card for another.)
    const fits = !rider.plan.strike?.saveOnly || voidHealed(targetToken.actor);
    if (timed && !fits) lines.push(`${target.name} hasn't void healing: no save.`);
    // (A square within the weapon's first range increment, Juxtaposition Ammunition's teleport: that weapon's, src/compiler/placed.js.)
    const weapon = timed?.placed?.nearSource === "weapon-range" ? message.item ?? (message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null) : null;
    const ranged = timed?.placed?.nearSource === "weapon-range" ? { ...timed, placed: { ...timed.placed, nearSource: Number(weapon?.system?.range) || null } } : timed;
    // (A rider only for some creatures, Rattling Bolt's undead's lifesense: the target's own plan, src/live/if-target.js.)
    const save = fits && ranged ? planFor(ranged, targetToken.actor) : null;
    // (A kind immune to it, src/live/if-target.js: the GM told — 2026-11-11.)
    if (fits && ranged && !save) noticeImmunity({ actor: targetToken.actor, token: targetToken, blocked: `${rider.item.name}'s save`, why: "immune by its kind" });
    // (No damage on the hit, Juxtaposition Ammunition's "it doesn't deal the Strike's normal damage": said, for its damage roll.)
    if (rider.plan.strike?.noDamage) lines.unshift(`${target.name} takes none of the Strike's damage (don't roll it)`);
    if (save) {
        const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
        const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
        if (postCard) {
            await postCard({ plan: save, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, sourceActor: actor, sourceToken, tokens: [targetToken.object ?? targetToken], cause: `${rider.item.name} hit` });
            lines.push(`${target.name}: its save card follows.`);
        } else lines.push(`${target.name}: ${saveText(save)} (roll it by hand).`);
    }
    // (Saves for the creatures around the one hit, src/compiler/hit-around.js — Dispersing Bullet's push, Singularity Ammunition's pull and
    // blast: each save card at the creatures within that distance of it, and it too when the text says.)
    for (const entry of rider.plan.strike?.around ?? []) {
        const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
        const near = creaturesNear(targetToken, entry.radius).map((other) => canvas.tokens.placeables.find((placeable) => placeable.document.uuid === other.tokenUuid)).filter(Boolean);
        const tokens = [...(entry.includeTarget ? [targetToken.object ?? targetToken] : []), ...near];
        if (!tokens.length) {
            lines.push(`no creature within ${entry.radius} feet of ${target.name}`);
            continue;
        }
        const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
        if (postCard) {
            // (Pushed from or pulled toward the creature hit, not its attacker: the ability module's moveFrom, ability 0.9.2.)
            await postCard({ plan: entry.plan, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, sourceActor: actor, sourceToken, tokens, cause: `${rider.item.name} hit ${target.name}`, ...(entry.moveFrom === "target" ? { moveFrom: targetToken.document?.uuid ?? targetToken.uuid } : {}) });
            lines.push(`${saveText(entry.plan)} for ${tokens.length} creature${tokens.length === 1 ? "" : "s"} within ${entry.radius} feet of ${target.name}`);
        } else lines.push(`${saveText(entry.plan)} for the creatures within ${entry.radius} feet of ${target.name} (roll it by hand)`);
    }
    // (An aura on the creature hit, src/compiler/hit-auras.js — Ghoul Stiletto's stench: the ability module's zone on its token. Or, zoneAt
    // "target" (2026-10-28, Godsbreath Bow's vortex): its user's zone where the creature hit stands, not attached to it — made by the user.)
    const zone = rider.plan.strike?.zone;
    if (zone) {
        const startZone = game.modules.get(ABILITY_ID)?.api?.live?.startZone;
        const at = rider.plan.strike.zoneAt === "target";
        const userToken = at ? message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null) : null;
        const struck = targetToken.document ?? targetToken;
        if (startZone && at) {
            await startZone({ item: { name: rider.item.name, uuid: rider.item.uuid ?? null, actor }, plan: { builtin: "zone", source: rider.plan.source, zone }, sourceToken: userToken, at: { token: { id: struck.id, x: struck.x, y: struck.y, width: struck.width, height: struck.height, shape: struck.shape }, scene: struck.parent } });
            lines.push(`its ${zone.area.value}-foot area around ${target.name}`);
        } else if (startZone) {
            await startZone({ item: { name: rider.item.name, uuid: rider.item.uuid ?? null, actor }, plan: { builtin: "zone", source: rider.plan.source, zone }, sourceToken: targetToken });
            lines.push(`${target.name}: its ${zone.area.value}-foot aura is on its token`);
        } else lines.push(`${target.name}: mark its ${zone.area.value}-foot ${at ? "area" : "aura"} by hand`);
    }
    // (A spell cast at the creature hit: the spell module's, its own save at the item's DC — Stone Bullet's Petrify.)
    const cast = rider.plan.strike?.cast;
    if (cast) {
        const castFromItem = game.modules.get(SPELL_ID)?.api?.castFromItem;
        const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
        // (Its save of its own first, its hit for the spell's attack: castFromItem's saveFirst and attackDegree, spell module 2026-10-16.)
        const options = game.modules.get(SPELL_ID)?.api?.castFromItemOptions ?? [];
        const needs = [cast.saveFirst ? "saveFirst" : null, cast.attackFromHit ? "attackDegree" : null].filter(Boolean);
        const byHand = `${target.name}: cast ${cast.name}${cast.rank ? ` at rank ${cast.rank}` : ""}${cast.dc ? `, DC ${cast.dc}` : ""}${cast.saveFirst ? ` if it fails a DC ${cast.saveFirst.dc} ${cast.saveFirst.statistic} save` : ""}${cast.attackFromHit ? ", the hit for its attack roll" : ""} by hand`;
        if (!castFromItem) lines.push(`${byHand} (PF2e Automatic Spell Resolution isn't active)`);
        else if (needs.some((need) => !options.includes(need))) lines.push(`${byHand} (this version of the spell module can't yet)`);
        else {
            // (Its save worse after a critical hit, Silencing Ammunition's -2 circumstance: an Effect on the creature for that save, gone after.)
            const penalty = cast.saveFirst?.criticalPenalty && context.outcome === "criticalSuccess" && targetToken.actor ? (await targetToken.actor.createEmbeddedDocuments("Item", [{ name: `${rider.item.name}: ${cast.saveFirst.criticalPenalty.value} to this save`, type: "effect", img: "icons/svg/downgrade.svg", system: { rules: [{ key: "FlatModifier", selector: cast.saveFirst.statistic, type: cast.saveFirst.criticalPenalty.type, value: cast.saveFirst.criticalPenalty.value, label: rider.item.name }], duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false } }, flags: { [MODULE_ID]: { criticalSavePenalty: true } } }]).catch(() => []))[0] : null;
            // (Around the creature hit too, Blade of Fallen Stars' Faerie Fire in a 5-foot emanation: every creature within those feet of it.)
            const around = cast.around ? (await Promise.all(creaturesNear(targetToken, cast.around).map((entry) => fromUuid(entry.tokenUuid).catch(() => null)))).filter(Boolean).map((token) => token.object ?? token) : [];
            const result = await castFromItem({ actor, token: sourceToken ?? undefined, spell: cast.uuid, rank: cast.rank ?? undefined, dc: cast.dc ?? undefined, targets: [targetToken.object ?? targetToken, ...around], item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, ...(cast.saveFirst ? { saveFirst: cast.saveFirst } : {}), ...(cast.attackFromHit ? { attackDegree: context.outcome } : {}) });
            if (penalty) await penalty.delete().catch(() => null);
            lines.push(result?.resisted ? `${target.name} resists ${cast.name} (its ${cast.saveFirst?.statistic ?? ""} save${penalty ? `, ${cast.saveFirst.criticalPenalty.value} after the critical hit` : ""})` : `${target.name}: ${cast.name} cast at it${penalty ? ` (its save ${cast.saveFirst.criticalPenalty.value} after the critical hit)` : ""}`);
            // (Ended early by its creature, Silencing Ammunition's tug: the end-early card, scripts/end-early.js.)
            if (!result?.resisted && cast.endEarly) await postEndEarlyAt({ endEarly: cast.endEarly, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, user: { actorUuid: actor.uuid, tokenUuid: sourceToken?.uuid ?? null, name: actor.name }, creatures: [{ actorUuid: targetToken.actor.uuid, tokenUuid: targetToken.uuid, name: target.name }] }).catch((error) => console.error(`${MODULE_ID} | end early`, error));
        }
    }
    // (A counteract check at the hit, Awakened Silver and Cold Iron Shots': the counteract card, or the condition the creature hit gets instead —
    // src/compiler/strike-counteract.js.)
    const hitCounteract = rider.plan.strike?.counteract;
    if (hitCounteract) lines.push(await counteractOnHit(hitCounteract, { rider, actor, targetToken, message }));
    await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(lines.join("; ") || "the Strike hit")}.</p>` });
}

// The creature the Strike hit marked for its user's share of the damage it then takes (src/compiler/strike-damage.js drain) → the hit's line.
async function drainOnHit({ drain, message, context, actor, rider }) {
    const targetUuid = context.target?.token ?? message.flags?.pf2e?.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const share = { 0.5: "half", 2: "twice" }[drain.fraction] ?? `${drain.fraction} times`;
    if (!targetToken?.actor) return `it had no target: ${actor.name} gains ${share} the damage it deals as temporary Hit Points (by hand)`;
    const user = { actorUuid: actor.uuid, tokenUuid: rider.user?.tokenUuid ?? null, name: actor.name };
    const marked = await markDrained(targetToken.actor, drain, { item: { name: rider.item.name, uuid: rider.item.uuid ?? null, img: rider.item.img ?? null }, user }).catch((error) => {
        console.error(`${MODULE_ID} | drain on hit`, error);
        return null;
    });
    const name = targetToken.name ?? targetToken.actor.name;
    return marked ? `the damage roll ${name} takes gives ${actor.name} ${share} of it as temporary Hit Points` : `${actor.name} gains ${share} the damage it deals ${name} as temporary Hit Points (by hand)`;
}

// An Effect's traits, its spell's too (a battle form's polymorph).
const traitsOf = (effect) => {
    const origin = effect.system?.context?.origin?.item ? fromUuidSync?.(effect.system.context.origin.item) : null;
    return [...(effect.system?.traits?.value ?? []), ...(origin?.system?.traits?.value ?? [])];
};

// { counteract, fallback } and the hit → the hit's line. The fallback first: the creature hit, of its traits, with nothing for the card to
// counteract — no polymorph Effect on it (silver), no Effect of its on another creature on the scene (cold iron) — gets its condition instead.
async function counteractOnHit({ counteract, fallback = null }, { rider, actor, targetToken, message }) {
    const struck = targetToken.actor;
    const traits = [...(struck.traits ?? new Set(struck.system?.traits?.value ?? []))];
    const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
    const item = { name: rider.item.name, uuid: rider.item.uuid ?? null };
    const user = { actorUuid: actor.uuid, tokenUuid: sourceToken?.uuid ?? null, name: actor.name };
    const kind = fallback ? fallback.traits.find((trait) => traits.includes(trait)) : null;
    if (kind) {
        const others = () => (canvas.scene?.tokens ?? []).some((token) => token.actor && token.actor.uuid !== struck.uuid && (token.actor.itemTypes?.effect ?? []).some((effect) => effect.system?.context?.origin?.actor === struck.uuid));
        const has = fallback.unless === "polymorph-on-it" ? (struck.itemTypes?.effect ?? []).some((effect) => traitsOf(effect).includes("polymorph")) : others();
        if (!has) {
            await struck.createEmbeddedDocuments("Item", [afterEndsEffectSource({ slug: fallback.slug, value: fallback.value, duration: fallback.duration }, { item, user, worldTime: game.time.worldTime, initiative: startInitiative(struck), moduleId: MODULE_ID })]);
            return `${struck.name} is ${fallback.slug} ${fallback.value} for ${fallback.duration.value} ${fallback.duration.value === 1 ? fallback.duration.unit.replace(/s$/, "") : fallback.duration.unit} instead (a ${kind} ${fallback.unless === "polymorph-on-it" ? "with no polymorph effect on it" : "with no effect on another creature"})`;
        }
    }
    const drinkers = counteract.at === "target" ? [entryOf(targetToken.object ?? targetToken, struck)] : creaturesNear(targetToken, 500).filter((entry) => entry.actorUuid !== struck.uuid);
    if (!drinkers.length) return `${struck.name}: no creature to counteract on (by hand)`;
    await postCounteractAt({ counteract: { ...counteract, struckTraits: traits, ...(counteract.origin === "target" ? { originActorUuid: struck.uuid } : {}) }, item, user, drinkers });
    return `${struck.name}: its counteract card follows`;
}

// A volley's damage to its user for a Strike made (Caress of the Great Serpent's 1d6 piercing): rolled and taken.
async function volleyDamage(actor, rider, damage) {
    const speaker = ChatMessage.getSpeaker({ actor });
    const DamageRoll = damageRollClass();
    if (!DamageRoll) {
        await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(actor.name)} takes ${escape(damage.formula)} ${escape(damage.type)} damage for that Strike (by hand).</p>` });
        return;
    }
    const roll = await new DamageRoll(`(${damage.formula})[${damage.type}]`).evaluate();
    await actor.applyDamage({ damage: roll, token: actor.getActiveTokens?.(true, true)?.[0] ?? undefined });
    await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(actor.name)} takes ${roll.total} ${escape(damage.type)} damage for that Strike.</p>` });
}

// Damage in place of the weapon's (Big Rock Bullet's): spent by the attack roll, which posts that degree's damage at the target on
// the ability module's card.
async function strikeInstead({ message, context, actor, effect, rider, what }) {
    await useOne(actor, effect, rider);
    const speaker = ChatMessage.getSpeaker({ actor });
    const plan = what === "spend" ? null : insteadDamagePlan(rider.plan, context.outcome);
    if (!plan) {
        await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: the Strike critically missed; it's spent.</p>` });
        return;
    }
    const entry = context.outcome === "failure" ? rider.plan.strike.instead.failure : rider.plan.strike.instead.hit;
    const amount = `${entry.multiplier === 0.5 ? "half of " : ""}${entry.formula} ${entry.type}${context.outcome === "criticalSuccess" ? ", doubled" : ""}`;
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
    if (!targetToken?.actor || !postCard) {
        await ChatMessage.create({ speaker, whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id), content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(amount)} damage in place of the weapon's${targetToken?.actor ? "" : ", but the Strike had no target"}; roll it by hand.</p>` });
        return;
    }
    const sourceToken = message.token ?? (rider.user.tokenUuid ? await fromUuid(rider.user.tokenUuid).catch(() => null) : null);
    await postCard({ plan, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, sourceActor: actor, sourceToken, tokens: [targetToken.object ?? targetToken], cause: `${rider.item.name} ${context.outcome === "failure" ? "missed" : "hit"}` });
    await ChatMessage.create({ speaker, content: `<p><strong>${escape(rider.item.name)}</strong>: ${escape(targetToken.name ?? targetToken.actor.name)} takes ${escape(amount)} damage in place of the weapon's; its card follows.</p>` });
}

// PF2e's damage roll of a Strike by a creature whose readied Strike carries extra dice: that Strike's damage is rolled, so
// it's spent (with its Effect's rules in the roll). The item's own weapon must be the one rolled.
// (And the damage bonuses and rune dice off of 2026-10-27, strike.flat and strike.runeDice — Morphing Weapon's Weigh, Minotaur Chair's prone foe —:
// its readied Strike kept for the damage roll, so PF2e's roll gets them. And resistance ignored in part, Awakened Adamantine Shot's: the core's
// entry on that Effect, which the damage roll must find there.)
// (And its weapon's traits changed and a wider splash, Ice Zuggle Orb's after a spell — 2026-10-28: the damage roll must carry them, the
// splash card reading its splash-radius option.)
const addsToDamage = (plan) => Boolean((plan.strike?.damage ?? []).length || plan.strike?.alteration || plan.strike?.withoutRune || plan.strike?.material || plan.strike?.runes?.striking || plan.strike?.splash || (plan.strike?.flat ?? []).length || (plan.strike?.runeDice ?? []).length || plan.strike?.ignoreResistance || plan.strike?.traits || plan.strike?.splashRadius);
async function damageWithRider(message) {
    const context = message.flags.pf2e.context;
    if (context.sourceType !== "attack") return;
    const actor = message.actor;
    const effect = (actor?.itemTypes?.effect ?? []).find((entry) => entry.flags?.[MODULE_ID]?.[MODULE_KEY] && !expiredEffect(entry));
    if (!effect) return;
    const rider = effect.flags[MODULE_ID][MODULE_KEY];
    if (!addsToDamage(rider.plan)) return;
    const options = context.options ?? [];
    if (rider.weaponId && !options.includes(`item:id:${rider.weaponId}`)) return;
    if (rider.plan.strike?.unarmed && !options.includes("item:category:unarmed")) return;
    // (Only a weapon of that base, and of its range, as the attack roll's side has it (riderFor): another weapon's damage roll doesn't spend
    // a Power Gauntlet's readied Strike — found by the 2026-10-29 case writers.)
    if (rider.plan.strike?.base && !options.includes(`item:base:${rider.plan.strike.base}`)) return;
    const ranged = options.includes("item:ranged") && !options.includes("item:melee");
    if ((rider.plan.strike?.range === "melee" && ranged) || (rider.plan.strike?.range === "ranged" && !ranged)) return;
    // (Another ammunition's damage roll, as its attack roll: not this one's — 2026-10-27.)
    if (rider.ammoId && options.some((option) => /(?:^|:)ammo:id:/.test(option)) && !options.some((option) => option === `ammo:id:${rider.ammoId}` || option.endsWith(`:ammo:id:${rider.ammoId}`))) return;
    await useOne(actor, effect, rider);
}

// The bomb card for a Strike's splash: the creatures within 5 feet of its target (and the target, on a failure), the splash its Apply deals.
async function postStrikeSplash({ message, context, rider }) {
    const targetUuid = context.target?.token ?? message.flags?.pf2e?.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    if (!targetToken?.actor) return;
    const near = creaturesNear(targetToken, 5);
    if (!near.length && context.outcome !== "failure") return;
    const splash = rider.plan.strike.splash;
    const state = createBombCard({ plan: { source: rider.plan.source ?? null }, item: { name: rider.item.name, uuid: rider.item.uuid ?? null }, user: rider.user, target: entryOf(targetToken.object ?? targetToken, targetToken.actor), outcome: context.outcome, splash: [{ type: splash.damageType, total: splash.value }], near });
    await ChatMessage.create({ content: bombCardHTML(state, { canApply: true }), speaker: ChatMessage.getSpeaker({ actor: message.actor }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// The save's rows with each condition and note Effect lasting the critical hit's time.
function criticalTimed(plan, time) {
    const lasting = { mode: "fixed", value: time.value, unit: time.unit, expiry: "turn-start", anchor: "effect-start" };
    const outcomes = Object.fromEntries(Object.entries(plan.resolution?.outcomes ?? {}).map(([degree, row]) => [degree, row ? { ...row, effects: (row.effects ?? []).map((effect) => (effect?.duration?.mode === "fixed" ? { ...effect, duration: lasting } : effect)) } : row]));
    const ifTarget = (plan.ifTarget ?? []).map((entry) => (entry.noteEffects ? { ...entry, noteEffects: entry.noteEffects.map((note) => (note.duration?.mode === "fixed" ? { ...note, duration: lasting } : note)) } : entry));
    return { ...plan, resolution: { ...plan.resolution, outcomes }, ...(plan.ifTarget ? { ifTarget } : {}) };
}

// Whether vitality damage harms the creature: void healing, or the undead trait.
function voidHealed(actor) {
    const traits = new Set([...(actor?.traits ?? actor?.system?.traits?.value ?? [])]);
    return Boolean(actor?.attributes?.hp?.negativeHealing ?? actor?.system?.attributes?.hp?.negativeHealing) || traits.has("undead");
}
