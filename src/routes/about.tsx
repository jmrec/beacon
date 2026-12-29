import { calloutsExtension } from "@tanstack/markdown/extensions/callouts";
import { parseMarkdown } from "@tanstack/markdown/parser";
import { Markdown } from "@tanstack/markdown/react";
import { createFileRoute } from "@tanstack/react-router";
import aboutMarkdown from "#/data/about.md?raw";

export const Route = createFileRoute("/about")({
  component: About,
});

const parsed = parseMarkdown(aboutMarkdown, {
  extensions: [calloutsExtension()],
});

function About() {
  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-3">
            <p className="island-kicker">About</p>
            <h1 className="display-title text-4xl font-bold text-(--sea-ink) sm:text-5xl">
              Purpose of Beacon
            </h1>
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="prose max-w-3xl dark:prose-invert">
          <Markdown>{parsed}</Markdown>
        </div>
      </div>
    </main>
  );
}
