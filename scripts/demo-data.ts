import type { BillingMode } from '../lib/client/types';

// Sample data shared by the demo scripts. Every business, person and number is fictional:
// numbers use +1555010xxxx and emails use the reserved .example domain.

export const DEMO_PASSWORD = 'Demo-passw0rd-2026';

export interface DemoTenantDef {
  key: 'maple' | 'lakeside' | 'harbor';
  name: string;
  shortName: string;
  ownerEmail: string;
  // A fixed profile id. The mock preloads it with --demo, so the seeded tenants work against it.
  profileId: string;
  inheritCompliance: boolean;
  billing: BillingMode;
  // False for a tenant that has no sender, so its texts to US numbers fail with DELIVERY_003.
  hasSender: boolean;
  seed: number;
  // Last four digits of the first contact number, +1555010 and these four digits.
  numberBase: number;
  contacts: string[];
  // Messages per day on weekdays and on weekends, as inclusive ranges.
  weekday: [number, number];
  weekend: [number, number];
  templates: string[];
}

export const DEMO_TENANTS: readonly DemoTenantDef[] = [
  {
    key: 'maple',
    name: 'Maple Street Dental',
    shortName: 'MapleDental',
    ownerEmail: 'desk@maplestreetdental.example',
    profileId: '7f3a2c10-4b5d-4e6f-8a91-0c2d3e4f5a61',
    inheritCompliance: true,
    billing: 'organization',
    hasSender: true,
    seed: 20260101,
    numberBase: 1100,
    contacts: ['Emily Carter', 'Michael Reyes', 'Sarah Johnson', 'David Kim', 'Jessica Turner', 'Robert Hayes'],
    weekday: [3, 6],
    weekend: [0, 1],
    templates: [
      'Hi {first}, your cleaning at Maple Street Dental is booked for {day} at {time}.',
      'Hi {first}, this is a reminder from Maple Street Dental about your visit on {day} at {time}. Please call us if you need to change it.',
      'Hi {first}, it has been six months since your last visit. Book your next checkup with Maple Street Dental.',
      'Maple Street Dental: your X-ray results are ready. Ask for them at your next visit.',
    ],
  },
  {
    key: 'lakeside',
    name: 'Lakeside Fitness',
    shortName: 'Lakeside',
    ownerEmail: 'team@lakesidefitness.example',
    profileId: '7f3a2c10-4b5d-4e6f-8a91-0c2d3e4f5a62',
    inheritCompliance: true,
    billing: 'profile',
    hasSender: true,
    seed: 20260202,
    numberBase: 1200,
    contacts: ['Ashley Brooks', 'Brandon Wright', 'Megan Sullivan', 'Tyler Morgan', 'Olivia Bennett', 'Jordan Ellis'],
    weekday: [2, 5],
    weekend: [2, 4],
    templates: [
      'Hi {first}, your Lakeside Fitness class on {day} at {time} is confirmed.',
      'Lakeside Fitness: the pool is closed for cleaning on {day} morning.',
      'Hi {first}, your membership renews in three days. Thanks for training with Lakeside Fitness.',
      'New this week at Lakeside Fitness: a 6 am spin class on {day}.',
    ],
  },
  {
    key: 'harbor',
    name: 'Harbor Realty',
    shortName: 'Harbor',
    ownerEmail: 'office@harborrealty.example',
    profileId: '7f3a2c10-4b5d-4e6f-8a91-0c2d3e4f5a63',
    inheritCompliance: true,
    billing: 'organization',
    hasSender: false,
    seed: 20260303,
    numberBase: 1300,
    contacts: ['Natalie Foster', 'Kevin Parker', 'Rachel Greene', 'Daniel Hughes', 'Amanda Cole', 'Steven Price'],
    weekday: [0, 2],
    weekend: [0, 1],
    templates: [
      'Hi {first}, the open house on {day} runs from 1 pm to 3 pm. Harbor Realty hopes to see you there.',
      'Harbor Realty: a new listing near the waterfront matches your search.',
      'Hi {first}, your showing is set for {day} at {time}. See you at the property.',
      'Harbor Realty: the inspection report for your offer is ready.',
    ],
  },
];

// The reason text Sent sends along with each failure code the demo uses.
export const REASONS: Record<string, string> = {
  DELIVERY_003: 'No sender on this profile reaches this country.',
  DELIVERY_007: 'The recipient is not registered on this channel.',
  BUSINESS_004: 'The recipient opted out of messages from this sender.',
  CONVERSATION_TEMPLATE_REQUIRED: 'Only a template message can be sent outside an open conversation window',
  BUSINESS_005: "The template cannot be used for sending: it is not approved, not approved in the message's language, or the channel paused or disabled it over low quality",
};

// The two approved templates that every demo profile has in the mock. The seeded messages read like renders of them.
export const DEMO_TEMPLATES: readonly { name: string; body: string }[] = [
  {
    name: 'appointment_reminder',
    body: 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.',
  },
  {
    name: 'visit_confirmed',
    body: 'Hi {{customer_name}}, your visit with {{business_name}} on {{visit_time}} is confirmed. We look forward to seeing you.',
  },
];

export const reasonFor = (code: string) => REASONS[code] ?? 'The message could not be delivered.';

// The price the demo reports for a delivered message. Sent reports the real value, in its own unit.
export const DEMO_PRICE = 0.0079;
