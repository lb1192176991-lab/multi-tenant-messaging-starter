'use client';

import { PageHead, Section } from '@/components/Layout';
import { Shell } from '@/components/Shell';

// Shown when a page fails while it renders. The message of the error is not shown, because it can name internals.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Shell>
      <PageHead eyebrow="Error" title="This page could not be loaded" lede="The server hit a problem while building the page. Trying again often works." />
      <Section id="what-now" title="What to do">
        <div className="stack">
          <div className="head-actions">
            <button type="button" className="btn btn-primary" onClick={reset}>
              Try again
            </button>
            <a className="btn btn-ghost" href="/">
              Go to the start page
            </a>
          </div>
          <p className="muted">
            If it keeps failing and you run this app yourself, read the terminal where it runs. A problem with the settings in .env is printed there with the fix.
            {error.digest && ` Reference: ${error.digest}.`}
          </p>
        </div>
      </Section>
    </Shell>
  );
}
