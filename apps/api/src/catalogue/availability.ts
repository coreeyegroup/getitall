/**
 * Availability rule: whether a product or service may be offered in a place, and why.
 *
 * Why it exists: launching a category in one city, pausing one item in one area, or opening a pilot for a few weeks
 *   must be data an operator switches, and support must be able to say exactly why a customer cannot see something
 *   (Phase 2 specification, "Availability by area").
 * Purpose: decide from the switch rows of every subject in the chain (each category from the top down, then the
 *   item) at every place in the path (whole platform, then country down to the area): for each subject the most
 *   specific place with a switch decides; "off" anywhere in the chain wins; something must say "on"; a switch counts
 *   only inside its dates. Buyer types narrow to what every "on" switch allows.
 * Must never: treat "no switch" as on, or read the database (the service loads the rows).
 * Dependencies: ./content (buyer types). Consumers: catalogue.service, tests.
 */
import { BUYER_TYPES, type BuyerType } from './content';

export interface Switch {
  subjectId: string;
  nodeId: string | null;
  kind: 'on' | 'off' | 'inherit';
  buyerTypes: BuyerType[] | null;
  validFrom: Date | null;
  validTo: Date | null;
  createdAt: Date;
}

export interface Subject { id: string; type: 'category' | 'item'; name: string }

export interface Decision {
  subject: Subject;
  state: 'on' | 'off' | 'none';
  nodeId: string | null;          // the place whose switch decided (null = whole platform)
  buyerTypes: BuyerType[] | null;
}

/**
 * `chain` runs from the top category to the item; `path` is the place path from the country to the place itself
 * (the whole platform is checked before it). Returns each subject's decision and the overall answer.
 */
export function decide(chain: Subject[], path: readonly string[], switches: Switch[], at = new Date()) {
  const places: Array<string | null> = [null, ...path];
  const decisions: Decision[] = chain.map((subject) => {
    let decision: Decision = { subject, state: 'none', nodeId: null, buyerTypes: null };
    for (const nodeId of places) {
      // The latest switch for this subject at this place decides that place; "inherit" clears it.
      const latest = switches
        .filter((s) => s.subjectId === subject.id && s.nodeId === nodeId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (!latest || latest.kind === 'inherit') continue;
      if ((latest.validFrom && latest.validFrom > at) || (latest.validTo && latest.validTo <= at)) continue;
      decision = { subject, state: latest.kind, nodeId, buyerTypes: latest.buyerTypes };
    }
    return decision;
  });
  const off = decisions.find((d) => d.state === 'off');
  const on = decisions.filter((d) => d.state === 'on');
  let buyerTypes: BuyerType[] = [...BUYER_TYPES];
  for (const d of on) if (d.buyerTypes) buyerTypes = buyerTypes.filter((t) => d.buyerTypes!.includes(t));
  const available = !off && on.length > 0 && buyerTypes.length > 0;
  return { available, buyerTypes: available ? buyerTypes : [], decisions };
}
