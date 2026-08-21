/**
 * Public adapter for the production guardrail pipeline's single diagnostic
 * dependency. The library never ships operator logging, request metadata, or a
 * telemetry backend. Applications may observe decisions through the returned
 * provenance object instead.
 */
export const logger = {
  warn(_fields: unknown, _message?: string): void {
    // Deliberately silent. Validation outcomes are returned to the caller.
  },
};