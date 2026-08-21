/**
 * Contextual follow-up questions for an answer (§52, progressive disclosure).
 *
 * The desk used to offer exactly two follow-ups, "Compare -5%" and
 * "Compare -10%", and only ever after a scenario answer. Every other answer
 * ended in silence, which puts the burden of knowing what to ask next back on
 * the trader -- the same burden the surface exists to remove.
 *
 * These are derived from what the answer actually SAYS: its intent, and the
 * deterministic snapshot it was computed against. Nothing here is a
 * suggestion about what to trade; each chip is a question the desk can
 * already answer, and asking it re-enters the normal Ask path.
 *
 * Pure and dependency-free so the ladder is testable without a DOM.
 */
import type { AskAnswer } from '@midnat/api-client-react';

export interface FollowUp {
  /** Chip text. */
  label: string;
  /** The question actually asked when the chip is pressed. */
  question: string;
}

const MAX_FOLLOWUPS = 3;

/** Normalizes a question for "did they just ask this?" comparison. */
function norm(q: string): string {
  return q.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
}

function push(out: FollowUp[], label: string, question: string): void {
  if (out.length >= MAX_FOLLOWUPS) return;
  if (out.some((f) => f.question === question)) return;
  out.push({ label, question });
}

/**
 * Up to three next questions for this answer.
 *
 * `asked` is the question that produced the answer: offering it straight back
 * is the most obvious way for a follow-up rail to look broken.
 */
export function followUpsFor(answer: AskAnswer, asked: string): FollowUp[] {
  const out: FollowUp[] = [];
  const sym = answer.symbol ?? '';
  const snap = answer.snapshot;

  switch (answer.intent) {
    case 'SCENARIO': {
      const liquidates = answer.scenario?.rows.some((r) => r.liquidated === true) === true;
      if (sym !== '') {
        push(
          out,
          liquidates ? 'Compare leverage' : 'Compare 2x, 3x, 5x',
          `Compare 2x, 3x and 5x on ${sym}`,
        );
      }
      push(out, 'Deeper move', 'Run a -10% scenario');
      if (sym !== '') push(out, 'Funding cost', `What is funding costing per hour on ${sym}?`);
      break;
    }
    case 'COMPARE': {
      push(out, 'Run a -5% move', 'Run a -5% scenario');
      if (sym !== '') push(out, 'Cap right now', `What is the leverage cap on ${sym} right now?`);
      break;
    }
    case 'POSITION': {
      push(out, 'What liquidates it', 'What move would liquidate this position?');
      if (sym !== '') push(out, 'Funding cost', `What is funding costing per hour on ${sym}?`);
      push(out, 'Close or hold', 'What has to happen for this position to recover?');
      break;
    }
    case 'PORTFOLIO': {
      push(out, 'Closest to liquidation', 'Which position is closest to liquidation?');
      push(out, 'Down 10%', 'What happens to the book if everything drops 10%?');
      break;
    }
    case 'VERIFY': {
      push(out, 'Who signs it', 'Who signs the reports?');
      if (sym !== '') push(out, 'Price origin', `Where does the ${sym} price come from?`);
      break;
    }
    case 'ORDER_DRAFT': {
      push(out, 'What liquidates it', 'What move would liquidate this draft?');
      push(out, 'Lower leverage', 'Compare this draft at a lower leverage');
      break;
    }
    default: {
      // EXPLAIN, FACT and UNSUPPORTED all land here. The snapshot decides
      // which follow-up is worth offering: a blocked market and a healthy one
      // do not raise the same next question.
      if (snap !== undefined && snap.canOpen === false) {
        push(out, 'Why blocked', 'Why is new exposure blocked right now?');
      }
      if (snap !== undefined && snap.referenceState !== 'CURRENT') {
        push(out, 'Reference risk', 'What happens if the reference goes stale?');
      }
      if (sym !== '') {
        push(out, 'Funding cost', `What is funding costing per hour on ${sym}?`);
        push(out, 'Down 5%', `What would a 5% drop do to a 5x long on ${sym}?`);
        push(out, 'Compare leverage', `Compare 2x, 3x and 5x on ${sym}`);
      }
      break;
    }
  }

  const askedNorm = norm(asked);
  return out.filter((f) => norm(f.question) !== askedNorm).slice(0, MAX_FOLLOWUPS);
}
