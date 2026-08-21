# Third-party notices

This file records components and references that are **not** MIDNAT's own work,
each under its own terms. MIDNAT's own source is licensed separately under the
MIT License by decision of the project owner; those terms are in `LICENSE` at
the root of this repository.

## Design reference: Beautiful UI

MIDNAT's Intelligence surfaces were reviewed against the interaction primitives
published at [beautifului.dev](https://beautifului.dev), and several of them
informed the behaviour of MIDNAT components. Specifically, the following ideas
were adapted:

- a unified prompt surface in place of a separate input and submit control
  (`apps/terminal/src/components/intelligence/ask-thread.tsx`),
- an elapsed-time readout in place of an indefinite loading animation
  (`apps/terminal/src/components/intelligence/elapsed.tsx`),
- old/new visual weighting in a change table
  (`apps/terminal/src/components/intelligence/what-changed.tsx`),
- a review-and-decide panel for a system-prepared draft
  (`apps/terminal/src/components/intelligence/order-draft.tsx`),
- named, non-technical disclosure of which subsystems produced an answer
  (`apps/terminal/src/components/intelligence/context-chips.tsx`),
- a connected provenance sequence in the trust surface
  (`apps/terminal/src/components/intelligence/verify-mode.tsx`).

**No Beautiful UI source code was copied into this repository.** Every file
listed above was written from scratch against MIDNAT's own design system,
tokens, component stack and product semantics; the adaptation is at the level
of interaction behaviour, not implementation. No Beautiful UI visual identity,
typography, colour, iconography, spacing scale, motion signature or demo
content was adopted, and no dependency was added.

This notice is recorded because Beautiful UI is distributed under the MIT
licence and its influence on the components above is real and worth crediting,
even where the licence's conditions on copies and substantial portions are not
triggered.

```
MIT License

Copyright (c) 2026 Shane Levine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
