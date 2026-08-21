/**
 * The terminal used to be mounted at "/app/" on a deployment it shared with the
 * public site, so every link handed out before the split -- bookmarks, judge
 * submissions, anything already posted -- points at app.midnat.xyz/app/....
 *
 * The mount is gone. Those paths now match no route, and because the SPA
 * rewrite serves index.html for everything, they fail as the terminal's own
 * not-found screen rather than as an obvious 404. That reads as the app being
 * broken, which is the worst version of this to hand someone.
 *
 * So the old prefix is stripped in place before the router ever sees it. This
 * is a redirect for links that already exist, not a second supported mount:
 * nothing in the app should ever produce a "/app/" URL again.
 */

const LEGACY_MOUNT = '/app';

/**
 * The path a legacy URL should become, or null if it is already current.
 *
 * Matches the mount only as a whole segment. "/apple" starts with the same
 * letters and is not a legacy URL, and quietly rewriting it would be a bug that
 * only ever shows up on a route someone added later.
 */
export function legacyRedirectTarget(pathname: string): string | null {
  if (pathname === LEGACY_MOUNT) return '/';
  if (!pathname.startsWith(`${LEGACY_MOUNT}/`)) return null;
  const rest = pathname.slice(LEGACY_MOUNT.length);
  return rest === '/' ? '/' : rest;
}

/**
 * Rewrites a legacy URL in place, before first render.
 *
 * replaceState rather than a location change: the document is already the right
 * one, so there is nothing to re-fetch, and the bad path is not left behind in
 * history for the back button to return to.
 */
export function normalizeLegacyMountPath(): void {
  try {
    const target = legacyRedirectTarget(window.location.pathname);
    if (target === null) return;
    window.history.replaceState(
      window.history.state,
      '',
      target + window.location.search + window.location.hash,
    );
  } catch {
    /* A blocked history write must never stop the terminal loading. */
  }
}
