> [!IMPORTANT] Disclaimer
> Beacon is an independent, non-commercial personal project. It is **not affiliated with, endorsed by, or sponsored by** any electric cooperative or distribution utility, brownoutba.com, or the University of the Cordilleras, and none of these organizations have reviewed or approved this site.
>
> Outage data is collected from public channels and may be delayed, incomplete, or inaccurate. It is provided for informational purposes only and should not be relied on for safety or other critical decisions. For authoritative information, always check your electric utility's official website or social media pages.
>
> Utility names and acronyms are trademarks of their respective owners and are used here for identification only.

Beacon started as my group's capstone project at the University of the Cordilleras, where BENECO was our industry partner. Benguet's electrical grid, including Baguio City, is managed by BENECO. In interviews with the cooperative, it became clear that the customer-facing side was lacking — the public couldn't easily see what an outage notice actually meant for their area.

This site is my solo rebuild of that idea, expanded from Benguet to **133 electric cooperatives and distribution utilities across the Philippines** to make power outage data more accessible and easier to understand. The name carried over — Beacon is derived from BENECO.

## How it works

Every outage on the site goes through three steps:

1. **Collect** — Beacon polls public outage feeds on a schedule (direct utility APIs where available, plus nationwide outage data via [brownoutba.com](https://brownoutba.com/)). History is never deleted, so uptime and analytics can look back over months.
2. **Resolve** — each advisory's freeform area text is mapped to 10-digit PSGC barangays using a national gazetteer (PSA / BetterGov `Q2_2024` PSGC). Rules read it first; where AI fallback is enabled, names that rules can't read go to an AI model whose answers are verified in code (the barangay must exist, belong to the named municipality, match the feeder when known, and appear in the text). Anything that fails stays `unresolved`.
3. **Display & Open Data** — Beacon shades affected barangays, municipalities, and provinces per utility or across the entire Philippines, tracks uptime and downtime analytics, and exposes read-only public JSON endpoints under `/api/v1` (`/api/v1/utilities`, `/api/v1/outages`, `/api/v1/uptime`, and more). AI assistants can look up outages through `/mcp`. See the [API docs](/docs/api).

Not every utility publishes the same data. Where a utility provides feeder-to-barangay mappings (such as BENECO), Beacon surfaces feeder views too; utilities without an unscheduled feed are labelled **Scheduled notices only** so the interface never implies power is up when unscheduled outage data isn't available. When a planned outage overlaps an unplanned one, Beacon shows it once rather than twice.

## Data sources

- **Outage advisories:** Direct utility feeds where available, and [brownoutba.com](https://brownoutba.com/) for unscheduled and scheduled outage data nationwide. Updates from brownoutba.com are paused since January 2, 2027, so those utilities show past outages only.
- **Administrative codes & boundaries:** PSA / [BetterGov](https://statistics.bettergov.ph/) `Q2_2024` PSGC and NAMRIA/OCHA administrative boundaries.
- **Basemap:** [OpenFreeMap](https://openfreemap.org/) / OpenStreetMap contributors.
