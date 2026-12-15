/**
 * Time-based MACER (ADR-37 §15): one data model across time and states.
 *
 * A concept with an edit window keeps every version of an entity. A later version may strike out an
 * earlier one (relation `strikes`); nothing is erased. While the window is open, the live version is
 * the latest unstruck one. The window closes by a witnessed seal whose record names the versions it
 * saw (its cut, relation `seals`); from then on only those versions count, so a version written
 * after the close changes nothing, however it is stamped. "Open", "final" and "struck" are views,
 * never stored flags.
 *
 * A concept with private drafts keeps its versions on the author's devices: only the final version
 * is published, as a fresh record that names no draft (call T5).
 *
 * @module
 */

import { targets, type Concept, type Rec } from './macer';
import { canonical, type PenLog } from './log';
import { sealCounts, type Attestation } from './seal';

/** Why a version's strike-outs are malformed, or `null`. */
export function strikeRefusal(v: Rec, byId: (id: string) => Rec | undefined): string | null {
  const struck = targets(v, 'strikes');
  if (struck.length > 1) return `${v.id} strikes ${struck.length} versions; a strike-out names one`;
  const id = struck[0];
  if (id === undefined) return null;
  const old = byId(id);
  if (!old) return `${v.id} strikes ${id}, which is not held`;
  if (old.entity !== v.entity) return `${v.id} strikes a version of another entity`;
  if (old.author !== v.author) return `${v.id} strikes another party's version`;
  if (old.concept !== v.concept) return `${v.id} strikes a version of another concept`;
  if (canonical(old, v) >= 0) return `${v.id} strikes a later version`;
  return null;
}

/** The versions of one entity under one concept, well-formed ones only, in canonical order. */
export function versions<B>(log: PenLog<B>, concept: string, entity: string): Rec<B>[] {
  const all = log.records().filter((r) => r.concept === concept && r.entity === entity);
  return all.filter((v) => strikeRefusal(v, (id) => log.get(id)) === null);
}

/** A window's close: the seal's attestations, and the ids of the versions it saw (its cut). */
export interface Close {
  readonly attestations: readonly Attestation[];
  readonly cut: readonly string[];
}

/**
 * When the window of a concept is closed by this close, the witnessed time (call T4); otherwise
 * `null`. A concept with no window never closes.
 */
export function closedAt(concept: Concept, close: Close | undefined): number | null {
  if (!concept.window || !close) return null;
  const out = sealCounts(
    { kind: 'witness', witnesses: concept.window.witnesses, need: concept.window.witnessesNeeded },
    close.attestations,
  );
  return out.counts && out.at !== undefined ? out.at : null;
}

/**
 * The live version: the latest version not struck by another counted version, ties to the higher id.
 * Before a close counts, every held well-formed version counts; after it, only the versions in its cut.
 */
export function live<B>(
  log: PenLog<B>,
  concept: Concept,
  conceptKeyOf: string,
  entity: string,
  close?: Close,
): Rec<B> | null {
  const sealed = closedAt(concept, close) !== null;
  const inCut = new Set(close?.cut ?? []);
  const counted = versions(log, conceptKeyOf, entity).filter((v) => !sealed || inCut.has(v.id));
  const struck = new Set(counted.flatMap((v) => targets(v, 'strikes')));
  const standing = counted.filter((v) => !struck.has(v.id));
  return standing.length === 0 ? null : (standing[standing.length - 1] as Rec<B>);
}

/** Whether a new version may still be written: the window is open (no counted close). */
export const windowOpen = (concept: Concept, close?: Close): boolean =>
  closedAt(concept, close) === null;

/**
 * The final version, published for a concept with private drafts: a fresh record with the live
 * version's content, its `strikes` relation dropped so it names no draft, and a new id from `idOf`.
 * Returns `null` while the window is open or nothing stands.
 */
export function publishFinal<B>(
  log: PenLog<B>,
  concept: Concept,
  conceptKeyOf: string,
  entity: string,
  close: Close,
  idOf: (r: Omit<Rec<B>, 'id'>) => string,
): Rec<B> | null {
  if (windowOpen(concept, close)) return null;
  const v = live(log, concept, conceptKeyOf, entity, close);
  if (!v) return null;
  const { id: _draftId, ...rest } = v;
  const body: Omit<Rec<B>, 'id'> = { ...rest, refs: v.refs.filter((x) => x.role !== 'strikes') };
  return { ...body, id: idOf(body) };
}

/**
 * The private-drafts fence, read on a shared log (call T5): why it leaks a draft, or `null`. A
 * shared log holds at most one version per author and entity of a private concept, and none that
 * strikes another.
 */
export function draftLeak(shared: PenLog, conceptKeyOf: string): string | null {
  const seen = new Set<string>();
  for (const r of shared.records()) {
    if (r.concept !== conceptKeyOf) continue;
    if (targets(r, 'strikes').length > 0) return `${r.id} names a draft it strikes`;
    const k = `${r.author}\u0000${r.entity}`;
    if (seen.has(k)) return `two versions of ${r.entity} by ${r.author} were shared`;
    seen.add(k);
  }
  return null;
}
