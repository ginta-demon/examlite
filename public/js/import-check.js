// Kiểm tra cấu trúc câu hỏi sau khi import. Chỉ dựa trên luật, không gọi API.
// Mục tiêu: bắt các lỗi thường gặp (thiếu câu, thiếu đáp án/phương án, công thức hỏng, thiếu hình)
// để giáo viên biết câu nào cần đối chiếu với file gốc.

const PLACEHOLDER_RE = /không đọc được tự động/;
const TOKEN_LEAK_RE = /@@[A-Z_]+|@@PDF_PAGE/;
const FIGURE_RE = /(hình\s+(bên|dưới|vẽ|sau)|như hình|bảng biến thiên|biểu đồ)/i;

export const CHECK_LEVEL_LABEL = { ok: 'Đạt', warn: 'Cảnh báo', error: 'Lỗi' };
export const CHECK_LEVEL_COLOR = { ok: '#16a34a', warn: '#d97706', error: '#dc2626' };

function countUnescapedDollar(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i - 1] !== '\\') n++;
  }
  return n;
}

function hasUnbalancedMath(text) {
  return countUnescapedDollar(String(text || '')) % 2 === 1;
}

function issue(level, code, message) {
  return { level, code, message };
}

/** Kiểm tra một câu. Trả về danh sách vấn đề (có thể rỗng). */
export function checkQuestion(q) {
  const issues = [];
  const text = String(q.text || q.questionText || '');
  const options = Array.isArray(q.options) ? q.options.map((o) => String(o || '')) : [];
  const explanation = String(q.explanation || '');
  const answer = String(q.correctAnswer || '').trim();
  const type = q.type || 'multiple_choice';

  if (!text.trim() || PLACEHOLDER_RE.test(text)) {
    issues.push(issue('error', 'text_missing', 'Đề bài trống hoặc không đọc được, cần nhập lại.'));
  } else if (text.trim().length < 12) {
    issues.push(issue('warn', 'text_short', 'Đề bài rất ngắn, có thể bị cắt mất nội dung.'));
  }

  if (TOKEN_LEAK_RE.test(text + ' ' + options.join(' ') + ' ' + explanation)) {
    issues.push(issue('error', 'token_leak', 'Còn ký tự kỹ thuật (@@…) trong nội dung.'));
  }

  if (type === 'multiple_choice') {
    const filled = options.filter((o) => o.trim());
    if (options.length !== 4 || filled.length !== 4) {
      issues.push(issue('error', 'mc_options', 'Thiếu phương án: trắc nghiệm cần đủ 4 phương án A–D.'));
    }
    const distinct = new Set(filled.map((o) => o.trim()));
    if (filled.length === 4 && distinct.size < 4) {
      issues.push(issue('warn', 'mc_duplicate', 'Có hai phương án giống nhau.'));
    }
    if (!/^[A-D]$/i.test(answer)) {
      issues.push(issue('error', 'mc_answer', 'Chưa có đáp án đúng (A–D).'));
    }
  } else if (type === 'short_answer') {
    if (!answer) {
      issues.push(issue('error', 'short_answer_missing', 'Chưa có đáp án cho câu điền đáp án.'));
    }
  } else if (type === 'true_false') {
    if (!Array.isArray(q.subItems) || q.subItems.length !== 4) {
      issues.push(issue('error', 'tf_items', 'Đúng/Sai cần đủ 4 ý a–d.'));
    }
  }

  const mathTexts = [text, ...options, explanation];
  if (mathTexts.some(hasUnbalancedMath)) {
    issues.push(issue('warn', 'math_dollar', 'Công thức có thể sai: số dấu $ không cân.'));
  }

  // Hình vector trong Word không trích xuất được thành ảnh: nhắc giáo viên bổ sung
  if (q.vectorFigure && !q.imageUrl) {
    issues.push(issue('warn', 'figure_vector', 'Câu có hình vẽ dạng vector trong Word, chưa tự trích xuất được. Hãy tải ảnh hoặc cắt từ PDF.'));
  }

  if (FIGURE_RE.test(text) && !q.imageUrl) {
    issues.push(issue('warn', 'figure_missing', 'Đề nhắc tới hình/đồ thị nhưng chưa có ảnh.'));
  }

  return issues;
}

/** Số thứ tự (từ 1) của các câu trắc nghiệm chưa có đáp án A–D. */
export function missingAnswerNumbers(questions) {
  return questions.flatMap((q, index) => (checkQuestion(q).some((i) => i.code === 'mc_answer') ? [index + 1] : []));
}

function levelOf(issues) {
  if (issues.some((i) => i.level === 'error')) return 'error';
  if (issues.some((i) => i.level === 'warn')) return 'warn';
  return 'ok';
}

/**
 * Kiểm tra toàn bộ đề.
 * @param {Array} questions danh sách câu hỏi (dạng draft)
 * @param {{expectedCount?: number|null}} options số câu ghi trong đề (nếu biết)
 */
export function checkImportedQuestions(questions, options = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const items = list.map((q, index) => {
    const issues = checkQuestion(q);
    return { index, number: q.number ?? index + 1, level: levelOf(issues), issues };
  });

  const globalIssues = [];
  const numbers = list.map((q) => q.number).filter((n) => Number.isInteger(n));
  const seen = new Map();
  numbers.forEach((n) => seen.set(n, (seen.get(n) || 0) + 1));
  const duplicates = [...seen.entries()].filter(([, c]) => c > 1).map(([n]) => n);
  if (duplicates.length) {
    globalIssues.push(issue('error', 'duplicate_number', `Trùng số câu: ${duplicates.join(', ')}.`));
  }

  let missingNumbers = [];
  if (numbers.length) {
    const max = Math.max(...numbers);
    for (let n = 1; n <= max; n++) if (!seen.has(n)) missingNumbers.push(n);
    if (missingNumbers.length) {
      globalIssues.push(issue('error', 'missing_numbers', `Thiếu câu: ${missingNumbers.join(', ')}.`));
    }
  }

  const expected = Number(options.expectedCount) || null;
  if (expected && expected !== list.length) {
    globalIssues.push(issue('error', 'count_mismatch', `Đề ghi ${expected} câu nhưng hiện có ${list.length} câu.`));
  }

  const summary = {
    total: list.length,
    ok: items.filter((i) => i.level === 'ok').length,
    warn: items.filter((i) => i.level === 'warn').length,
    error: items.filter((i) => i.level === 'error').length,
    missingNumbers,
    expectedCount: expected,
    globalIssues
  };
  return { items, summary };
}
