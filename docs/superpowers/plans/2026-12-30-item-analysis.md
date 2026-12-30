# Phân tích câu hỏi sau khi nộp bài: kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trên tab Bài nộp, giáo viên thấy câu nghi sai đáp án, câu cả lớp làm yếu nhất và số đếm từng phương án.

**Architecture:** RPC `item_analysis` gộp số liệu, chấm đúng/sai bằng `_grade_attempt_payload` sẵn có. Luật cảnh báo và HTML là hai module JS thuần, `admin-view.js` chỉ nối dây.

**Tech Stack:** Postgres (Supabase), ES modules không build, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-30-item-analysis-design.md`

## Global Constraints

- Chữ trên giao diện bằng tiếng Việt; không thêm thư viện; CSP cấm eval và handler inline.
- Không sửa migration đã chạy; thêm file `supabase/migrations/20260110000000_item_analysis.sql`.
- RPC mới: `revoke execute ... from public, anon, authenticated` rồi `grant ... to authenticated`.
- Mỗi học sinh chỉ tính lượt nộp đầu tiên; bỏ câu tự luận.
- Nhóm cao/thấp: `ceil(students * 0.27)` học sinh theo `score / max_score`, hòa thì theo `student_id`.
- Ngưỡng: nghi sai đáp án cần 10 học sinh, phân biệt kém cần 20. Không tự đổi đáp án.
- Local: `npx supabase migration up`. Hosted: người dùng tự chạy SQL **trước khi merge**.
- Không push/mở PR/merge khi chưa được hỏi; không stage `.gitignore`, `.firebase/`, `CLAUDE.md`.
- Commit kết thúc bằng `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Câu trả lời ngắn học sinh gõ có HTML (`<img onerror>`) phải hiện thành chữ. (Task 3)
2. Câu được thêm sau khi đã có bài nộp: không bị tính là cả lớp bỏ trống. (Task 1)
3. Hosted chưa chạy migration: phần phân tích báo lỗi, phần còn lại của tab vẫn dùng được. (Task 3)
4. Bấm "Mở câu này" khi đang có đề soạn dở chưa lưu: phải hỏi trước khi bỏ. (Task 3)
5. Đúng/Sai bỏ trống một số ý: ý bỏ trống không tính là "chọn ngược đáp án". (Task 1)

---

### Task 1: RPC `item_analysis`

**Files:**
- Create: `supabase/migrations/20260110000000_item_analysis.sql`
- Modify: `public/js/store.js` (cạnh `getExamStats`), `tests/integration.mjs` (khối mới trước phần dọn dẹp)

**Interfaces:**
- Produces: `getItemAnalysis(examId: string, classId: string | null): Promise<ItemData>` gọi RPC `item_analysis(p_exam_id uuid, p_class_id uuid default null) returns jsonb`.

```
ItemData = { students, questions: [{
  question_id, position, type, students, rate, upper_rate, lower_rate, upper_size, key,
  choices: { A|B|C|D|blank: { all, upper } },          // multiple_choice
  items:   [{ key, answer, opposite, opposite_upper }], // true_false
  correct, wrong: [{ answer, count }]                   // short_answer, 3 nhóm đông nhất
}] }
```

- `students` của một câu chỉ gồm người có câu đó trong `question_order` (mảng rỗng thì tính hết). `rate` = tổng earned / tổng max, `null` khi không có ai.
- Câu sai của trả lời ngắn gộp theo `lower`, bỏ khoảng trắng, đổi `.` thành `,`; không tính câu bỏ trống.
- `security definer`, `set search_path = public, pg_temp`, `owns_exam` sai thì `raise exception 'not_found'`.

- [ ] **Step 1: Viết test tích hợp.** Giáo viên mới, lớp A và B, đề đảo đáp án: Q1 trắc nghiệm (đáp án B), Q2 Đúng/Sai (a,c đúng; b,d sai), Q3 trả lời ngắn `1/3`, Q4 tự luận 2 điểm; các câu còn lại 1 điểm, `maxAttempts: 2`.

| Học sinh | Lớp | Q1 | Q2 | Q3 |
|---|---|---|---|---|
| S1 | A | B | đúng cả 4 | `1/3` |
| S2 | A | C | a sai, b c d đúng | `0,5` |
| S3 | A | C | chỉ trả lời a (đúng) | `0.5` |
| S4 | B | trống | trống | trống |

S1 làm lượt 2 chọn A ở Q1. S5 (lớp A) bắt đầu nhưng không nộp. Đáp án học sinh gửi là chữ cái gốc.

```js
check('phân tích: chỉ lượt đầu, bỏ bài chưa nộp', d.students === 4);
check('phân tích: bỏ câu tự luận', d.questions.length === 3);
check('phân tích: đếm phương án gốc', JSON.stringify(q1.choices) === JSON.stringify({ A:{all:0,upper:0}, B:{all:1,upper:1}, C:{all:2,upper:1}, D:{all:0,upper:0}, blank:{all:1,upper:0} }));
check('phân tích: tỉ lệ và nhóm cao/thấp', q1.rate === 0.25 && q1.upper_rate === 0.5 && q1.lower_rate === 0 && q2.rate === 0.4 && q2.upper_size === 2);
check('phân tích: ý bỏ trống không tính là chọn ngược', q2.items[0].opposite === 1 && q2.items[1].opposite === 0);
check('phân tích: gộp 0,5 và 0.5', q3.correct === 1 && q3.wrong.length === 1 && q3.wrong[0].count === 2);
check('phân tích: lọc lớp', classA.students === 3 && classB.students === 1);
check('phân tích: câu thêm sau không tính người chưa thấy', added.students === 0 && added.rate === null);
await expectError('giáo viên khác không xem được', tB.rpc('item_analysis', { p_exam_id: examI }), 'not_found');
await expectError('học sinh không xem được', s1.rpc('item_analysis', { p_exam_id: examI }), 'not_found');
await expectError('chưa đăng nhập không gọi được', mk().rpc('item_analysis', { p_exam_id: examI }), 'permission denied');
```

(`added` là câu trắc nghiệm thứ tư thêm bằng `save_exam`, giữ nguyên id các câu cũ, sau khi S1–S4 đã nộp.)

- [ ] **Step 2:** `npm test`: các check mới FAIL vì chưa có hàm.
- [ ] **Step 3:** Viết migration và `getItemAnalysis`.
- [ ] **Step 4:** `npx supabase migration up && npm test`: 0 failed.
- [ ] **Step 5:** Commit `Add item_analysis RPC for per-question submission statistics` (kèm spec và plan này).

### Task 2: Luật cảnh báo

**Files:**
- Create: `public/js/item-analysis.js`
- Test: `tests/unit.mjs`

**Interfaces:**
- Consumes: `ItemData` (Task 1).
- Produces: `analyzeItems(data: ItemData): { warnings: [{ questionId, position, kind, message }], weakest: [{ questionId, position, rate }] }`, `kind` ∈ `key_mc | key_tf | key_short | discrimination`.

| kind | Điều kiện (theo `students` của câu) | message |
|---|---|---|
| `key_mc` | ≥10, có X≠key với `choices[X].upper > choices[key].upper` (lấy X đông nhất) | `Nghi sai đáp án: nhóm điểm cao chọn {X} ({n}/{upper_size}), đáp án đang là {key}.` |
| `key_tf` | ≥10, `opposite_upper > upper_size / 2` (mỗi ý một cảnh báo) | `Nghi sai đáp án ý {k}: {n}/{upper_size} em nhóm điểm cao chọn ngược đáp án.` |
| `key_short` | ≥10, `wrong[0].count > correct` và `wrong[0].count >= 2` | `{count} học sinh cùng trả lời "{answer}", đáp án "{key}" chỉ {correct} em đúng.` |
| `discrimination` | ≥20, `lower_rate > upper_rate` | `Câu phân biệt kém: nhóm điểm thấp làm đúng {low}%, nhóm điểm cao chỉ {up}%.` |

`warnings` xếp theo `position`. `weakest`: tối đa 3 câu có `rate` thấp nhất, hòa thì theo `position`, bỏ câu `rate === null`.

- [ ] **Step 1:** Test cho từng `kind`, mỗi cái ở cả hai phía ngưỡng: 9/10 học sinh (19/20 với `discrimination`), bằng nhau thì không cảnh báo, `wrong[0].count === 1` không cảnh báo; đúng nguyên văn `message`; `weakest` đúng thứ tự.
- [ ] **Step 2:** `npm run test:unit`: FAIL vì chưa có module.
- [ ] **Step 3:** Viết `analyzeItems`.
- [ ] **Step 4:** `npm run test:unit`: PASS.
- [ ] **Step 5:** Commit `Flag suspected wrong keys and weak questions`.

### Task 3: Hiển thị trên tab Bài nộp

**Files:**
- Create: `public/js/item-analysis-view.js`
- Modify: `public/js/admin-view.js` (`renderSubmissionsTab`, listener `beforeunload`)
- Test: `tests/unit.mjs`

**Interfaces:**
- Consumes: `analyzeItems`, `getItemAnalysis`, `listAssignments(examId)` (`class_id`, `classes.name`), `escapeHtml`.
- Produces: `itemAnalysisHtml(data: ItemData, { classes: [{id, name}], classId: string }): string`; nút `[data-open-question="<questionId>"]`; `<select id="item-class">` khi có hơn 1 lớp.

Chữ trên giao diện: `Phân tích câu hỏi`; `Tính trên {n} học sinh, mỗi em lượt nộp đầu tiên.`; `Cần xem lại ({k})`; `Câu cả lớp làm yếu nhất: 37 (12%), …`; `Mở câu này`; `Chi tiết từng câu` (`<details>`); `Chưa có học sinh nào nộp bài.`
Dòng chi tiết: `Câu 12 · đúng 31% · A 4 · B 18 · C ✓ 9 · D 2 · bỏ trống 1`; Đúng/Sai: `ý a: 3 em ngược`; trả lời ngắn: `3 em đúng · "0,5" 14`.

- [ ] **Step 1:** Test `itemAnalysisHtml`: câu sai `<img src=x onerror=alert(1)>` không sinh thẻ `<img`; `students: 0` ra câu "Chưa có học sinh nào nộp bài."; phương án đúng có `✓`.
- [ ] **Step 2:** `npm run test:unit`: FAIL.
- [ ] **Step 3:** Viết module và nối vào `renderSubmissionsTab`: khung `#item-box` đứng trước `#stats-box`; tải riêng (lỗi chỉ hiện trong khung: `Chưa tải được phân tích câu hỏi: …`); tải lại trong `refresh()`; phản hồi cũ đến sau thì bỏ. "Mở câu này": tách `hasUnsavedDraft()` từ listener `beforeunload`, hỏi `Đề đang soạn có thay đổi chưa lưu. Bỏ thay đổi và mở câu này?`, đặt `checkOnlyIssues = false`, mở editor rồi cuộn tới thẻ có đúng `questionId`.
- [ ] **Step 4:** `npm test`: 0 failed.
- [ ] **Step 5:** Kiểm tra trên trình duyệt (kịch bản ngoài repo, 10 học sinh, khóa sai cố ý): cảnh báo hiện; "Mở câu này" tới đúng câu; sửa đáp án và lưu thì cảnh báo biến mất; chấm tự luận xong phần phân tích tải lại; chặn RPC `item_analysis` thì danh sách bài nộp và nút xuất vẫn chạy; đề soạn dở thì có hỏi; khung nhìn 390px không tràn ngang.
- [ ] **Step 6:** Commit `Show item analysis on the submissions tab`.
