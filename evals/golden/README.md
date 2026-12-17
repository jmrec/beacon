# Golden records

Notices checked by hand, with the answer the map should show. They are the
area resolver's eval set; nothing in production reads them.

- **Add or fix one:** run `pnpm dev`, open `/dev/resolver`, and press
  **Check answer** on a notice. Save it as correct, or fix it first.
- **Score the resolver:** `pnpm resolver:eval` (options: `--model <id>`,
  `--only <key prefix>`, `--concurrency <n>`). It runs rules + AI as the map
  does and compares municipalities, barangays (in their included/excluded role)
  and sitio lists. Confidence, mentions and unresolved text are not scored.
  Reports go to `evals/reports/` (not committed).
- **Where errors come from:** each wrong entry is tagged with the step that
  produced it: `rules` (the matcher's reading was wrong, it won over Luna's,
  or Luna wasn't asked), `not sent` (Luna was asked only about other names;
  judged by name, so an alias the rules should have read lands here too),
  `luna`, `checks` (Luna was right and a check dropped it) or `merge`. The
  summary counts them per step.

One file per area key (`resolutionKey(text, feeder)`, first 16 hex characters).
