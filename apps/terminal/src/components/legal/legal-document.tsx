/**
 * One renderer for all five documents (directive sections 40, 59, 63, 71).
 *
 * Long-form reading inside a trading terminal, held to the same rules as every
 * other surface: measured line length, mono for anything that is an identifier,
 * tables that become readable rows on a phone instead of a horizontal scroll,
 * and no decoration that competes with the text.
 *
 * Inline [[slug]] tokens become real links through the document registry, so
 * cross references cannot rot.
 */
import { Fragment, type ReactNode } from 'react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import {
  LEGAL_DOCUMENTS,
  legalRoute,
  legalDocumentMeta,
  isLegalSlug,
  type LegalSlug,
} from '@/lib/legal/documents';
import { LEGAL_CONTENT, type Block } from '@/lib/legal/content';
import { usePrivacySettingsOpener } from '@/lib/privacy/use-consent';

const TOKEN = /\[\[([a-z-]+)\]\]/g;

/** Splits a paragraph on [[slug]] tokens and links each one. */
function inline(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((match = TOKEN.exec(text)) !== null) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    const slug = match[1]!;
    if (isLegalSlug(slug)) {
      parts.push(
        <Link
          key={`${slug}-${match.index}`}
          href={legalRoute(slug)}
          data-testid={`link-inline-${slug}`}
          className="rounded text-foreground underline underline-offset-4 hover:text-primary"
        >
          {legalDocumentMeta(slug).title}
        </Link>,
      );
    } else {
      // A token that does not resolve is a content bug, and a test fails on
      // it. At runtime the raw text is shown rather than an empty gap.
      parts.push(match[0]);
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>);
}

function TableBlock({
  columns,
  rows,
}: {
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}) {
  return (
    <>
      {/* Phones: one card per row, every cell labelled. A five column table
          inside a 320px viewport is a horizontal scrollbar, not a table. */}
      <ul className="space-y-3 md:hidden">
        {rows.map((row) => (
          <li key={row[0]} className="rounded-lg border bg-card p-3">
            <p className="break-all font-mono text-[11px] text-foreground">
              {row[0]}
            </p>
            <dl className="mt-2 space-y-1.5">
              {columns.slice(1).map((column, index) => (
                <div key={column}>
                  <dt className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                    {column}
                  </dt>
                  <dd className="font-sans text-[13px] leading-snug text-foreground">
                    {row[index + 1]}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-hidden rounded-lg border md:block">
        <table className="w-full border-collapse text-left align-top">
          <thead>
            <tr className="bg-muted/40">
              {columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="border-b px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]} className="border-b last:border-b-0">
                {row.map((cell, index) => (
                  <td
                    key={`${row[0]}-${index}`}
                    className={
                      index === 0
                        ? 'px-3 py-2.5 align-top font-mono text-[11px] text-foreground'
                        : 'px-3 py-2.5 align-top font-sans text-[13px] leading-snug text-muted-foreground'
                    }
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PrivacySettingsBlock() {
  const open = usePrivacySettingsOpener();
  if (open === null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="button-open-privacy-settings"
      onClick={open}
    >
      Open privacy settings
    </Button>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'p':
      return (
        <p className="font-sans text-[14px] leading-relaxed text-muted-foreground">
          {inline(block.text)}
        </p>
      );
    case 'list':
      return (
        <ul className="space-y-2">
          {block.items.map((item) => (
            <li
              key={item}
              className="relative pl-4 font-sans text-[14px] leading-relaxed text-muted-foreground before:absolute before:left-0 before:top-[0.7em] before:size-1 before:rounded-full before:bg-border"
            >
              {inline(item)}
            </li>
          ))}
        </ul>
      );
    case 'note':
      return (
        <p className="rounded-lg border border-border/60 bg-muted/30 p-3 font-sans text-[13px] leading-relaxed text-muted-foreground">
          {inline(block.text)}
        </p>
      );
    case 'table':
      return <TableBlock columns={block.columns} rows={block.rows} />;
    case 'privacy-settings':
      return <PrivacySettingsBlock />;
  }
}

export function LegalDocument({ slug }: { slug: LegalSlug }) {
  const meta = legalDocumentMeta(slug);
  const sections = LEGAL_CONTENT[slug];
  const others = LEGAL_DOCUMENTS.filter((doc) => doc.slug !== slug);

  return (
    <article
      data-testid={`view-legal-${slug}`}
      className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6 lg:px-6 lg:pt-10"
    >
      <Link
        href="/legal"
        data-testid="link-legal-back"
        className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        Legal
      </Link>

      <h1 className="mt-3 font-sans text-[26px] font-bold leading-tight tracking-tight lg:text-[32px]">
        {meta.title}
      </h1>
      <p className="mt-2 font-sans text-[14px] leading-relaxed text-muted-foreground">
        {meta.summary}
      </p>
      <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.08em] tabular-nums text-muted-foreground">
        Version {meta.version} <span className="text-border">|</span> Updated{' '}
        {meta.updated}
      </p>

      {/* Contents: five to eleven sections per document is exactly the range
          where a phone reader needs a map and a desktop reader does not mind
          one. */}
      <nav aria-label="Contents" className="mt-6 rounded-lg border bg-card p-4">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Contents
        </p>
        <ol className="mt-2 space-y-1">
          {sections.map((section, index) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="font-sans text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                <span className="mr-2 font-mono text-[11px] tabular-nums text-border">
                  {String(index + 1).padStart(2, '0')}
                </span>
                {section.heading}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="mt-8 space-y-8">
        {sections.map((section) => (
          <section key={section.id} id={section.id} className="scroll-mt-20">
            <h2 className="font-sans text-[17px] font-semibold leading-snug">
              {section.heading}
            </h2>
            <div className="mt-2.5 space-y-3">
              {section.blocks.map((block, index) => (
                <BlockView key={index} block={block} />
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="mt-12 border-t pt-5">
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          The other documents
        </p>
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
          {others.map((doc) => (
            <li key={doc.slug}>
              <Link
                href={legalRoute(doc.slug)}
                data-testid={`link-legal-${doc.slug}`}
                className="font-sans text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                {doc.title}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}
