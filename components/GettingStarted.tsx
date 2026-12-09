'use client';

import { useEffect, useState } from 'react';
import { browserStorage, GETTING_STARTED_STEPS, readDismissed, writeDismissed } from '@/lib/client/guide';

// The five steps of a first run. It shows on the operator home while there are no tenants, and it can be hidden for good.
export function GettingStarted() {
  // Unknown until the browser storage has been read, so a hidden guide never flashes.
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setDismissed(readDismissed(browserStorage()));
  }, []);

  const hide = () => {
    const saved = writeDismissed(browserStorage());
    setDismissed(true);
    setMessage(saved ? 'The getting started guide is hidden and will not come back.' : 'The getting started guide is hidden for now. This browser did not allow saving the choice.');
    // The button that had focus is gone, so focus moves to the next step on the page.
    document.getElementById('first-tenant-title')?.focus();
  };

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite">
        {message}
      </div>
      {dismissed === false && (
        <section className="band pad" aria-labelledby="getting-started-title">
          <div className="section-title">
            <h2 id="getting-started-title">Getting started</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={hide}>
              Hide this guide
            </button>
          </div>
          <ol className="steps">
            {GETTING_STARTED_STEPS.map((step) => (
              <li key={step.title}>
                <strong>{step.title}.</strong> {step.detail}
                {step.href && step.linkText && (
                  <>
                    {' '}
                    <a href={step.href}>{step.linkText}</a>
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
