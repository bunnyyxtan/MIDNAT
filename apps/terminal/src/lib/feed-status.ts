/**
 * What a surface says while it has no market data.
 *
 * A query that has failed is not a query that is loading. Rendering
 * "Loading markets..." over a dead feed is a false progress claim: the page
 * looks like it is a moment from showing prices when in fact nothing is
 * coming. The two states get two sentences.
 *
 * Both surfaces poll on an interval, so a failure really is retried; the
 * wording promises exactly that and nothing more.
 */
export function marketsFallbackText(isError: boolean): string {
  return isError ? 'Markets unreachable. Retrying\u2026' : 'Loading markets\u2026';
}
