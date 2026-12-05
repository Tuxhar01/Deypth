import { checkStatementNumericalIntegrity } from '@ghostwriter/core';

export function hasInternalNumericalContradiction(text: string): boolean {
  const check = checkStatementNumericalIntegrity(text);
  return Boolean(
    !check.isInternallyConsistent &&
    check.directionalAssertion &&
    !check.directionalAssertion.isConsistent,
  );
}

/**
 * True when statement framing is already decided without a model call because the submitted
 * statement, or one of its atomic claims, has an internal numerical contradiction. In that case
 * deterministic verification marks the claim inaccurate and the framing stage returns
 * PREMISE_INACCURATE before it builds any prompt (see StatementFramingStage, steps 3 and 3b).
 *
 * Only this condition may release the capacity reserved for framing. Short time or budget never
 * does. Externally refuted claims are not detectable this early and keep the reservation.
 */
export function framingNeedsNoModelCall(statement: string, claimTexts: string[]): boolean {
  if (hasInternalNumericalContradiction(statement)) return true;
  return claimTexts.some(hasInternalNumericalContradiction);
}
