# PlantLog — automated accessibility audit (guest demo and signed-in app)

**Pre-production engineering evidence, not an accessibility certification.**

The public PlantLog/NEXUSENA demo contains only synthetic data. A Chromium-based
`axe-core` check runs against a locally built Vite static frontend without
starting the authenticated API or accessing MongoDB.

## Automated coverage

The GitHub Actions `frontend-browser` job installs fixed CI-only versions
of Playwright and `@axe-core/playwright`, uses the system Chrome preinstalled
on the pinned `ubuntu-24.04` GitHub runner (its version is logged by CI),
then executes
`frontend/tests/accessibility-audit.test.cjs`. It tests **five** views
(overview, equipment registry, maintenance log, analytics, scenario) at
**1280px desktop** and **390px mobile** widths — **ten scans** total.
Each view is inspected with axe's `wcag2a`, `wcag2aa`, `wcag21a` and
`wcag21aa` tags. Serious/critical automated findings block CI.
All minor/moderate findings and `incomplete` checks remain visible in
`plantlog-automated-accessibility-evidence/accessibility-audit.json`.

The test also asserts no requests are made to `/api/` while inspecting
the public demo. Every scan must complete; a missing/failed scan or blocked
test must not result in a passing, empty report. There are no axe rule
exclusions and no baseline allowlist for serious findings.

## Limits and manual validation still required

axe does not cover every WCAG criterion or guarantee a meaningful accessible
experience. Dynamic focus transitions, landmarks, reading order, screen reader
announcements, touch targets, zoom at 200%/400%, high-contrast and reduced
motion modes, assistive technology interoperability and human comprehension
need separate manual testing. Color and contrast, where reported as automated
findings, must be reviewed in the actual product design context.

## Signed-in screens

`frontend/tests/signed-in-accessibility.test.cjs` covers the authenticated
application. It starts the built Express API against a disposable local
MongoDB database and a generated JWT secret, registers a synthetic operator
through the UI, and runs the same axe tags on **14 states**: login, register,
empty dashboard, asset registry (empty and with a row), the Register New Asset
dialog, asset details, the Create Log Entry dialog, the log list with an
incident and analytics at 1280px, plus dashboard, assets, logs and analytics
at 390px through the mobile navigation. Serious/critical findings fail CI;
selectors only (no page text or user data) are written to
`signed-in-accessibility.json` in the same evidence artifact.

It also checks what axe cannot see:

- the first Tab stop is a visible "Skip to main content" link that moves focus
  to `main` (WCAG 2.4.1);
- both dialogs are announced as labelled modal dialogs, take focus on open,
  keep Tab inside, close on Escape and return focus to the button that opened
  them (WCAG 2.1.2, 2.4.3, 4.1.2);
- dialog fields are found by their visible labels (WCAG 1.3.1, 3.3.2);
- mobile navigation links keep the visible short name in their accessible
  name (WCAG 2.5.3).

Screen-reader, zoom and contrast-mode testing by a person is still required.

**Release gate G07 remains HOLD** regardless of a green CI accessibility job.

## Vite build-security upgrade

The frontend development/build toolchain is updated from Vite 5 to the
supported **Vite 6.4.5** maintenance series. Existing React 18 and
`@vitejs/plugin-react` 4.7 support this pairing. The lockfile is generated
with the official npm registry; installation, TypeScript build, bundle budget,
synthetic fixture tests, lint, full Chromium flows and npm advisory/SBOM
checks must all pass together.

The runner-supplied Chrome is not version-locked: the CI image can change.
Tests must keep a real browser (not a DOM emulation), and the installed
browser version must remain visible in the job logs.

This protects the development toolchain from advisories resolved in later
Vite 6.x releases; it does not authorize Internet-facing development servers,
guarantee an absence of future CVEs, verify artifact provenance, or close
the broader supply-chain review gate **G08**.
