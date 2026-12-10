# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Public residents and customers of the Benguet electric grid, including Baguio City, checking whether a power outage affects their home or barangay and when power is expected back. They are often on a phone, mid-outage or planning around a scheduled one. Other audiences (cooperative staff, journalists, other co-ops' customers) are not targeted.

## Product Purpose
Make BENECO's outage data more accessible and easier to understand. BENECO's own systems lack a customer-facing view of what an outage means for a given area. Beacon turns raw advisories into a map of affected areas plus a list by status. Success: a resident can tell within seconds whether their area is affected and what state the outage is in.

## Positioning
An independent, public-facing translation layer over BENECO's outage data: advisories' feeders and free-text areas become shaded places a resident recognizes. Not an official BENECO product.

## Operating Context
How the system behaves (polling, feeder attribution, statuses, uptime) is specified in [docs/srs/2026-12-08-beacon-outage-map.md](docs/srs/2026-12-08-beacon-outage-map.md). Architecture is in [docs/architecture](docs/architecture/README.md).

## Capabilities and Constraints
- Stack: TanStack Start (React), Tailwind, shadcn components, MapLibre-based maps, AG Grid.
- BENECO-first; multi-cooperative support is a stated direction, not a current commitment.
- Map semantics: red = ongoing, green = recently restored within the selected period.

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
