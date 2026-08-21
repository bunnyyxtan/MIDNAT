/**
 * The consent model (privacy directive sections 10-13, 15, 18, 47, 49, 69).
 *
 * Pure: no DOM, no storage, no React. Everything that decides what MIDNAT may
 * store lives here so it can be tested directly rather than inferred from a
 * toggle's appearance.
 *
 * Three laws shape it:
 *
 *  1. ON BY DEFAULT, OFF BY REQUEST. The one optional category is interface
 *     memory -- theme, chart workspace, drawings -- on this device only. There
 *     is no analytics, no advertising and no tracker to permit, and MIDNAT's
 *     own code sets no cookie, so a first visit does not owe anyone a decision
 *     and is not interrupted for one. The hosting platform sets one technical
 *     routing cookie (see inventory.ts) which consent cannot govern: it is not
 *     ours to set, withhold or clear, so it is disclosed rather than toggled. What replaces the prompt is not weaker, it is stricter about
 *     the two answers that ARE a decision: a browser privacy signal turns
 *     optional storage off without being asked to, and a refusal recorded here
 *     never expires. Acceptance can go stale; refusal cannot, because letting
 *     a refusal lapse would silently reinstate storage the visitor removed.
 *
 *  2. VERSIONS ARE MATERIAL, NOT EDITORIAL. Each optional category carries the
 *     policy version in which its purpose was last materially defined. A stored
 *     choice covers a category only if it was made at or after that version, so
 *     adding a purpose asks again for that purpose alone and fixing a comma
 *     asks nothing. Version strings are ISO dates, which compare correctly as
 *     strings.
 *
 *  3. A BROWSER SIGNAL IS NEVER OVERRIDDEN SILENTLY. If the browser sends
 *     Global Privacy Control or Do Not Track and no choice has been made here,
 *     optional storage stays off and MIDNAT does not nag. If a later explicit
 *     choice in MIDNAT allows optional storage, that choice wins, because the
 *     person made it deliberately in this product, but the evaluation reports
 *     the conflict so the interface can say so out loud.
 */

/**
 * One canonical version for the whole consent configuration. It changes only
 * when the optional purposes change. Editorial edits to policy copy do not
 * touch it, so they never trigger a re-prompt.
 */
export const CONSENT_POLICY_VERSION = '2026-08-19';

/**
 * How long a recorded choice stands before MIDNAT asks again. Twelve months is
 * a product decision, not a regulator-specific number: long enough that the
 * notice is not a nuisance, short enough that a choice made once does not
 * govern a browser forever.
 */
export const CONSENT_LIFETIME_DAYS = 365;

export const CONSENT_LIFETIME_MS = CONSENT_LIFETIME_DAYS * 24 * 60 * 60 * 1000;

/**
 * How far ahead of the current clock a stored decision may be dated before it
 * stops being believable. A device clock that is a few hours out is ordinary;
 * a choice dated next year is not a choice this visitor made, and without this
 * bound it would also never expire, since expiry is measured forward from the
 * stored date. Anything beyond the tolerance fails safe.
 */
export const CONSENT_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * Optional categories. MIDNAT has exactly one today because the audit found
 * exactly one kind of non-essential storage. There is no analytics category
 * and no marketing category because there is no analytics and no marketing
 * technology in the product. Adding one here, with its own `since` and its own
 * `defaultAllowed`, is all it takes for the Privacy Center, the policy page and
 * the gate to pick it up.
 */
export interface OptionalCategory {
  readonly id: 'preferences';
  readonly title: string;
  readonly summary: string;
  /** Policy version in which this purpose was last materially defined. */
  readonly since: string;
  /**
   * What a visitor who has said nothing gets. Only a category that is
   * device-local, deletable in one click and worthless to anyone but the
   * visitor may declare `true`. A category that cannot honestly meet that
   * test declares `false`, whatever the default would be worth to the
   * product. The flag lives on the category, not in one global default, so a
   * second purpose cannot inherit this one's answer by being added to a list.
   */
  readonly defaultAllowed: boolean;
}

export const OPTIONAL_CATEGORIES: readonly OptionalCategory[] = [
  {
    id: 'preferences',
    title: 'Interface preferences',
    summary:
      'Remember your theme, chart workspace and chart drawings on this device.',
    since: '2026-08-19',
    defaultAllowed: true,
  },
];

export type OptionalCategoryId = OptionalCategory['id'];

export type ConsentChoices = Readonly<Record<OptionalCategoryId, boolean>>;

/** The fail-safe answer: nothing optional is permitted. */
export const NO_OPTIONAL_CONSENT: ConsentChoices = Object.freeze({
  preferences: false,
});

export const ALL_OPTIONAL_CONSENT: ConsentChoices = Object.freeze({
  preferences: true,
});

/**
 * What a visitor who has said nothing gets, assembled from the categories
 * themselves so it can never drift from what each one declares.
 */
export function defaultChoices(
  categories: readonly OptionalCategory[] = OPTIONAL_CATEGORIES,
): ConsentChoices {
  const choices: Record<string, boolean> = {};
  for (const category of categories) choices[category.id] = category.defaultAllowed;
  return Object.freeze(choices) as ConsentChoices;
}

export const DEFAULT_OPTIONAL_CONSENT: ConsentChoices = defaultChoices();

/**
 * Where a choice was made. 'notice' is legacy: the first-visit notice was
 * removed once interface memory became a default rather than a question. The
 * value stays in the union because records written by that notice are still on
 * devices, and a refusal recorded there must keep being honoured -- dropping
 * the value would make those records unparseable, which is precisely how a
 * refusal gets quietly discarded.
 */
export type ConsentSource = 'notice' | 'privacy-center';

export interface ConsentRecord {
  readonly policyVersion: string;
  readonly choices: ConsentChoices;
  /** Epoch milliseconds. */
  readonly decidedAt: number;
  readonly source: ConsentSource;
}

/**
 * The states the machine can report. There is no UNKNOWN: with a default, the
 * absence of a record is not an absence of an answer, and a state that says
 * otherwise invites an interface to prompt for one. CUSTOM cannot occur while
 * there is one optional category, but the machine supports it so a second
 * category does not require a new state model.
 */
export type ConsentState = 'ESSENTIAL_ONLY' | 'CUSTOM' | 'ALL_ACCEPTED';

export type DecisionReason =
  | 'no-record'
  | 'unreadable'
  | 'invalid-record'
  | 'expired'
  | 'new-purpose';

export interface PrivacySignals {
  readonly globalPrivacyControl: boolean;
  readonly doNotTrack: boolean;
}

export const NO_SIGNALS: PrivacySignals = Object.freeze({
  globalPrivacyControl: false,
  doNotTrack: false,
});

export function anySignal(signals: PrivacySignals): boolean {
  return signals.globalPrivacyControl || signals.doNotTrack;
}

export interface ConsentEvaluation {
  readonly state: ConsentState;
  /** What MIDNAT is actually permitted to store right now. */
  readonly choices: ConsentChoices;
  /** Why no explicit current choice governs, null when one does. */
  readonly reason: DecisionReason | null;
  /** A browser signal is standing in for a choice nobody made here. */
  readonly signalApplied: boolean;
  /** A choice made here allows storage the browser signal asks to avoid. */
  readonly signalOverridden: boolean;
  /** Epoch ms when the current record stops standing, null when there is none. */
  readonly expiresAt: number | null;
  /** The stored record, when one was valid enough to read. */
  readonly record: ConsentRecord | null;
}

function isChoices(value: unknown): value is ConsentChoices {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return OPTIONAL_CATEGORIES.every(
    (category) => typeof record[category.id] === 'boolean',
  );
}

/**
 * Reads a stored record. Anything that is not exactly the shape written by
 * this version returns null, which the evaluator treats as no consent at all.
 */
export function parseConsentRecord(raw: unknown): ConsentRecord | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const value = parsed as Record<string, unknown>;
  if (typeof value.policyVersion !== 'string' || value.policyVersion === '') {
    return null;
  }
  if (typeof value.decidedAt !== 'number' || !Number.isFinite(value.decidedAt)) {
    return null;
  }
  if (value.decidedAt <= 0) return null;
  if (value.source !== 'notice' && value.source !== 'privacy-center') {
    return null;
  }
  if (!isChoices(value.choices)) return null;
  // Rebuild rather than pass through, so an unknown extra key in storage can
  // never become an unknown extra permission in memory.
  const choices: Record<OptionalCategoryId, boolean> = { ...NO_OPTIONAL_CONSENT };
  for (const category of OPTIONAL_CATEGORIES) {
    choices[category.id] = value.choices[category.id];
  }
  return {
    policyVersion: value.policyVersion,
    choices: Object.freeze(choices),
    decidedAt: value.decidedAt,
    source: value.source,
  };
}

export function serializeConsentRecord(record: ConsentRecord): string {
  return JSON.stringify({
    policyVersion: record.policyVersion,
    choices: record.choices,
    decidedAt: record.decidedAt,
    source: record.source,
  });
}

export function newConsentRecord(
  choices: ConsentChoices,
  source: ConsentSource,
  now: number,
): ConsentRecord {
  const clean: Record<OptionalCategoryId, boolean> = { ...NO_OPTIONAL_CONSENT };
  for (const category of OPTIONAL_CATEGORIES) {
    clean[category.id] = choices[category.id] === true;
  }
  return {
    policyVersion: CONSENT_POLICY_VERSION,
    choices: Object.freeze(clean),
    decidedAt: now,
    source,
  };
}

export function stateOf(
  choices: ConsentChoices,
  categories: readonly OptionalCategory[] = OPTIONAL_CATEGORIES,
): ConsentState {
  const values = categories.map((category) => choices[category.id]);
  if (values.every((allowed) => allowed)) return 'ALL_ACCEPTED';
  if (values.every((allowed) => !allowed)) return 'ESSENTIAL_ONLY';
  return 'CUSTOM';
}

export interface EvaluateInput {
  readonly record: ConsentRecord | null;
  readonly now: number;
  readonly signals?: PrivacySignals;
  /** True when storage itself could not be read, which is not the same as empty. */
  readonly unreadable?: boolean;
  /**
   * The categories in force. Defaults to the product's own. Overridable so the
   * two-category behaviour -- carry-forward of a single refusal, and a new
   * purpose arriving beside an existing choice -- can be tested before a
   * second category exists, rather than discovered by shipping one.
   */
  readonly categories?: readonly OptionalCategory[];
}

/**
 * Is this exact category refused by the record in front of us? Read even from
 * records that are otherwise untrustworthy -- expired, future dated, or
 * written by a newer build. A refusal is the one thing a damaged record can
 * still be believed about, because believing it costs the visitor nothing and
 * ignoring it re-enables storage they asked to be rid of.
 *
 * Per category, never per record: a visitor who turned one purpose off and
 * left another on has refused one thing, and that refusal has to survive on
 * its own. Reading refusal only when EVERY category is off would quietly
 * re-enable the single purpose they went out of their way to remove.
 */
function refuses(record: ConsentRecord | null, id: OptionalCategoryId): boolean {
  return record !== null && record.choices[id] === false;
}

/**
 * True when every category the record has an opinion about is refused. Used
 * for one question only: whether a purpose added after this choice may arrive
 * switched on. On a device that said no to everything it was offered, it may
 * not.
 *
 * Opinions are counted from the stored choices, not from what this build
 * thinks the record's policy version covered. An old record whose categories
 * were all redefined since still refused something, and that is the whole
 * signal being read here.
 */
function refusesAllItCovers(
  record: ConsentRecord | null,
  categories: readonly OptionalCategory[],
): boolean {
  if (record === null) return false;
  const opinions = categories.filter(
    (category) => record.choices[category.id] !== undefined,
  );
  if (opinions.length === 0) return false;
  return opinions.every((category) => record.choices[category.id] !== true);
}

/**
 * What governs when no valid current choice does: each category's own default,
 * unless the browser asked for less or this device refused that category.
 */
function withoutCurrentChoice(
  reason: DecisionReason,
  record: ConsentRecord | null,
  expiresAt: number | null,
  signals: PrivacySignals,
  categories: readonly OptionalCategory[],
): ConsentEvaluation {
  const signalPresent = anySignal(signals);
  const effective: Record<string, boolean> = {};
  let signalRemovedSomething = false;
  for (const category of categories) {
    const refused = refuses(record, category.id);
    const wouldBeOn = category.defaultAllowed && !refused;
    effective[category.id] = wouldBeOn && !signalPresent;
    if (signalPresent && wouldBeOn) signalRemovedSomething = true;
  }
  const choices = Object.freeze(effective) as ConsentChoices;
  return {
    state: stateOf(choices, categories),
    choices,
    reason,
    // Only true when the signal actually took something away. A signal that
    // agrees with a refusal already in place has changed nothing, and saying
    // otherwise credits the browser for the visitor's own decision.
    signalApplied: signalRemovedSomething,
    signalOverridden: false,
    expiresAt,
    record,
  };
}

/**
 * The whole decision, in one function.
 */
export function evaluateConsent(input: EvaluateInput): ConsentEvaluation {
  const signals = input.signals ?? NO_SIGNALS;
  const signalPresent = anySignal(signals);
  const categories = input.categories ?? OPTIONAL_CATEGORIES;

  if (input.record === null) {
    // Nothing written here. The defaults govern, unless the browser asked for
    // less. Unreadable storage is reported separately from empty storage: the
    // permission is the same, but only one of them can be written to.
    return withoutCurrentChoice(
      input.unreadable === true ? 'unreadable' : 'no-record',
      null,
      null,
      signals,
      categories,
    );
  }

  const record = input.record;
  const expiresAt = record.decidedAt + CONSENT_LIFETIME_MS;

  // Checked before expiry, because a future date can never be expired: left
  // alone it would be a permission that outlives every lifetime rule.
  if (record.decidedAt > input.now + CONSENT_CLOCK_SKEW_MS) {
    return withoutCurrentChoice(
      'invalid-record',
      record,
      expiresAt,
      signals,
      categories,
    );
  }

  if (input.now >= expiresAt) {
    // An acceptance that lapses returns to the default, which allows the same
    // thing it allowed. A refusal that lapses does not: withoutCurrentChoice
    // carries it forward per category, so nothing reappears on a device that
    // cleared it.
    return withoutCurrentChoice('expired', record, expiresAt, signals, categories);
  }

  // A record from a version this build does not know about cannot be trusted
  // to describe these categories. Treat it as no choice rather than guess --
  // except for the refusals inside it, which withoutCurrentChoice still reads.
  if (record.policyVersion > CONSENT_POLICY_VERSION) {
    return withoutCurrentChoice(
      'invalid-record',
      record,
      expiresAt,
      signals,
      categories,
    );
  }

  const effective: Record<string, boolean> = {};
  const closedDevice = refusesAllItCovers(record, categories);
  let uncovered = false;
  let signalRemovedSomething = false;
  for (const category of categories) {
    // The purpose changed after this choice was made, so the choice does not
    // cover it. That category alone falls back to its default -- except on a
    // device that refused everything it was offered, where a new purpose is
    // the last thing that should arrive switched on.
    if (category.since > record.policyVersion) {
      uncovered = true;
      const wouldBeOn = category.defaultAllowed && !closedDevice;
      effective[category.id] = wouldBeOn && !signalPresent;
      if (signalPresent && wouldBeOn) signalRemovedSomething = true;
      continue;
    }
    effective[category.id] = record.choices[category.id] === true;
  }

  const choices = Object.freeze(effective) as ConsentChoices;
  const allowsSomething = categories.some((category) => choices[category.id]);

  return {
    state: stateOf(choices, categories),
    choices,
    reason: uncovered ? 'new-purpose' : null,
    // Both flags can be true at once, and the Privacy Center says both: a
    // saved choice can keep an old purpose on while the same signal holds a
    // newly added one off. Reporting only one of those would describe a state
    // the visitor is not actually in.
    signalApplied: signalRemovedSomething,
    signalOverridden: signalPresent && allowsSomething,
    expiresAt,
    record,
  };
}
