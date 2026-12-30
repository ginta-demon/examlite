// Luật cảnh báo cho số liệu từng câu (RPC item_analysis). Chỉ gợi ý xem lại, không đổi đáp án.
const MIN_STUDENTS_KEY = 10;
const MIN_STUDENTS_DISCRIMINATION = 20;
const WEAKEST_COUNT = 3;

export const percent = (rate) => Math.round(rate * 100);

function wrongKeyWarnings(q) {
  if (q.students < MIN_STUDENTS_KEY) return [];
  if (q.type === 'multiple_choice') {
    const keyCount = q.choices[q.key]?.upper ?? 0;
    const [letter, count] = ['A', 'B', 'C', 'D']
      .filter((l) => l !== q.key)
      .map((l) => [l, q.choices[l].upper])
      .sort((a, b) => b[1] - a[1])[0];
    return count > keyCount
      ? [['key_mc', `Nghi sai đáp án: nhóm điểm cao chọn ${letter} (${count}/${q.upper_size}), đáp án đang là ${q.key}.`]]
      : [];
  }
  if (q.type === 'true_false') {
    return q.items
      .filter((item) => item.opposite_upper > q.upper_size / 2)
      .map((item) => ['key_tf', `Nghi sai đáp án ý ${item.key}: ${item.opposite_upper}/${q.upper_size} em nhóm điểm cao chọn ngược đáp án.`]);
  }
  const top = q.wrong?.[0];
  return top && top.count >= 2 && top.count > q.correct
    ? [['key_short', `${top.count} học sinh cùng trả lời "${top.answer}", đáp án "${q.key}" chỉ ${q.correct} em đúng.`]]
    : [];
}

function discriminationWarnings(q) {
  if (q.students < MIN_STUDENTS_DISCRIMINATION || q.upper_rate === null || q.lower_rate === null) return [];
  return q.lower_rate > q.upper_rate
    ? [['discrimination', `Câu phân biệt kém: nhóm điểm thấp làm đúng ${percent(q.lower_rate)}%, nhóm điểm cao chỉ ${percent(q.upper_rate)}%.`]]
    : [];
}

export function analyzeItems(data) {
  const questions = [...data.questions].sort((a, b) => a.position - b.position);
  return {
    warnings: questions.flatMap((q) => [...wrongKeyWarnings(q), ...discriminationWarnings(q)]
      .map(([kind, message]) => ({ questionId: q.question_id, position: q.position, kind, message }))),
    weakest: questions
      .filter((q) => q.rate !== null)
      .sort((a, b) => a.rate - b.rate || a.position - b.position)
      .slice(0, WEAKEST_COUNT)
      .map((q) => ({ questionId: q.question_id, position: q.position, rate: q.rate })),
  };
}
