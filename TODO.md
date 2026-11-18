## Founder Connect navigation and trial copy refinement
- [x] Make the Founder Connect rounded navigation render on normal laptop widths by moving the full-nav breakpoint to 900px and preserving a working mobile menu below it.
- [x] Rewrite the trial explanation so it clearly describes a small, time-boxed project, deliverable, check-ins, end date, and mutual decision.

## Funding page mode switch and navigation
- [x] Add a standalone Funding page to the Million Dollar Idea folder and expose it from the main navigation.
- [x] On entry, show two funding paths—Crowdfunding and VC Funding—in a premium glass segmented switch on the right side of the header.
- [x] Make the selected glass indicator slide between modes without a full reload; update the visible form and URL hash while preserving each mode's draft values.
- [x] Keep the funding page responsive: two columns with a preview rail on desktop, stacked preview on tablet, and a single-column flow with a visible mode switch and horizontally scrollable steps on mobile.

## Crowdfunding founder application and campaign signals
- [x] Provide accessible, labeled crowdfunding steps for Startup, Team, Idea, Funding, and Story & media, with visible progress and inline validation.
- [x] Include startup identity, tagline, category, stage, team, problem/solution, business model, target amount, duration, funding purpose, allocation percentages totaling 100%, campaign story, and asset placeholders; do not include a minimum bid price field.
- [x] Provide Save draft and autosave feedback, plus a live campaign preview that updates from entered startup name, tagline, category, stage, target, story, and allocation values.
- [x] Show listed-campaign signal metrics for views, interested supporters, investor requests, and connection activity, with clear non-binding/illustrative labeling.
- [x] Let a visitor express interest and let a founder continue a connection from the signal area, with visible status feedback and no payment or investment transaction.

## VC funding application and investor readiness view
- [x] Provide an investor-focused VC application with company details, round, amount, previous funding, valuation, runway, equity/instrument, revenue/traction, growth, materials, and investor questions.
- [x] Make the VC preview feel more confidential and selective while staying visually connected to the crowdfunding mode.
- [x] Include investor-material readiness, fit/signal summary, and a “Submit to VC network” action that clearly remains a non-binding application.

## Trust, accessibility, and validation
- [x] Include founder and investor verification/review language, risk/compliance reminders, and a non-binding application disclaimer.
- [x] Support keyboard navigation, visible focus, semantic labels, live status announcements, readable contrast, and reduced-motion behavior.
- [x] Serve the page and assets through the project handler on an ephemeral local preview port, keep `public/manus-routes.json` synchronized, and validate HTML/CSS/source structure plus HTTP responses before delivery. Node.js is not installed on this Mac, so JavaScript syntax was reviewed at source level rather than with `node --check`.

## Resources shelf
- [x] Add a public Resources page where visitors can browse every current MDI PDF and software tool from one place.
- [x] Show two existing PDFs and four existing MDI software destinations as resource cards with descriptions, type labels, metadata, and direct open actions.
- [x] Provide keyword search, All/PDFs/Software filters, live result counts, an empty state, keyboard `/` focus shortcut, responsive layout, visible focus, and reduced-motion behavior.
- [x] Add the Resources destination to shared navigation, serve its HTML/CSS/JS and PDF files through the local project handler, and keep `public/manus-routes.json` synchronized.
