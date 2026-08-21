import { describe, expect, it } from 'vitest';

import {
  hasPrimaryIntelligenceEntry,
  registerPrimaryIntelligenceEntry,
} from '@/lib/intelligence-door';

/**
 * §52 entry-point policy.
 *
 * There is ONE Intelligence system, so the global orb must never sit beside a
 * page's own always-visible entry -- on trade desktop that was orb + rail +
 * order card, three copies of the same product competing for the same click.
 *
 * The registry is COUNTED rather than boolean for one specific reason: during
 * a route transition the incoming page mounts its entry before the outgoing
 * page unmounts its own. A boolean flag would be cleared by that late
 * unregister and strand the orb hidden on a page that has no entry of its
 * own. These tests pin that ordering down, because it is the failure mode
 * that is invisible until someone navigates quickly.
 */
describe('intelligence entry-point policy', () => {
  it('is dormant with no page-owned entry, so the orb may render', () => {
    expect(hasPrimaryIntelligenceEntry()).toBe(false);
  });

  it('suppresses the orb while a page owns a primary entry', () => {
    const release = registerPrimaryIntelligenceEntry();
    expect(hasPrimaryIntelligenceEntry()).toBe(true);
    release();
    expect(hasPrimaryIntelligenceEntry()).toBe(false);
  });

  it('survives an overlapping route transition (mount before unmount)', () => {
    const leaving = registerPrimaryIntelligenceEntry();
    const arriving = registerPrimaryIntelligenceEntry();

    // The outgoing page unregisters LAST. A boolean flag would report "no
    // entry" here and the orb would appear on top of the incoming page's rail.
    leaving();
    expect(hasPrimaryIntelligenceEntry()).toBe(true);

    arriving();
    expect(hasPrimaryIntelligenceEntry()).toBe(false);
  });

  it('ignores a double release rather than going negative', () => {
    const release = registerPrimaryIntelligenceEntry();
    release();
    release();
    expect(hasPrimaryIntelligenceEntry()).toBe(false);

    // A stuck negative count would permanently hide the orb everywhere.
    const again = registerPrimaryIntelligenceEntry();
    expect(hasPrimaryIntelligenceEntry()).toBe(true);
    again();
    expect(hasPrimaryIntelligenceEntry()).toBe(false);
  });
});
