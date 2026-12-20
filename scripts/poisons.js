// Live play for injury poisons (src/live/poison-card.js): coat a weapon from the
// poison's card, then the weapon's next Strike that hits posts the poison's save
// card on the target (the ability module's api.live.postCard, the affliction
// handed to Pseudo Afflictions as for monster venom); a critical miss wastes it.

import { ATTACKER, MODULE_KEY, afterExposure, createExposureCard, distancePenalty, isOwnSave, createPoisonCard, exposureCardHTML, poisonCardHTML, poisonEffectSource, poisonStrike, poisonableWeapons, coatableWeapons, repeatsLater, saveText, stagedOf, stagePlan, timesOf, withAttackChoice, withCheckChoice, worseSave } from "../src/live/poison-card.js";
import { itemDuration, plainText } from "../src/compiler/rows.js";
import { withDamageChoice } from "../src/compiler/beads.js";
import { scaledPlan } from "../src/compiler/scaled.js";
import { ABILITY_ID, FLAG, MODULE_ID, creaturesNear, entryOf, healCreature, lowerCondition, spaceOf, stateOf, itemRecord } from "./foundry.js";
import { distanceFeet } from "../../pf2e-resolution-core/src/model/grid.js";
import { tokenDistance } from "./token-distance.js";
import { targetGroups } from "../src/live/if-target.js";
import { withoutHitDamage } from "../src/live/scaled.js";
import { withStrikeFormula } from "../src/live/strike-as.js";
import { withWeaponStrike } from "../src/live/self-fighting.js";

import { noticeImmunity } from "./immunity-notice.js";
// A creature's PF2e Immunity to a poison delivered that way (inhaled, ingested, contact, injury) or to poison at all → its words, or null.
export function immuneTo(actor, delivery) {
    const types = new Set((actor?.attributes?.immunities ?? actor?.system?.attributes?.immunities ?? []).map((entry) => String(entry?.type ?? entry)));
    if (delivery && types.has(delivery)) return `${delivery}`;
    return types.has("poison") ? "poison" : null;
}

// (scripts/activations.js's flag of when each activation is usable again: not imported, as that module reaches this one.)
const WAITS = "activationRecharges";

// The poison card, for an injury poison's Use (scripts/live.js has read the item and its plan).
export async function postPoisonCard({ message, plan, used, actor, token }) {
    // (A weapon's own poison or curse for its next hit, src/compiler/hit-delivery.js: that weapon; a talisman's, any of its user's.)
    const all = actor.itemTypes?.weapon ?? [];
    const own = plan.item?.coats === "self" ? all.filter((weapon) => weapon.id === used.data?._id) : [];
    const weapons = plan.item?.coats === "self" && own.length ? coatableWeapons(own) : plan.item?.coats === "any" ? coatableWeapons(all) : poisonableWeapons(all);
    const state = createPoisonCard({
        plan,
        item: { name: used.data.name, uuid: used.data.uuid ?? null, img: used.data.img ?? null, description: used.data.system?.description?.value ?? "" },
        user: entryOf(token, actor),
        weapons
    });
    return ChatMessage.create({ content: poisonCardHTML(state, { canApply: true }), speaker: message?.speaker ?? ChatMessage.getSpeaker({ actor }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

export async function applyPoisonCard(message, { weapon = null } = {}) {
    let state = stateOf(message);
    if (!state || state.kind !== "poison" || state.status !== "open") return null;
    if (Number.isInteger(weapon) && state.weapons[weapon]) state = { ...state, weapon };
    const chosen = state.weapons[state.weapon];
    if (!chosen) throw new Error("There's no weapon to coat.");
    const actor = await fromUuid(state.user.actorUuid).catch(() => null);
    if (!actor) throw new Error(`${state.user.name} isn't there any more.`);
    // One poison on a weapon at a time: a new coat replaces the old.
    const old = (actor.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.[MODULE_KEY]?.weaponId === chosen.id);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((effect) => effect.id));
    const plain = String(state.item.description ?? "").replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1");
    await actor.createEmbeddedDocuments("Item", [poisonEffectSource({ state, weapon: chosen, description: plain, img: state.item.img, worldTime: game.time.worldTime, moduleId: MODULE_ID })]);
    const lines = [`${state.user.name} coats ${chosen.name} with ${state.item.name}${old.length ? " (the poison on it before is gone)" : ""}.`];
    const next = { ...state, status: "applied", results: lines };
    return message.update({ content: poisonCardHTML(next, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: next });
}

// A Strike with a coated weapon: on a hit, the target's save card and the poison spent; a critical miss spends it.
export async function strikeWithPoison(message) {
    const context = message?.flags?.pf2e?.context;
    if (context?.type !== "attack-roll" || !context.outcome) return;
    const actor = message.actor;
    const weaponUuid = message.flags.pf2e.origin?.uuid ?? null;
    const weaponId = weaponUuid?.split(".").at(-1) ?? null;
    const effect = (actor?.itemTypes?.effect ?? []).find((entry) => entry.flags?.[MODULE_ID]?.[MODULE_KEY]?.weaponId === weaponId);
    if (!effect) return;
    const poison = effect.flags[MODULE_ID][MODULE_KEY];
    const what = poisonStrike(context.outcome, { coats: poison.plan?.item?.coats ?? null });
    if (what === "keep") return;
    await actor.deleteEmbeddedDocuments("Item", [effect.id]);
    const speaker = ChatMessage.getSpeaker({ actor });
    if (what === "spend") {
        await ChatMessage.create({ speaker, content: `<p><strong>${poison.item.name}</strong>: the critical miss wastes the poison on ${poison.weaponName}.</p>` });
        return;
    }
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const sourceToken = message.token?.object ?? actor.getActiveTokens?.(true)?.[0] ?? null;
    const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
    if (postCard && targetToken) {
        // (Its rows by the creature's kind first, Necrobinding Serum's undead, as the exposure card's are (src/live/if-target.js); a kind immune
        // to it, or a creature immune to its delivery, no card — found by the 2026-10-28 case writers: a coated weapon's hit used the plan as is.)
        const [group] = targetGroups(poison.plan, [targetToken]);
        const immune = !group?.plan ? "by kind" : immuneTo(targetToken.actor ?? targetToken.object?.actor, "injury");
        if (immune) {
            noticeImmunity({ actor: targetToken.actor ?? targetToken.object?.actor, token: targetToken, blocked: poison.item.name, why: immune === "by kind" ? "immune by its kind" : `immune to ${immune}` });
            // (Full Item review spec 1: a GM-hidden creature's immunity is the GMs' to read.)
            const secret = Boolean(targetToken.hidden ?? targetToken.document?.hidden);
            await ChatMessage.create({ speaker, ...(secret ? { whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id) } : {}), content: `<p><strong>${poison.item.name}</strong>: ${targetToken.name ?? targetToken.actor?.name} is immune to it (${immune}).</p>` });
            return;
        }
        await postCard({ plan: group.plan, item: { name: poison.item.name, uuid: poison.item.uuid ?? null }, sourceActor: actor, sourceToken: sourceToken?.document ?? sourceToken, tokens: [targetToken.object ?? targetToken], cause: `${poison.weaponName} hit` });
        return;
    }
    // (Without the ability module's save card: the GM rolls it.)
    await ChatMessage.create({
        speaker,
        whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id),
        content: `<p><strong>${poison.item.name}</strong>: ${targetToken?.name ?? targetToken?.actor?.name ?? "the target"} is exposed (${saveText(poison.plan)}). Roll its save and apply the stage by hand.</p>`
    });
}

// Contact, inhaled and ingested poisons: a card to expose the creatures its presser targets.
const SECONDS = { rounds: 6, minutes: 60, hours: 3600, days: 86_400 };

export async function postExposureCard({ message, plan, used, actor, token, later = false }) {
    // (A later action used again: open until the item's time is up, "for 1 hour after you imbibe".)
    const text = plainText(used.data.system?.description?.value);
    const repeat = later && repeatsLater(text);
    const time = repeat ? itemDuration(text) : null;
    const until = time ? game.time.worldTime + time.value * (SECONDS[time.unit] ?? 3600) : null;
    // (Its type picked once, each use its next stage — Follypops': src/live/poison-card.js stagedOf.)
    const staged = later ? stagedOf(plan, used.data.system?.description?.value) : null;
    if (staged) plan = { ...plan, notes: undefined };
    const state = createExposureCard({ plan, item: { name: used.data.name, uuid: used.data.uuid ?? null }, user: entryOf(token, actor), later, repeat, until, maxUses: repeat ? timesOf(text) : null, staged, own: plan.ownSave === true || isOwnSave(plan, text), attacker: /\bcreature (?:that|who) touches you\b/i.test(text) ? "touch" : ATTACKER.test(text), attackChoices: plan.ownCheck?.choose ? attackChoices(actor, plan.ownCheck.choose, { atLeast: plan.ownCheck.atLeast ?? null }) : null });
    return ChatMessage.create({ content: exposureCardHTML(state, { canApply: true }), speaker: message?.speaker ?? ChatMessage.getSpeaker({ actor }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// A spellgun's attack modifiers its user has: its best spellcasting entry's spell attack, its best firearm Strike's.
const sign = (value) => (value >= 0 ? `+${value}` : `${value}`);
// (atLeast: the item's own modifier when its text says "or your own spell attack modifier, whichever is higher" — Urn of
// Ashes' +15: the higher of the two, the item's alone with no spell attack.)
export function attackChoices(actor, kinds, { atLeast = null } = {}) {
    const best = (values) => Math.max(...values.map(Number).filter(Number.isFinite));
    const spell = best((actor?.spellcasting?.contents ?? []).map((entry) => entry?.statistic?.check?.mod));
    const firearm = best((actor?.system?.actions ?? []).filter((action) => (action?.item?.group ?? action?.item?.system?.group) === "firearm").map((action) => action.totalModifier));
    // (Its best ranged Strike, for an item that takes "a spell or ranged attack roll", Clockwork Helm.)
    const ranged = best((actor?.system?.actions ?? []).filter((action) => action?.item?.isRanged === true).map((action) => action.totalModifier));
    // (A simple thrown weapon's, an item thrown as a Strike — src/compiler/thrown.js: its user's Dexterity modifier and simple weapon
    // proficiency; a creature with no proficiencies, its best ranged Strike.)
    const rank = Number(actor?.system?.proficiencies?.attacks?.simple?.rank ?? NaN);
    const dex = Number(actor?.system?.abilities?.dex?.mod ?? NaN);
    const thrown = Number.isFinite(rank) && Number.isFinite(dex) ? dex + (rank > 0 ? Number(actor.level ?? 0) + 2 * rank : 0) : NaN;
    // (Its highest proficiency with a ranged weapon, a Bonmuan Swapping Stone's Strike — src/compiler/moving-readings.js — and Deflecting Branch's
    // reflected shot — src/compiler/trigger-readings.js, its kind "proficiency" —, 2026-10-27: its Dexterity
    // modifier and the best of its simple, martial and advanced weapon ranks; a creature with no proficiencies, its best ranged Strike.)
    const ranks = ["simple", "martial", "advanced"].map((category) => Number(actor?.system?.proficiencies?.attacks?.[category]?.rank)).filter(Number.isFinite);
    const top = ranks.length ? Math.max(...ranks) : NaN;
    const proficient = Number.isFinite(top) && Number.isFinite(dex) ? dex + (top > 0 ? Number(actor.level ?? 0) + 2 * top : 0) : NaN;
    // (A simple melee weapon's, Doom Switch's — src/compiler/effect-strike.js: its user's Strength modifier and simple weapon proficiency; a
    // creature with no proficiencies, its best melee Strike.)
    const str = Number(actor?.system?.abilities?.str?.mod ?? NaN);
    const melee = Number.isFinite(rank) && Number.isFinite(str) ? str + (rank > 0 ? Number(actor.level ?? 0) + 2 * rank : 0) : NaN;
    const meleeStrike = best((actor?.system?.actions ?? []).filter((action) => action?.item?.isMelee === true || (action?.item && action.item.isRanged === false)).map((action) => action.totalModifier));
    const choices = [
        ...(kinds.includes("melee") && Number.isFinite(melee) ? [{ kind: "melee", label: `Melee (simple weapon) ${sign(melee)}`, modifier: melee }] : []),
        ...(kinds.includes("melee") && !Number.isFinite(melee) && Number.isFinite(meleeStrike) ? [{ kind: "melee", label: `Melee attack ${sign(meleeStrike)}`, modifier: meleeStrike }] : []),
        ...(kinds.includes("thrown") && Number.isFinite(thrown) ? [{ kind: "thrown", label: `Thrown (simple weapon) ${sign(thrown)}`, modifier: thrown }] : []),
        ...(kinds.includes("thrown") && !Number.isFinite(thrown) && Number.isFinite(ranged) ? [{ kind: "ranged", label: `Ranged attack ${sign(ranged)}`, modifier: ranged }] : []),
        // (A ray aimed as a simple weapon, Miniaturization Device's: the same numbers as a thrown one, 2026-10-28.)
        ...(kinds.includes("simple-ranged") && Number.isFinite(thrown) ? [{ kind: "simple-ranged", label: `Ranged (simple weapon) ${sign(thrown)}`, modifier: thrown }] : []),
        ...(kinds.includes("simple-ranged") && !Number.isFinite(thrown) && Number.isFinite(ranged) ? [{ kind: "ranged", label: `Ranged attack ${sign(ranged)}`, modifier: ranged }] : []),
        ...(kinds.includes("ranged-proficiency") && Number.isFinite(proficient) ? [{ kind: "ranged-proficiency", label: `Ranged (highest proficiency) ${sign(proficient)}`, modifier: proficient }] : []),
        ...(kinds.includes("ranged-proficiency") && !Number.isFinite(proficient) && Number.isFinite(ranged) ? [{ kind: "ranged", label: `Ranged attack ${sign(ranged)}`, modifier: ranged }] : []),
        ...(kinds.includes("proficiency") && Number.isFinite(proficient) ? [{ kind: "proficiency", label: `Ranged attack (best weapon proficiency) ${sign(proficient)}`, modifier: proficient }] : []),
        ...(kinds.includes("proficiency") && !Number.isFinite(proficient) && Number.isFinite(ranged) ? [{ kind: "ranged", label: `Ranged attack ${sign(ranged)}`, modifier: ranged }] : []),
        ...(kinds.includes("spell") && Number.isFinite(spell) ? [{ kind: "spell", label: `Spell attack ${sign(spell)}`, modifier: spell }] : []),
        ...(kinds.includes("firearm") && Number.isFinite(firearm) ? [{ kind: "firearm", label: `Firearm attack ${sign(firearm)}`, modifier: firearm }] : []),
        ...(kinds.includes("ranged") && Number.isFinite(ranged) ? [{ kind: "ranged", label: `Ranged attack ${sign(ranged)}`, modifier: ranged }] : [])
    ];
    if (!Number.isFinite(atLeast)) return choices;
    const own = { kind: "spell", label: `The item's ${sign(atLeast)}`, modifier: atLeast };
    return choices.some((choice) => choice.modifier >= atLeast) ? choices : [own];
}

// targets: the token uuids the presser had targeted.
export async function applyExposureCard(message, { targets = [], damageChoice = null, attackChoice = null, checkChoice = null, scaled = null, critical = false, stagedChoice = null, last = null, gm = false } = {}) {
    let state = stateOf(message);
    if (!state || state.kind !== "expose" || state.status !== "open") return null;
    const original = state;
    // (Its type picked once, the first time, then kept; each use its next stage — Follypops', suite review 12-20.)
    if (state.staged) {
        const choice = Number.isInteger(state.stagedChoice) ? state.stagedChoice : Number.isInteger(stagedChoice) && state.staged.choices[stagedChoice] ? stagedChoice : null;
        if (choice === null) throw new Error("Pick its type first.");
        state = { ...state, stagedChoice: choice };
        const plan = stagePlan(state);
        if (!plan) throw new Error("It was already used up.");
        state = { ...state, plan };
    }
    // (Ebon Marionette's Sustain: the GM's word that the last save failed and its command is spent — or a success, which ends it.)
    if (state.gate === "gm-failed" && state.bound) {
        if (!gm) throw new Error(`the GM confirms ${state.bound.name}'s last save first.`);
        if (last === "succeeded") {
            const over = { ...state, status: "applied", results: [...state.results, `${state.bound.name} succeeded at its save: the hold ends.`].slice(-6) };
            return writeCard(message, original, over, []);
        }
        if (last !== "failed") throw new Error(`say whether ${state.bound.name}'s last save failed (its command spent) or succeeded.`);
    }
    // (The check picked: Twisting Twine's Disarm or Trip.)
    if (Number.isInteger(checkChoice) && state.plan?.checkChoices?.[checkChoice]) state = { ...state, checkChoice };
    // (A spellgun's attack, as picked; with none its user has, the GM rolls it.)
    if (Number.isInteger(attackChoice) && state.attackChoices?.[attackChoice]) state = { ...state, attackChoice };
    if (state.plan?.ownCheck?.choose && !(state.attackChoices ?? []).length) throw new Error(`${state.user.name} has no ${state.plan.ownCheck.choose.includes("simple-ranged") ? "ranged attack to aim it with" : state.plan.ownCheck.choose.some((kind) => kind === "thrown" || kind === "ranged-proficiency") ? "attack to throw it with" : state.plan.ownCheck.choose.includes("proficiency") ? "ranged weapon proficiency or ranged Strike" : state.plan.ownCheck.choose.includes("ranged") ? "spell attack or ranged Strike" : "spell attack or firearm Strike"}: roll ${state.item.name}'s attack by hand.`);
    // (The damage picked: Necklace of Fireballs' bead.)
    if (Number.isInteger(damageChoice) && state.plan?.damageChoices?.[damageChoice]) state = { ...state, damageChoice };
    // (Its damage's amount, typed: Twisting Gale's Strike damage, Conflagration Club's charges.)
    if (state.plan?.scaled && state.step !== "then") {
        const typed = scaled === null || scaled === undefined || scaled === "" ? NaN : Number(scaled);
        if (!Number.isFinite(typed) || typed < 0) throw new Error(`Type the amount (${state.plan.scaled.die ? `1${state.plan.scaled.die} per ${state.plan.scaled.of}` : state.plan.scaled.of}) first.`);
        state = { ...state, scaledAmount: typed };
    }
    // (Until its user's rage ends, Instinct Crown (Dragon)'s: refused once its user isn't raging, and closed — scripts/live.js closes it as the
    // Rage Effect goes.)
    const raging = (actor) => (actor?.itemTypes?.effect ?? []).some((effect) => effect.slug === "effect-rage" || effect.name === "Effect: Rage");
    if (state.plan?.retaliation?.untilRage && !raging(await fromUuid(state.user.actorUuid).catch(() => null))) {
        const over = { ...state, status: "applied", results: [...state.results, `${state.user.name} isn't raging: ${state.item.name}'s retaliation is over.`] };
        await writeCard(message, original, over, []);
        throw new Error(`${state.user.name} isn't raging: ${state.item.name}'s retaliation is over.`);
    }
    // (Its time is up: the card closes.)
    if (state.repeat && Number.isFinite(state.until) && game.time.worldTime >= state.until) {
        const over = { ...state, status: "applied", results: [...state.results, `${state.item.name}'s time is up.`] };
        await writeCard(message, original, over, []);
        throw new Error(`${state.item.name}'s time is up.`);
    }
    // (The drinker's own save: its user's own token — else its token on the scene being viewed.)
    const ownToken = state.own ? state.user.tokenUuid ?? (await fromUuid(state.user.actorUuid).catch(() => null))?.getActiveTokens?.(false, true)?.[0]?.uuid ?? game.scenes?.viewed?.tokens?.find?.((token) => token.actor?.uuid === state.user.actorUuid || token.actorId === state.user.actorUuid?.split(".").at(-1))?.uuid ?? null : null;
    // (None targeted after a gated hit: the creature it struck, src/compiler/strike-gate.js.)
    // (Bound to the creature it took, Ebon Marionette's: none other — suite review 12-20.)
    const chosen = state.own ? [ownToken].filter(Boolean) : Array.isArray(targets) && targets.length ? targets : state.bound ? [state.bound.tokenUuid] : state.plan?.struckToken ? [state.plan.struckToken] : [];
    const tokens = (await Promise.all(chosen.map((uuid) => fromUuid(uuid).catch(() => null)))).filter(Boolean);
    if (!tokens.length) throw new Error(state.bound ? `${state.bound.name} isn't there any more.` : state.own ? `${state.user.name} has no token here.` : "Target the creatures first.");
    if (state.bound && (tokens.length !== 1 || tokens[0].uuid !== state.bound.tokenUuid || (tokens[0].actor?.uuid ?? null) !== state.bound.actorUuid)) throw new Error(`it holds ${state.bound.name} only.`);
    let bindNow = null;
    if (state.plan?.bind && !state.bound) {
        if (tokens.length !== 1) throw new Error("target one creature.");
        // (Its user's token, else its token on the target's scene — a sheet's activation names none.)
        const userActor = await fromUuid(state.user.actorUuid).catch(() => null);
        // (A token named and gone: no other copy of its actor put in its place.)
        const named = state.user.tokenUuid ? await fromUuid(state.user.tokenUuid).catch(() => null) : null;
        if (state.user.tokenUuid && !named) throw new Error(`${state.user.name}'s token isn't there any more.`);
        const from = named ?? tokens[0].parent?.tokens?.find?.((token) => token.actor?.uuid === state.user.actorUuid || (userActor && token.actorId === userActor.id)) ?? null;
        if (!from) throw new Error(`${state.user.name} has no token to measure ${state.plan.bind.within} feet from.`);
        // (A creature, on its user's scene and Level, measured on that scene's own grid — not the GM's view: scripts/token-distance.js.)
        const creature = tokens[0].actor ?? tokens[0].object?.actor;
        if (!creature?.isOfType?.("creature")) throw new Error(`${tokens[0].name ?? creature?.name ?? "That"} isn't a creature.`);
        const feet = tokenDistance(from, tokens[0]);
        if (!Number.isFinite(feet)) throw new Error(`${tokens[0].name ?? creature.name} isn't on ${state.user.name}'s scene and Level.`);
        if (!(feet <= state.plan.bind.within)) throw new Error(`${tokens[0].name ?? creature.name} is ${feet} feet away: within ${state.plan.bind.within} feet only.`);
        bindNow = { tokenUuid: tokens[0].uuid, actorUuid: tokens[0].actor?.uuid ?? null, name: tokens[0].name ?? tokens[0].actor?.name };
    }
    // (No more enemies than its warriors, Spiritual Warhorn's.)
    if (Number(state.plan?.ownCheck?.warriors) > 0 && tokens.length > Number(state.plan.ownCheck.warriors)) throw new Error(`${state.item.name}: target up to ${state.plan.ownCheck.warriors} enemies.`);
    // (A retaliation only for creatures of a trait, a third-party salve's oozes: another refused.)
    const only = state.plan?.retaliation?.only?.traits ?? [];
    const traitsOf = (token) => new Set([...(token.actor?.system?.traits?.value ?? []), ...(token.actor?.traits ?? [])]);
    const unfit = only.length ? tokens.filter((token) => !only.some((trait) => traitsOf(token).has(trait))) : [];
    if (unfit.length) throw new Error(`${unfit.map((token) => token.name ?? token.actor?.name).join(", ")} ${unfit.length === 1 ? "has" : "have"} no ${only.join(" or ")} trait: ${state.item.name}'s retaliation isn't for ${unfit.length === 1 ? "it" : "them"}.`);
    // (A hit against one kind only, Life Salt's undead: another refused — src/compiler/thrown.js plan.onlyAgainst.)
    const against = state.plan?.onlyAgainst?.traits ?? [];
    const otherKind = against.length && state.step !== "then" ? tokens.filter((token) => !against.some((trait) => traitsOf(token).has(trait))) : [];
    if (otherKind.length) throw new Error(`${otherKind.map((token) => token.name ?? token.actor?.name).join(", ")} ${otherKind.length === 1 ? "isn't" : "aren't"} ${against.join(" or ")}: ${state.item.name} works only against ${against.join(" or ")} creatures.`);
    const actor = await fromUuid(state.user.actorUuid).catch(() => null);
    // (Damage as its user's Strike of that slug deals it now, Dinosaur Boots' Trample with the foot its Effect gives: PF2e's formula, each
    // instance its own type — src/live/strike-as.js.)
    // (A weapon fighting on its own, Animated's: its Strike from the weapon's potency and dice — src/live/self-fighting.js.)
    // (Its own numbers already, Feather Token (Whip)'s whip — no weapon item to read: selfFighting.own, 2026-10-28.)
    if (state.plan?.selfFighting && !state.plan.selfFighting.own && state.step !== "then") {
        const weapon = state.item?.uuid ? await fromUuid(state.item.uuid).catch(() => null) : null;
        if (!weapon) throw new Error(`${state.item.name} isn't there any more: roll its Strike by hand.`);
        state = { ...state, plan: withWeaponStrike(state.plan, weapon) };
    }
    const bySlug = state.plan?.strikeDamage?.slug;
    if (bySlug && state.step !== "then") {
        const strike = (actor?.system?.actions ?? []).find((action) => action?.slug === bySlug);
        const formula = strike?.damage ? await strike.damage({ getFormula: true }).catch(() => null) : null;
        if (!formula) throw new Error(`${state.user.name} has no ${state.plan.strikeDamage.label ?? bySlug} Strike now (its Effect gone?): roll its damage by hand.`);
        state = { ...state, plan: withStrikeFormula(state.plan, formula) };
    }
    const sourceToken = state.user.tokenUuid ? await fromUuid(state.user.tokenUuid).catch(() => null) : null;
    const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
    const names = tokens.map((token) => token.name ?? token.actor?.name).join(", ");
    const lines = [];
    // (Its second step, the save its hit calls for — src/compiler/thrown.js plan.thenSave: at the creature hit, then the card closes.)
    // (At no more creatures than it reaches, Hunter's Dawn's gazelle: thenSave.maxTargets, 2026-10-27.)
    if (state.step === "then" && Number(state.plan?.thenSave?.maxTargets) > 0 && tokens.length > Number(state.plan.thenSave.maxTargets)) throw new Error(`${state.item.name}: target up to ${state.plan.thenSave.maxTargets} creature${Number(state.plan.thenSave.maxTargets) === 1 ? "" : "s"} for its second step.`);
    if (state.step === "then" && state.plan?.thenSave) {
        // (After a critical hit, a save one degree worse when the item says so — Miniaturization Device's, its box ticked: plan.thenCritical.)
        const worse = critical === true && state.plan.thenCritical === "worse";
        if (worse) lines.push("After a critical hit: its save one degree worse.");
        if (postCard && actor) {
            await postCard({ plan: worse ? worseSave(state.plan.thenSave) : state.plan.thenSave, item: itemRecord(state.item.name, state.item.uuid, state.plan), sourceActor: actor, sourceToken, tokens: tokens.map((token) => token.object ?? token), cause: `${state.item.name} hit` });
            lines.push(`${names}: its save card follows.`);
        } else lines.push(`${names}: ${saveText(state.plan.thenSave)} (roll it by hand).`);
        const done = { ...state, status: "applied", step: null, results: [...state.results, ...lines].slice(-6) };
        return writeCard(message, original, done, tokens);
    }
    // (Only after its user's action succeeds, Glamorous Buckler's Feint: its latest roll of that action in the recent chat, a success.)
    if (state.plan?.gate?.action && state.step !== "then") {
        const option = `action:${state.plan.gate.action}`;
        const latest = (game.messages?.contents ?? []).slice(-40).reverse().find((entry) => (entry.actor?.uuid ?? (entry.speaker?.actor ? `Actor.${entry.speaker.actor}` : null)) === state.user.actorUuid && (entry.flags?.pf2e?.context?.options ?? []).includes(option) && entry.flags?.pf2e?.context?.outcome);
        if (!latest) throw new Error(`No ${state.plan.gate.action.replace(/-/g, " ")} roll by ${state.user.name} in the recent chat.`);
        if (!["success", "criticalSuccess"].includes(latest.flags.pf2e.context.outcome)) throw new Error(`${state.user.name}'s ${state.plan.gate.action.replace(/-/g, " ")} wasn't a success: it doesn't apply.`);
        lines.push(`After ${state.user.name}'s successful ${state.plan.gate.action.replace(/-/g, " ")}.`);
    }
    // (Its target's distance, a thrown item's own attack: range increments past the first, Rod of Razors' volley — src/compiler/thrown.js.)
    if ((state.plan?.ownCheck?.volley || state.plan?.ownCheck?.increment || state.plan?.ownCheck?.within) && state.step !== "then" && sourceToken && tokens[0]) {
        const grid = { size: canvas.grid.size, gridFeet: canvas.dimensions?.distance ?? 5 };
        const feet = distanceFeet(spaceOf(sourceToken.object ?? sourceToken), spaceOf(tokens[0].object ?? tokens[0]), grid);
        const { out, penalty = 0, words = [] } = distancePenalty(state.plan.ownCheck, feet);
        if (out) throw new Error(`${state.item.name}: ${out}.`);
        state = { ...state, attackPenalty: penalty };
        if (penalty) lines.push(`${tokens[0].name ?? tokens[0].actor?.name} ${feet} feet away: ${words.join(", ")}.`);
    }
    // (An ignition its hit needs, Oil's DC 10 flat check: rolled as it's thrown, its own roll whatever the attack's — a failure, the hit deals no
    // damage, src/live/scaled.js.)
    const ignite = Number(state.plan?.ownCheck?.ignite) || 0;
    if (ignite && state.step !== "then") {
        const roll = await new Roll("1d20").evaluate();
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${state.item.name}: flat check DC ${ignite} to ignite` });
        const lit = roll.total >= ignite;
        lines.push(lit ? `It ignites (flat check ${roll.total}, DC ${ignite}).` : `It doesn't ignite (flat check ${roll.total}, DC ${ignite}): its hit deals no damage.`);
        if (!lit) state = { ...state, plan: withoutHitDamage(state.plan) };
    }
    if (postCard && actor) {
        // (A rider only for some creatures, Moonlit Spellgun's Enfeebled at one silver gets past: their card has it, src/live/if-target.js.)
        const played = withAttackChoice(scaledPlan(withDamageChoice(withCheckChoice(state.plan, state.checkChoice ?? 0), state.damageChoice ?? 0), state.scaledAmount), state);
        const carded = [], failed = [], excluded = [];
        // (A creature immune to its delivery, PF2e's Immunity — Choral Toga's Elysium's Gasp against an inhaled poison —: no card for it, found by
        // the 2026-10-28 case writers.)
        const delivered = state.delivery ? tokens.filter((token) => immuneTo(token.actor ?? token.object?.actor, state.delivery)) : [];
        for (const token of delivered) {
            lines.push(`${token.name ?? token.actor?.name}: immune to ${state.item.name} (${immuneTo(token.actor ?? token.object?.actor, state.delivery)}).`);
            noticeImmunity({ actor: token.actor ?? token.object?.actor, token, blocked: state.item.name, why: `immune to ${immuneTo(token.actor ?? token.object?.actor, state.delivery)}` });
        }
        for (const group of targetGroups(played, tokens.filter((token) => !delivered.includes(token)))) {
            // (A kind immune to it, Lamentation of the Faithless's unholy creatures: no card for them, src/compiler/kind-saves.js.)
            if (!group.plan) {
                lines.push(`${group.tokens.map((token) => token.name ?? token.actor?.name).join(", ")}: immune to ${state.item.name} (by kind).`);
                for (const token of group.tokens) noticeImmunity({ actor: token.actor ?? token.object?.actor, token, blocked: state.item.name, why: "immune by its kind" });
                continue;
            }
            // (Healed instead, no save — Spirit Fan's living target: its dice rolled and the Hit Points given here, src/live/if-target.js.)
            if (group.plan.kindHeal) {
                for (const token of group.tokens) {
                    const creature = token.actor ?? token.object?.actor;
                    const roll = await new Roll(group.plan.kindHeal).evaluate();
                    const line = await healCreature({ token: token.object ?? token, actor: creature }, token.name ?? creature?.name, roll.total, { plan: group.plan });
                    lines.push(`${line ?? `${token.name ?? creature?.name}: no Hit Points to regain`} (${group.plan.kindHeal} = ${roll.total}, instead of the save).`);
                }
                continue;
            }
            // (Its card posted, or not: a failed post isn't a use — the card stays as it was, to press again; one the ability module left out on
            // purpose, its own immunity or exception — the GM told there —, is. Suite review 12-20.)
            const posted = await postCard({ plan: group.plan, item: itemRecord(state.item.name, state.item.uuid, state.plan), sourceActor: actor, sourceToken, tokens: group.tokens.map((token) => token.object ?? token), cause: state.delivery ? `${state.delivery} poison` : undefined }).catch((error) => {
                console.error(`${MODULE_ID} | save card`, error);
                return undefined;
            });
            if (posted) carded.push(...group.tokens);
            else if (posted === null && (group.plan.trigger?.immunity || group.plan.exceptTrait || group.plan.immuneSense)) {
                excluded.push(...group.tokens);
                lines.push(`${group.tokens.map((token) => token.name ?? token.actor?.name).join(", ")}: left out of ${state.item.name}'s card (immune or excepted; the GM was told).`);
            } else failed.push(...group.tokens);
        }
        if (failed.length && !carded.length && !excluded.length && !delivered.length && !lines.some((line) => /immune to|instead of the save/.test(line))) throw new Error(`its save card couldn't be posted: nothing was used. Press it again.`);
        if (failed.length) lines.push(`${failed.map((token) => token.name ?? token.actor?.name).join(", ")}: its save card couldn't be posted (${saveText(played)}; roll it by hand).`);
        // (Warriors beyond the enemies targeted, Spiritual Warhorn's: each Strikes them again in turn, a card of its own.)
        const warriors = Number(played?.ownCheck?.warriors) || 0;
        if (warriors > tokens.length && carded.length) {
            for (let extra = tokens.length; extra < warriors; extra++) {
                const token = carded[extra % carded.length];
                await postCard({ plan: played, item: itemRecord(state.item.name, state.item.uuid, state.plan), sourceActor: actor, sourceToken, tokens: [token.object ?? token], cause: `${state.item.name}: warrior ${extra + 1} of ${warriors}` });
            }
            lines.push(`${warriors - tokens.length} more warrior${warriors - tokens.length === 1 ? "" : "s"}: ${warriors - tokens.length === 1 ? "its card follows" : "their cards follow"}.`);
        }
        const cardedNames = carded.map((token) => token.name ?? token.actor?.name).join(", ");
        if (carded.length) lines.push(state.delivery ? `${cardedNames}: exposed to ${state.item.name} (its save card follows).` : `${cardedNames}: ${state.item.name}'s ${["automatic", "skill"].includes(state.plan?.resolution?.check?.roll) ? "" : "save "}card follows.`);
    } else lines.push(state.delivery ? `${names}: exposed to ${state.item.name} (${saveText(state.plan)}; roll it and apply the stage by hand).` : `${names}: ${saveText(state.plan)} against ${state.item.name} (roll it and apply the result by hand).`);
    // (Saves for the creatures around the one it's at, of that creature's side — src/compiler/hit-around.js aroundAllies, a third-party blade's
    // judgment: each save card at them.)
    for (const entry of state.plan?.around ?? []) {
        const center = tokens[0];
        const centerActor = center?.actor;
        const near = creaturesNear(center, entry.radius).map((other) => canvas.tokens.placeables.find((placeable) => placeable.document.uuid === other.tokenUuid)).filter(Boolean)
            .filter((placeable) => !entry.allies || (placeable.actor && centerActor && (placeable.actor.isAllyOf?.(centerActor) ?? placeable.actor.alliance === centerActor.alliance)))
            // (Not its user, Meteor Slam's "except the staff's wielder".)
            .filter((placeable) => !entry.notUser || placeable.actor?.uuid !== state.user.actorUuid);
        const others = [...(entry.includeTarget ? [center.object ?? center] : []), ...near];
        const where = `within ${entry.radius} feet of ${center.name ?? centerActor?.name ?? "the target"}`;
        if (!others.length) lines.push(`No ${entry.allies ? "ally of it" : "creature"} ${where}.`);
        else if (postCard && actor) {
            await postCard({ plan: entry.plan, item: itemRecord(state.item.name, state.item.uuid, state.plan), sourceActor: actor, sourceToken, tokens: others, cause: `${state.item.name} at ${center.name ?? centerActor?.name ?? "the target"}` });
            lines.push(`${saveText(entry.plan)} for ${others.length} creature${others.length === 1 ? "" : "s"} ${where}: its card follows.`);
        } else lines.push(`${saveText(entry.plan)} for the creatures ${where} (roll it by hand).`);
    }
    // (The conditions it lowers on each creature in its area: Vambrace of Gorum's Blood of Iron's clumsy, enfeebled, frightened and
    // stupefied by 1, beside its temporary Hit Points.)
    if (state.plan?.allyArea) for (const entry of (state.plan.item?.reduce ?? []).filter((one) => one.who === "targets" && one.slug)) {
        for (const token of tokens) {
            const line = await lowerCondition(token.actor, token.name ?? token.actor?.name, entry.slug, entry.by);
            if (!/: nothing to lower\.$/.test(line)) lines.push(line);
        }
    }
    // (A condition it lowers on its user beside what it does to the creature targeted: Grim Ring's drained, gained from an undead, lowered by
    // 1 as the undead takes its damage — named ones, its user's own.)
    const own = (state.plan?.item?.reduce ?? []).filter((one) => !one.who && one.slug);
    if (own.length && !state.plan?.allyArea) {
        const user = state.user?.actorUuid ? await fromUuid(state.user.actorUuid).catch(() => null) : null;
        for (const entry of own) if (user) lines.push(await lowerCondition(user, state.user.name, entry.slug, entry.by));
    }
    // (The Effect its use ends on its user, Blight Breath's resistance with the exhale: src/compiler/effect-then-card.js.)
    if (state.ends && actor) {
        const held = actor.itemTypes.effect.filter((effect) => (effect._stats?.compendiumSource ?? effect.sourceId ?? effect.flags?.core?.sourceId) === state.ends.uuid || effect.name === state.ends.label);
        if (held.length) {
            await actor.deleteEmbeddedDocuments("Item", held.map((effect) => effect.id));
            lines.push(`${state.user.name}: ${state.ends.label} ends.`);
        }
    }
    // (Its flat check once it has acted, Animated's DC 6: a failure ends it, and its activation waits its minutes from now — scripts/activations.js.)
    const fighting = state.plan?.selfFighting;
    if (fighting?.flat) {
        const flat = await new Roll("1d20").evaluate();
        await flat.toMessage?.({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${state.item.name}: flat check (DC ${fighting.flat})` });
        if (flat.total < fighting.flat && fighting.vanishes) {
            // (Gone, not waiting: Feather Token (Whip)'s whip vanishes — 2026-10-28.)
            lines.push(`Flat check ${flat.total} (DC ${fighting.flat}): it vanishes.`);
            const over = { ...state, status: "applied", results: [...state.results, ...lines].slice(-6) };
            return writeCard(message, original, over, tokens);
        }
        if (flat.total < fighting.flat) {
            const weapon = state.item?.uuid ? await fromUuid(state.item.uuid).catch(() => null) : null;
            const seconds = Number(fighting.wait?.value ?? 10) * (fighting.wait?.unit === "rounds" ? 6 : 60);
            if (weapon?.setFlag) await weapon.setFlag(MODULE_ID, WAITS, { ...(weapon.getFlag(MODULE_ID, WAITS) ?? {}), [fighting.index ?? 0]: game.time.worldTime + seconds });
            lines.push(`Flat check ${flat.total} (DC ${fighting.flat}): it stops and falls to the ground; usable again in ${fighting.wait?.value ?? 10} ${fighting.wait?.unit ?? "minutes"}.`);
            const over = { ...state, status: "applied", results: [...state.results, ...lines].slice(-6) };
            return writeCard(message, original, over, tokens);
        }
        lines.push(`Flat check ${flat.total} (DC ${fighting.flat}): it fights on.`);
    }
    const after = afterExposure(state, lines, game.time.worldTime);
    // (A save its hit then calls for: the card stays open for that second step.)
    const next = state.plan?.thenSave ? { ...after, status: "open", step: "then" } : after;
    // (The card after it — plan.again: Horn of the Archon's enemies' save after its allies' bonus — once it closes.)
    // (Kept open for its time and pressed again each time, Blakenshipper's Sustain for its minute: again.repeat, again.time, again.when.)
    const again = state.plan?.again;
    if (again?.plan && next.status === "applied") {
        const seconds = again.rounds ? Number(again.rounds) * 6 : again.time ? Number(again.time.value) * (SECONDS[again.time.unit] ?? 3600) : null;
        const repeat = Boolean(again.later && (again.repeat || again.rounds));
        const card = createExposureCard({ plan: again.plan, item: state.item, user: state.user, later: Boolean(again.later), repeat, until: repeat && seconds ? game.time.worldTime + seconds : null, own: Boolean(again.own), attacker: again.attacker ?? false, when: again.when ?? null, bound: bindNow ?? state.bound ?? null, gate: again.gate ?? null });
        // (Held to a GM-hidden creature, Ebon Marionette's: its card the GMs' — its words and flags name it —, its user told the GM has it.)
        const gms = (game.users?.filter?.((one) => one.isGM) ?? []).map((one) => one.id);
        const secretCard = Boolean(card.bound && tokens.some((token) => token.uuid === card.bound.tokenUuid && hiddenOf(token)));
        // (Its card not posted — refused or failed — once the first use is done: that use stands, settled once; the GM goes on by hand.)
        const made = await ChatMessage.create({ content: exposureCardHTML(card, { canApply: true }), speaker: message.speaker ?? ChatMessage.getSpeaker({ actor }), ...(secretCard ? { whisper: gms } : {}), flags: { [MODULE_ID]: { [FLAG]: card } } }).catch((error) => {
            console.error(`${MODULE_ID} | follow-up card`, error);
            return null;
        });
        if (made) {
            next.results = [...(next.results ?? []), secretCard ? "Its next card is with the GM." : `${saveText(again.plan)}: its card follows.`].slice(-6);
        } else {
            next.results = [...(next.results ?? []), `Its next card couldn't be posted: the GM goes on by hand (${saveText(again.plan)}${again.when ? ` each time ${again.when.replace("{user}", state.user.name)}` : ""}).`].slice(-6);
            await ChatMessage.create({ speaker: message.speaker ?? ChatMessage.getSpeaker({ actor }), whisper: gms, content: `<p><strong>${escapeHTML(state.item.name)}</strong>: its next card couldn't be posted. Go on by hand: ${escapeHTML(saveText(again.plan))}${card.bound ? ` for ${escapeHTML(card.bound.name)} only` : ""}${again.when ? `, each time ${escapeHTML(again.when.replace("{user}", state.user.name))}` : ""}${seconds ? `, for ${again.time ? `${again.time.value} ${again.time.unit}` : `${again.rounds} rounds`}` : ""}.</p>` }).catch(() => null);
        }
    }
    return writeCard(message, original, next, tokens);
}

// Every exposure card write goes through here (suite review 12-20): a GM-hidden creature's name kept off a card the players see —
// "a hidden creature" there, the new lines whispered to the GMs —, and a card held to a creature the GM has since hidden (Ebon
// Marionette's Sustain) turned to the GMs in the same update, whatever closed or changed it. A card already whispered is left as it is.
async function writeCard(message, before, next, tokens = []) {
    const gms = (game.users?.filter?.((one) => one.isGM) ?? []).map((one) => one.id);
    const boundToken = next.bound?.tokenUuid ? tokens.find((token) => token.uuid === next.bound.tokenUuid) ?? await fromUuid(next.bound.tokenUuid).catch(() => null) : null;
    const whispered = Boolean(message.whisper?.length);
    const secretNow = !whispered && Boolean(boundToken && hiddenOf(boundToken));
    const shown = whispered || secretNow ? next : withHiddenNames(next, tokens);
    if (shown !== next) await ChatMessage.create({ speaker: message.speaker, whisper: gms, content: `<p><strong>${escapeHTML(next.item?.name ?? "The item")}</strong> (for the GM): ${(next.results ?? []).filter((line) => !(before.results ?? []).includes(line)).map(escapeHTML).join(" ")}</p>` }).catch(() => null);
    return message.update({ content: exposureCardHTML(shown, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: shown, ...(secretNow ? { whisper: gms } : {}) });
}

const hiddenOf = (token) => Boolean(token?.hidden ?? token?.document?.hidden);
// The card with its GM-hidden creatures' names put as "a hidden creature" in its lines.
function withHiddenNames(state, tokens) {
    const names = [...new Set(tokens.filter(hiddenOf).map((token) => token.name ?? token.actor?.name).filter(Boolean))];
    const hide = (line) => names.reduce((text, name) => text.split(name).join("a hidden creature"), String(line));
    const results = (state.results ?? []).map(hide);
    return results.some((line, index) => line !== state.results[index]) ? { ...state, results } : state;
}
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

