import { createFileRoute } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { getApiDocs } from "#/components/api-docs.functions.ts";
import {
  API_BASE_URL,
  type EndpointDoc,
  type ErrorDoc,
  MCP_TOOLS,
  MCP_URL,
  STATUS_MEANINGS,
} from "#/components/api-docs.ts";
import { pausedOverviewText } from "#/components/PausedNote.tsx";
import { Button } from "#/components/ui/button.tsx";

const CLAUDE_CODE_COMMAND = `claude mcp add --transport http beacon ${MCP_URL}`;
const GITHUB_URL = "https://github.com/jmrec/beacon";
const BROWNOUTBA_TERMS_URL = "https://brownoutba.com/terms";

export const Route = createFileRoute("/docs/api")({
  head: () => ({ meta: [{ title: "API docs | Beacon" }] }),
  loader: () => getApiDocs(),
  component: ApiDocsPage,
});

const LINK =
  "underline underline-offset-2 hover:text-(--sea-ink) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const H2 = "display-title text-2xl font-bold text-(--sea-ink) sm:text-3xl";
const H3 = "mt-6 mb-2 text-base font-bold text-(--sea-ink)";
const CODE = "font-mono text-[0.9em] bg-(--surface) px-1 py-0.5";
const SCROLL =
  "overflow-auto border border-(--line) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const TH =
  "border-b border-(--line) px-3 py-2 text-left font-mono text-[11px] font-medium tracking-wider uppercase";
const TD = "border-b border-(--line) px-3 py-2 align-top";

/** Shows `backtick` text from the OpenAPI prose as code. */
function Prose({ text }: { text: string }) {
  let offset = 0;
  return text.split("`").map((part, i) => {
    const key = offset;
    offset += part.length + 1;
    return i % 2 ? (
      <code key={key} className={CODE}>
        {part}
      </code>
    ) : (
      <span key={key}>{part}</span>
    );
  });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={label}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? "Copied" : "Copy"}
      </Button>
      <output className="sr-only">{copied ? "Copied to clipboard" : ""}</output>
    </>
  );
}

function CodeBlock({ label, children }: { label: string; children: string }) {
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
      tabIndex={0}
      aria-label={label}
      className={`${SCROLL} max-h-96 bg-[#0c1b33] p-3 text-[#e8efff]`}
    >
      <pre className="font-mono text-xs leading-relaxed">
        <code>{children}</code>
      </pre>
    </section>
  );
}

function Table({
  caption,
  heads,
  minWidth = "min-w-[40rem]",
  children,
}: {
  caption: string;
  heads: string[];
  minWidth?: string;
  children: ReactNode;
}) {
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
      tabIndex={0}
      aria-label={caption}
      className={SCROLL}
    >
      <table
        className={`w-full ${minWidth} border-collapse text-sm [overflow-wrap:normal]`}
      >
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-(--surface) text-(--sea-ink)">
          <tr>
            {heads.map((h) => (
              <th key={h} scope="col" className={TH}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </section>
  );
}

function ErrorTable({
  caption,
  errors,
}: {
  caption: string;
  errors: ErrorDoc[];
}) {
  return (
    <Table caption={caption} heads={["Status", "Code", "When"]}>
      {errors.map((e) => (
        <tr key={`${e.status}-${e.code}`}>
          <td className={TD}>{e.status}</td>
          <td className={TD}>
            <code className={CODE}>{e.code}</code>
          </td>
          <td className={TD}>
            <Prose text={e.description} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

function Endpoint({ e }: { e: EndpointDoc }) {
  const title = `${e.method} ${e.path}`;
  return (
    <section
      aria-labelledby={e.id}
      className="border-t border-(--line) pt-8 mt-10"
    >
      <h2 id={e.id} className={`${H2} font-mono`}>
        {title}
      </h2>
      <p className="mt-1 font-bold text-(--sea-ink)">{e.summary}</p>
      <p className="mt-2 max-w-3xl">
        <Prose text={e.description} />
      </p>

      <h3 className={H3}>Parameters</h3>
      {e.params.length === 0 ? (
        <p>None.</p>
      ) : (
        <Table
          caption={`Parameters of ${title}`}
          heads={["Name", "Required", "Allowed values", "Default", "Meaning"]}
        >
          {e.params.map((p) => (
            <tr key={p.name}>
              <td className={TD}>
                <code className={CODE}>{p.name}</code>
              </td>
              <td className={TD}>{p.required ? "Yes" : "No"}</td>
              <td className={TD}>{p.values}</td>
              <td className={TD}>
                <Prose text={p.defaultValue} />
              </td>
              <td className={`${TD} min-w-64`}>
                <Prose text={p.description} />
              </td>
            </tr>
          ))}
        </Table>
      )}

      <h3 className={H3}>Example request</h3>
      <div className="flex flex-col gap-2">
        <CodeBlock label={`Example request for ${title}`}>
          {`curl "${e.exampleUrl}"`}
        </CodeBlock>
        <div>
          <CopyButton
            text={e.exampleUrl}
            label={`Copy example URL for ${title}`}
          />
        </div>
      </div>

      {e.exampleResponse && (
        <>
          <h3 className={H3}>Example response</h3>
          <CodeBlock label={`Example response for ${title}`}>
            {e.exampleResponse}
          </CodeBlock>
        </>
      )}

      {e.errors.length > 0 && (
        <>
          <h3 className={H3}>Errors</h3>
          <ErrorTable caption={`Errors of ${title}`} errors={e.errors} />
        </>
      )}
    </section>
  );
}

function ApiDocsPage() {
  const docs = Route.useLoaderData();
  const example =
    docs.endpoints.find((e) => e.path === "/outages")?.exampleUrl ??
    `${API_BASE_URL}/utilities`;
  const paused = pausedOverviewText();
  return (
    <main id="main-content">
      <section className="border-b border-(--line) bg-(--surface)">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-3">
            <p className="island-kicker">Open data</p>
            <h1 className="display-title text-4xl font-bold text-(--sea-ink) sm:text-5xl">
              Beacon API
            </h1>
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 text-(--sea-ink-soft) sm:py-14 [&_p]:leading-relaxed">
        <div className="max-w-3xl">
          <p>
            The Beacon API gives you the outage data behind this site as JSON.
            It is read-only. You do not need a key. Each internet (IP) address
            can make 60 requests a minute; after that you get a{" "}
            <code className={CODE}>429</code> until the minute is over.
          </p>
          <p className="mt-3">
            Base URL: <code className={CODE}>{API_BASE_URL}</code>
          </p>
          <p className="mt-3">Try this in a terminal or a browser:</p>
          <div className="mt-2 flex flex-col gap-2">
            <CodeBlock label="Example URL">{example}</CodeBlock>
            <div>
              <CopyButton text={example} label="Copy example URL" />
            </div>
          </div>
          <p className="mt-3">
            Every answer has a <code className={CODE}>meta</code> part (version,
            time, credit) and a <code className={CODE}>data</code> part. Errors
            look like{" "}
            <code className={CODE}>
              {'{"error":{"code":"…","message":"…"}}'}
            </code>
            . Times are Philippine time (+08:00) unless a field says UTC.
          </p>
        </div>

        <section aria-labelledby="before" className="mt-10 max-w-3xl">
          <h2 id="before" className={H2}>
            Before you use it
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5">
            <li>
              Beacon is unofficial. It is not affiliated with BENECO or any
              other utility.
            </li>
            <li>
              Outages can be late, wrong or missing. No result does not mean the
              power was on.
            </li>
            <li>
              Do not use it for emergencies. Call your utility or local
              emergency services.
            </li>
            <li>
              History, CSV and analytics cover BENECO only for now. Other
              utilities answer <code className={CODE}>403</code>.
            </li>
            <li>
              Data for utilities that Beacon gets from{" "}
              <a
                href="https://brownoutba.com/"
                target="_blank"
                rel="noopener noreferrer"
                className={LINK}
              >
                brownoutba.com
              </a>{" "}
              belongs to brownoutba.com; see{" "}
              <a
                href={BROWNOUTBA_TERMS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={LINK}
              >
                their terms
              </a>
              . Beacon does not claim a licence for it, so ask them before you
              republish it. {paused ? `${paused} ` : ""}
              Look at <code className={CODE}>meta.updatesPausedSince</code>: it
              is a date when updates are paused, and{" "}
              <code className={CODE}>null</code> when they are not.
            </li>
            <li>
              Some outages list <code className={CODE}>unresolved</code> names.
              Beacon could not place those on the map, but it still shows them.
            </li>
          </ul>
        </section>

        <section aria-labelledby="ai-assistants" className="mt-10 max-w-3xl">
          <h2 id="ai-assistants" className={H2}>
            Use with AI assistants
          </h2>
          <p className="mt-3">
            MCP (Model Context Protocol) lets AI assistants such as Claude look
            up outages in Beacon. It is read-only and free, with no sign-in.
          </p>
          <p className="mt-3">The address:</p>
          <div className="mt-2 flex flex-col gap-2">
            <CodeBlock label="MCP server address">{MCP_URL}</CodeBlock>
            <div>
              <CopyButton text={MCP_URL} label="Copy MCP server address" />
            </div>
          </div>

          <h3 className={H3}>Add it</h3>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              In Claude: open the settings, add a custom connector and paste the
              address.
            </li>
            <li>In Claude Code: run this command.</li>
          </ul>
          <div className="mt-2">
            <CodeBlock label="Claude Code command">
              {CLAUDE_CODE_COMMAND}
            </CodeBlock>
          </div>

          <h3 className={H3}>What it can look up</h3>
          <Table
            caption="MCP tools"
            heads={["Tool", "What it does"]}
            minWidth="min-w-0"
          >
            {MCP_TOOLS.map((t) => (
              <tr key={t.name}>
                <td className={TD}>
                  <code className={CODE}>{t.name}</code>
                </td>
                <td className={TD}>{t.does}</td>
              </tr>
            ))}
          </Table>
          <p className="mt-3">
            Try asking: &ldquo;Is there an outage in Loakan, Baguio?&rdquo;
          </p>

          <h3 className={H3}>Limits</h3>
          <ul className="list-disc space-y-2 pl-5">
            <li>300 requests a minute for each internet (IP) address.</li>
            <li>An empty answer does not prove the power is on.</li>
            <li>Not for emergencies.</li>
            <li>
              An assistant can misread an answer, so check Beacon or your
              utility.
            </li>
          </ul>
        </section>

        <nav aria-label="Endpoints" className="mt-10 max-w-3xl">
          <h2 className={H2}>Endpoints</h2>
          <ul className="mt-3 space-y-1">
            {docs.endpoints.map((e) => (
              <li key={e.id}>
                <a href={`#${e.id}`} className={LINK}>
                  <span className="font-mono">
                    {e.method} {e.path}
                  </span>{" "}
                  &ndash; {e.summary}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="max-w-5xl">
          {docs.endpoints.map((e) => (
            <Endpoint key={e.id} e={e} />
          ))}
        </div>

        {docs.sharedErrors.length > 0 && (
          <section
            aria-labelledby="shared-errors"
            className="mt-10 max-w-5xl border-t border-(--line) pt-8"
          >
            <h2 id="shared-errors" className={H2}>
              Errors any endpoint can return
            </h2>
            <div className="mt-3">
              <ErrorTable
                caption="Errors any endpoint can return"
                errors={docs.sharedErrors}
              />
            </div>
          </section>
        )}

        <section
          aria-labelledby="status"
          className="mt-10 max-w-5xl border-t border-(--line) pt-8"
        >
          <h2 id="status" className={H2}>
            What each status means
          </h2>
          <p className="mt-2 max-w-3xl">
            Outages carry a <code className={CODE}>state</code>. Read the word,
            not a colour.
          </p>
          <div className="mt-3">
            <Table caption="Outage states" heads={["State", "Meaning"]}>
              {STATUS_MEANINGS.map((s) => (
                <tr key={s.state}>
                  <td className={TD}>
                    <code className={CODE}>{s.state}</code>
                  </td>
                  <td className={`${TD} min-w-64`}>{s.meaning}</td>
                </tr>
              ))}
            </Table>
          </div>
        </section>

        <section
          aria-labelledby="links"
          className="mt-10 max-w-3xl border-t border-(--line) pt-8"
        >
          <h2 id="links" className={H2}>
            More
          </h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>
              <a href="/api/v1/openapi.json" className={LINK}>
                openapi.json
              </a>{" "}
              has the full description of every field. This page is built from
              it.
            </li>
            <li>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={LINK}
              >
                Source code on GitHub
              </a>
            </li>
          </ul>
        </section>
      </div>
    </main>
  );
}
