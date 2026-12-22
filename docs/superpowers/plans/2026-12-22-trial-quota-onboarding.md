# Trial and quota onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each teacher 7 days of full use after sign-up, then a free tier of 3 exams, enforced on the server, plus a post-login onboarding card that pushes teachers to set up the Gemini key first.

**Architecture:** One new migration adds `teachers.trial_started_at`, a quota check inside `save_exam` for new exams only, and a `my_plan()` RPC. The frontend reads `my_plan()` and shows a plan bar, an onboarding card and a plans dialog on the teacher dashboard. Onboarding progress is derived from localStorage and the lists the dashboard already loads.

**Tech Stack:** Postgres (plpgsql, Supabase hosted and local CLI), supabase-js 2.121.0 (vendored UMD), vanilla ES modules, `tests/integration.mjs` (Node), Playwright via `playwright-core` in the scratchpad for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-22-trial-quota-onboarding-design.md`

## Global Constraints

- Trial length: 7 days, counted from `teachers.trial_started_at`.
- Free tier exam limit: 3 exams (new exams only; editing existing exams is never blocked).
- Error code: `exam_quota_reached`; the Vietnamese text is mapped in `ERROR_MESSAGES` in `store.js`.
- Migration file: `supabase/migrations/20260104000000_trial_quota.sql`. Do not edit the init or earlier migrations.
- localStorage keys: `examlite_gemini_api_key_v1` (existing), `examlite_onboarding_dismissed_v1` (new).
- No payment integration, no prices. The plans dialog shows a "Liên hệ" button only.
- UI text and comments stay in Vietnamese. Commit only when the user asks.
- No new third-party libraries. See Appendix A of the design (library and OCR review).

## Review Focus

- Concurrent exam creation at the limit: several saves in flight must not push a teacher past 3 exams. Pinned by Task 1, test 1c.
- Editing an existing exam while over the limit must still succeed. Pinned by Task 1, test 1d.
- Deleting an exam frees a slot for a new one. Pinned by Task 1, test 1e.
- A student or anonymous session calling `my_plan()` must get an error, not a fake plan. Pinned by Task 1, test 1f.
- The 7-day boundary: a trial started exactly 7 days ago is over. Pinned by Task 1, test 1b.

---

### Task 1: Database migration and quota enforcement

**Files:**
- Create: `supabase/migrations/20260104000000_trial_quota.sql`
- Modify: `tests/integration.mjs` (append checks after the existing "revert" block, inside `main()`)

**Interfaces:**
- Consumes: `save_exam(p_exam jsonb) returns uuid` as defined in `20260103000000_result_visibility.sql` (copy its body verbatim, then add the quota check).
- Produces:
  - Column `teachers.trial_started_at timestamptz not null default now()`. Existing rows get the migration time.
  - `my_plan() returns jsonb`, security definer, `grant execute ... to authenticated`. Returns `{"in_trial": boolean, "trial_ends_at": timestamptz, "exam_count": int, "exam_limit": 3}`. Raises `not_teacher` when `auth.uid()` has no row in `teachers`.
  - `save_exam` raises `exam_quota_reached` for a new exam (`p_exam` has no `id`) when the trial is over and the teacher already has 3 or more exams.

- [ ] **Step 1: Write the failing integration checks**

Append these checks in `tests/integration.mjs` after the `save_exam revert` line. Use the existing `tA` (teacher A), `s1`, `admin` (service role) and `buildExam` helpers. Use a fresh teacher `tQ` for the quota cases so teacher A's data is untouched.

```js
// 1. Hạn mức gói miễn phí (teacher mới, tạo đề mới)
const tQ = mk();
must(await tQ.auth.signUp({ email: 'tq' + stamp + '@example.test', password: PW }), 'signup Q');
const uidQ = (await tQ.auth.getUser()).data.user.id;
const planQ0 = must(await tQ.rpc('my_plan'), 'my_plan Q0');
check('1a. giáo viên mới đang dùng thử, 0/3 đề', planQ0.in_trial === true && planQ0.exam_count === 0 && planQ0.exam_limit === 3, JSON.stringify(planQ0));
// 1b. hết dùng thử: lùi mốc 8 ngày (service role)
await admin.from('teachers').update({ trial_started_at: new Date(Date.now() - 8 * 86400_000).toISOString() }).eq('id', uidQ);
const planQ1 = must(await tQ.rpc('my_plan'), 'my_plan Q1');
check('1b. hết dùng thử sau 8 ngày', planQ1.in_trial === false, JSON.stringify(planQ1));
```

For the free-tier cases (1c–1f), use a second fresh teacher `tR` created the same way, with its trial set to 8 days ago through `admin`. Use a second fresh teacher `tR` for the race case, because `tQ` has no exams yet (the trial check uses `tQ`, not `tR`). Write 4 concurrent creates at trial-over with 0 exams, expect exactly 3 fulfilled and the rest rejected with `exam_quota_reached`. Write these checks:

- 1c: four concurrent creates by `tR` after its trial was set to 8 days ago: exactly 3 succeed, the other rejected with `exam_quota_reached`.
- 1d: `save_exam` with the `id` of one of `tR`'s existing exams, while `tR` is at 3 exams and out of trial, succeeds.
- 1e: `delete` one of `tR`'s exams through `tR`'s client, then a new create succeeds.
- 1f: `s1` (anonymous student) calling `my_plan` fails with `not_teacher`.

- [ ] **Step 2: Run the integration tests to verify the new checks fail**

Run: `npx supabase db reset && npm test`
Expected: the new checks fail, because `my_plan` and the column do not exist yet. The 43-plus existing checks still pass.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20260104000000_trial_quota.sql` with:

1. `alter table public.teachers add column trial_started_at timestamptz not null default now();`
2. `save_exam`: copy the body from `20260103000000_result_visibility.sql` unchanged, and add this block right after the `title_required` check, before the insert/update branch:

```sql
if v_id is null and not public._teacher_in_trial(auth.uid()) and (
  select count(*) from public.exams where teacher_id = auth.uid()
) >= 3 then
  raise exception 'exam_quota_reached';
end if;
```

   Serialize concurrent saves by the same teacher: call `perform pg_advisory_xact_lock(hashtext(auth.uid()::text));` before that block. This is what makes test 1c hold.
3. `_teacher_in_trial(uid uuid) returns boolean`: `select t.trial_started_at + interval '7 days' > now() from public.teachers t where t.id = uid`, returning `false` when no row exists. Keep it `stable` and `security definer` with `set search_path = public, pg_temp`, and revoke execute from `public, anon, authenticated`.
4. `my_plan()`: raises `not_teacher` when no teachers row exists; otherwise returns the four fields. `exam_limit` is the literal `3`.
5. `grant execute on function public.my_plan() to authenticated;`

- [ ] **Step 4: Run the integration tests to verify they pass**

Run: `npx supabase db reset && npm test`
Expected: all checks pass, including 1a–1f.

- [ ] **Step 5: Verify the migration on the hosted project**

The user runs the migration in the Supabase SQL Editor (hosted project `hdbywrdzpnklqdqknant`). Do this before the frontend that calls `my_plan` is deployed. Confirm with the anon key: `GET /rest/v1/rpc/my_plan` returns 401 or 403 without a session, not 404.

---

### Task 2: Store wrappers and error message

**Files:**
- Modify: `public/js/store.js`

**Interfaces:**
- Consumes: `my_plan()` from Task 1; `teacher()` client helper and `unwrap()` already in `store.js`.
- Produces:
  - `export async function getMyPlan() -> { inTrial: boolean, trialEndsAt: string, examCount: number, examLimit: number }`. Maps the snake_case RPC fields to camelCase and throws through `unwrap`.
  - An `ERROR_MESSAGES` entry for `exam_quota_reached`: `'Bạn đã dùng hết 3 đề của gói miễn phí. Hãy xóa bớt đề cũ hoặc bấm "Gói & giá" để nâng cấp.'`. Check the existing shape of `ERROR_MESSAGES` first and follow it.

- [ ] **Step 1: Read the existing wrappers**

Run: `grep -n "ERROR_MESSAGES\|function unwrap\|function teacher" public/js/store.js`
Expected: the entry shape and the `teacher()` helper. Follow the same pattern.

- [ ] **Step 2: Add the wrapper and the error entry**

Add `getMyPlan` next to `listExams`. Add the `exam_quota_reached` entry to `ERROR_MESSAGES`, so `friendlyError` maps it by substring like the others.

- [ ] **Step 3: Syntax check**

Run: copy `public/js/store.js` to `scratchpad/nodechk/store.mjs` and run `node --check` on it.
Expected: exit code 0.

---

### Task 3: Teacher dashboard onboarding, plan bar and plans dialog

**Files:**
- Modify: `public/js/admin-view.js` (`renderAdminDashboard` and new helpers near it)
- Modify: `public/css/styles.css` (only if the new elements need a class that does not exist; prefer inline styles that match the dashboard)

**Interfaces:**
- Consumes: `getMyPlan()` from Task 2; `exams` and `classes` already loaded by `renderAdminDashboard`; the `GEMINI_KEY_STORAGE` constant.
- Produces (all in `admin-view.js`, not exported):
  - `renderPlanBar(plan)` returns an HTML string: "Dùng thử còn N ngày" when `inTrial`, otherwise "Gói miễn phí: X/3 đề".
  - `renderOnboardingCard({ hasKey, hasClass, hasExam, dismissed })` returns an HTML string with three steps and a dismiss button. When `dismissed` is true, it returns a small "Hiện lại hướng dẫn" button instead.
  - `openPlansDialog()` opens a `<dialog>` with the two plans: Miễn phí (3 đề, dùng thử 7 ngày) and Nâng cấp (listed benefits, a "Liên hệ" button, no price).
  - Storage key `examlite_onboarding_dismissed_v1`: `'1'` means dismissed.

- [ ] **Step 1: Write the browser check first**

Create `scratchpad/smoke/check-onboarding-ui.mjs` (based on `check-visibility-ui.mjs`). It must log in as a new teacher on the local-config copy at port 8091 and assert:
- the onboarding card shows 3 steps, all unchecked, and the plan bar shows "Dùng thử còn 7 ngày" (or 6 if the clock has advanced);
- after saving a Gemini key in the AI dialog, step 1 is checked;
- clicking dismiss hides the card and shows "Hiện lại hướng dẫn"; reloading keeps it hidden;
- "Gói & giá" opens the plans dialog with a "Liên hệ" button.

Run it before implementing. Expected: FAIL because the card does not exist yet.

- [ ] **Step 2: Implement the helpers and wire them into `renderAdminDashboard`**

Call `getMyPlan()` alongside `listExams()` and `listClasses()` in the existing `Promise.all`. Render the plan bar under the title, and the onboarding card at the top of the dashboard. Compute `hasKey` from `localStorage.getItem(GEMINI_KEY_STORAGE)`, `hasClass` from `classes.length > 0`, `hasExam` from `exams.length > 0`. Wire the dismiss button to set `examlite_onboarding_dismissed_v1` and re-render the card only. If the Gemini key is saved from the AI dialog, re-render the card so step 1 updates.

Also map a save error with code `exam_quota_reached` to the `friendlyError` text and open `openPlansDialog()` from the error toast's follow-up, or simply show the message with a link to the plans button in the dashboard. Pick one, keep it simple, and say which in the commit message.

- [ ] **Step 3: Run the browser check to verify it passes**

Run the script from Step 1 against the local-config copy (rebuilt with `cp -R public` and the local `config.js`, served on port 8091, stopped afterwards).
Expected: all assertions pass. Console errors may include the favicon 404 only.

- [ ] **Step 4: Syntax check**

Copy `admin-view.js` to `scratchpad/nodechk/admin-view.mjs` and run `node --check`.
Expected: exit code 0.

- [ ] **Step 5: Document the plan limits**

Add a short section "Gói và giới hạn" to `README.md` with the 7-day trial, the 3-exam free tier, and the note that payment is not implemented yet.

---

## Final verification (after Task 3)

- [ ] `npx supabase db reset && npm test` passes (all checks including 1a–1f).
- [ ] The browser check from Task 3 passes against the local copy.
- [ ] `git status` shows only the files listed above (plus the spec and this plan). Nothing committed until the user asks.
