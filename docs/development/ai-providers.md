# AI provider development

MIDNAT Intelligence separates deterministic financial truth from bounded model
interpretation. Protocol state, prices, collateral, margin, leverage, funding,
liquidation, PnL, settlement and exposure limits come from deterministic
systems. A model may explain those values; it does not author them.

## No-key development

No model credential is required to install, typecheck, build, run deterministic
tests, inspect protocol math, inspect schemas or run the public terminal against
the official hosted MIDNAT API.

When no provider key is configured, code that deliberately requests a model
must report model interpretation as unavailable. It must not fabricate output
or silently use another provider.

## Supported provider

The public provider adapter supports OpenRouter through its OpenAI-compatible
server API. Configure it only in a trusted local Node process:

```text
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_API_KEY=
```

`OPENROUTER_BASE_URL` is optional and defaults to the URL above.
`OPENROUTER_API_KEY` is required only when exercising model-backed code.

Never expose a provider key through a `VITE_` variable, browser bundle,
localStorage, client request, screenshot, log or committed environment file.
The public terminal never reads these variables.

## Failure behavior

Missing configuration fails lazily when model-backed code is invoked, not when
the package is imported. Provider authentication errors, rate limits, timeouts
and outages remain provider failures; callers must degrade to the deterministic
path or an explicit unavailable state and must not echo credentials or
authorization headers.

Production MIDNAT services use separately operated configuration. This document
describes external development, not the official venue runtime.