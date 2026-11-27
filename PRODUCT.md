# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Public residents and customers of the Benguet electric grid, including Baguio City, checking whether a power outage affects their home or barangay and when power is expected back. They are often on a phone, mid-outage or planning around a scheduled one. Other audiences (cooperative staff, journalists, other co-ops' customers) are not confirmed.

## Product Purpose
Make BENECO's outage data more accessible and easier to understand. BENECO's own systems lack a customer-facing view of what an outage means for a given area. Beacon turns raw advisories into a map of affected barangays, municipalities, and provinces, plus a list by status. Success: a resident can tell within seconds whether their area is affected and what state the outage is in.

## Positioning
An independent, public-facing translation layer over BENECO's outage data: free-text advisory areas (and, in the planned direction, GIS/ADMS grid footprints) become shaded places a resident recognizes. Not an official BENECO product.

## Operating Context
Pipeline per outage: collect from BENECO's public API for a period (`today`, `this_week`, `last_week`) and type (`all`, `scheduled`); resolve the free-text area to cities and barangays (with `id` and `pcode`) using an LLM constrained to BENECO's actual service area, keeping anything it can't place as `unresolved`; display shaded areas on a map and the same outages listed by status: `ongoing`, `scheduled`, `cancelled`, `restored`. Planned: BENECO moves to GIS/ADMS merged-polygon footprints persisted by a server-side poller (see docs/architecture/design-notes.md), keeping the resolver for other cooperatives.

## Capabilities and Constraints
- Stack: TanStack Start (React), Tailwind, shadcn components, MapLibre-based maps, AG Grid, Neon/Drizzle; LikeC4 architecture docs in docs/architecture.
- BENECO-first; multi-cooperative support is a stated direction via the reusable resolver, not a current commitment.
- Resolver output carries per-barangay scope (whole vs. included areas) and confidence; unplaceable text stays visibly `unresolved`.
- Map semantics: red = ongoing/open footprint, green = recently restored within the selected period.

## Brand Commitments
- The name "Beacon" stays (derived from BENECO; carried over from the capstone).
- Must read as unaffiliated with BENECO and the University of the Cordilleras; the README disclaimer reflects this.

## Evidence on Hand
Real BENECO advisory payloads and resolved outputs are shown in README.md. No testimonials, usage metrics, or user research exist; do not invent them.

## Product Principles
- Map first: the shaded map is the primary surface; lists support it.
- Honest about uncertainty: confidence and `unresolved` areas are shown, not hidden.
- Answer "is my area affected?" before anything else.
- Never imply official status.

## Accessibility & Inclusion
Red/green status must not rely on color alone (color-blind safe). Mobile web use during outages is a primary scenario.
