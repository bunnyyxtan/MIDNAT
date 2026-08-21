/**
 * /legal/:doc. An unknown slug is a 404, not an empty document shell.
 */
import { useParams } from 'wouter';
import { LegalDocument } from '@/components/legal/legal-document';
import { isLegalSlug } from '@/lib/legal/documents';
import NotFound from '@/pages/not-found';

export default function LegalDocumentPage() {
  const { doc } = useParams<{ doc?: string }>();
  if (!doc || !isLegalSlug(doc)) return <NotFound />;
  return <LegalDocument slug={doc} />;
}
