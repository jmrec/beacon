> [!IMPORTANT] Disclaimer
> Beacon is an independent, non-commercial personal project. It is **not affiliated with, endorsed by, or sponsored by** BENECO (Benguet Electric Cooperative) or the University of the Cordilleras, and neither organization has reviewed or approved this site.
>
> Outage data is taken from BENECO's public channels and may be delayed, incomplete, or inaccurate. It is provided for informational purposes only and should not be relied on for safety or other critical decisions. For authoritative information, always check BENECO's [official website](https://beneco.com.ph/) or [Facebook page](https://www.facebook.com/benguetelectric).
>
> "BENECO" and other organization names are trademarks of their respective owners and are used here for identification only.

Beacon was the name of my group's capstone project at the University of the Cordilleras. For that project, BENECO was our industry partner. Benguet's electrical grid, including Baguio City, is managed by BENECO. In interviews with the cooperative, it was identified that their system's customer-facing side is lacking — the public can't easily see what an outage means for their area.

This site is my own version of that idea, rebuilt as a solo project to **make BENECO's outage data more accessible and easier to understand**. The name carried over — Beacon is just derived from BENECO.

## How it works

Every outage on the site goes through three steps:

1. **Collect** — every five minutes, fetch BENECO's unscheduled and scheduled advisories for this week and last week, and keep them. History is never deleted, so the uptime page can look back over months.
2. **Resolve** — turn each advisory's written area into barangays. Code reads it first, using a list of BENECO's barangays and known place names. Only the names code can't read go to an AI model, and its answer is checked: the barangay must exist, be in the named municipality, be on the advisory's feeder, and be named in the text. Anything that fails is kept as `unresolved`. If nothing can be read, every barangay on the advisory's feeder is shown, marked approximate.
3. **Display** — shade the affected barangays, municipalities, and provinces on the map, and list the same outages by status: `ongoing`, `scheduled`, `cancelled`, and `restored`. Areas placed by AI are labelled "AI-matched".

When a planned outage turns into an unplanned one (or the other way around), Beacon shows it once rather than twice.