# Commercial Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (executed natively in one session, one whole-branch review at the end).

**Goal:** Close the P0 gaps in the roadmap so ExamLite can be sold.

**Architecture:** One new migration (`20260108000000_commercial_readiness.sql`); small dependency-free ES modules for the new logic (`score-stats.js`, `print-exam.js`); views wired to them. No new libraries.

**Tech Stack:** Static ES modules, Supabase Postgres/RLS/RPC, Node test scripts.

**Spec:** docs/superpowers/specs/2026-12-30-commercial-roadmap-design.md

## Global Constraints

- Zero running cost: no paid service, no new npm dependency.
- UI text in Vietnamese. Deployed migrations are never edited; schema changes go in the new file.
- Do not run anything against the hosted database. Do not merge the PR.
- Never put the service_role key in the frontend or repo.

## Review Focus

- A student answer or imported file containing HTML must never execute on a teacher page.
- With shuffled options, the stored answer and the score must match what the student clicked.
- A license code must work exactly once, including under concurrent redemption.
- An expired Pro plan must fall back to the free limits without deleting anything.
- Print output for an exam with all four question types must keep the answer key aligned with each version.

## Tasks

1. **XSS and headers** — `ui-helpers.js` whitelist math-table tags; `sanitizeImageUrl` rejects quote characters; CSP in `vercel.json`; move the inline script out of `index.html`; CSV formula-injection guard. Test: `tests/unit.mjs`.
2. **Migration** — advisor fixes; `pro_until`, `license_codes`, `create_license_code` (service_role), `redeem_license`; quota, `my_plan`, `ai_consume` honour Pro; `exams.shuffle_options`, `attempts.option_order`, `start_attempt`, `_shape_result`, `save_exam`. Test: `tests/integration.mjs`.
3. **Shuffle UI** — editor toggles; student view renders `optionKeys`; result view renders `option_keys`.
4. **Plans UI** — plan bar, plans dialog with redeem form, `config.js` price/contact, error messages.
5. **Print versions** — `print-exam.js` (`buildVariants`, `renderPrintHtml`), button on the exam list, print CSS. Test: `tests/unit.mjs`.
6. **Score analytics** — `score-stats.js` (`summarizeScores`), chart and ranking on the submissions tab, Excel sheet. Test: `tests/unit.mjs`.
7. **Growth and account** — landing page, join link, duplicate exam, forgot password, terms page.
8. **Verification** — `npm test`, browser checks against the local stack with the CSP header, fresh-reviewer pass, PR.
