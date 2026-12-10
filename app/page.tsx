import { Section } from '@/components/Layout';
import { RollLink } from '@/components/Roll';
import { Shell } from '@/components/Shell';

export default function Home() {
  return (
    <Shell>
      <section className="band pad stack">
        <p className="eyebrow">Starter for the Sent messaging API</p>
        <h1>One sender profile for each customer.</h1>
        <p className="lede" style={{ maxWidth: '62ch' }}>
          A platform owner, the operator, onboards business customers, the tenants. Each tenant gets its own Sent sender profile, so its contacts, messages and sender stay apart from
          every other tenant. Billing and the 10DLC brand and campaign can stay with the organization.
        </p>
      </section>

      <section className="band pad" aria-label="Sign in">
        <div className="landing-grid">
          <div className="card entry">
            <h2>Operator</h2>
            <p>Create tenants, watch their readiness and usage, retry failed setups and reset owner passwords.</p>
            <RollLink className="btn-primary" text="Operator sign in" href="/operator" />
          </div>
          <div className="card entry">
            <h2>Tenant</h2>
            <p>Manage contacts, send texts, follow delivery and check whether the account is ready to send.</p>
            <RollLink className="btn-ghost" text="Tenant sign in" href="/tenant/login" />
          </div>
        </div>
      </section>

      <Section id="how" title="How it works">
        <ol className="steps">
          <li>
            <strong>Create a tenant.</strong> The operator adds a business such as Maple Street Dental. The platform creates a Sent sender profile and an owner login.
          </li>
          <li>
            <strong>Check readiness.</strong> A checklist shows whether the profile has a sender and a registration, with the next step for anything missing.
          </li>
          <li>
            <strong>Send texts.</strong> The owner signs in, adds contacts and sends. Every request carries that tenant's profile id, so nothing crosses over.
          </li>
          <li>
            <strong>Follow delivery.</strong> Webhooks update each message with its status, the reason for a failure and the price as reported by Sent.
          </li>
        </ol>
      </Section>
    </Shell>
  );
}
