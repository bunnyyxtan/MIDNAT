/**
 * App-wide constants.
 *
 * The terminal is the only site on this deployment and owns its root, so
 * app.midnat.xyz serves it directly with no host redirect in front. The public
 * site is a separate deployment on its own host; nothing here routes to it, but
 * its origin is named so the terminal can never claim it as its own canonical.
 */

/** Public site. A different deployment, on the apex domain. */
export const LANDING_URL = 'https://midnat.xyz';

/** This terminal's own host. */
export const APP_URL = 'https://app.midnat.xyz';

export const APP_NAME = 'MIDNAT';
