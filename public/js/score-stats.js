// Phổ điểm và xếp hạng theo lượt làm tốt nhất của mỗi học sinh, quy về thang 10.
// Module thuần (không phụ thuộc DOM) để kiểm thử bằng Node.

const round2 = (n) => Math.round(n * 100) / 100;
const classOf = (a) => a.exam_assignments?.classes?.name || '';

export function classNamesOf(attempts) {
  return [...new Set(attempts.map(classOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
}

export function summarizeScores(attempts, { className = '' } = {}) {
  const best = new Map();
  for (const a of attempts) {
    const max = Number(a.max_score);
    if (!a.submitted_at || !(max > 0)) continue;
    if (className && classOf(a) !== className) continue;
    // Kèm họ tên: nhiều học sinh có thể dùng chung một máy (chung phiên ẩn danh)
    const key = JSON.stringify([a.student_id || a.student_info || '', a.student_name || '', classOf(a)]);
    const score10 = round2((Number(a.score) || 0) / max * 10);
    const current = best.get(key);
    if (!current) {
      best.set(key, { name: a.student_name || '', info: a.student_info || '', className: classOf(a), score10, attempts: 1 });
    } else {
      current.attempts += 1;
      current.score10 = Math.max(current.score10, score10);
    }
  }

  const ranking = [...best.values()].sort((x, y) => y.score10 - x.score10 || x.name.localeCompare(y.name, 'vi'));
  ranking.forEach((r, i) => {
    r.rank = i && r.score10 === ranking[i - 1].score10 ? ranking[i - 1].rank : i + 1;
  });

  const scores = ranking.map((r) => r.score10).sort((a, b) => a - b);
  const n = scores.length;
  const histogram = Array(10).fill(0);
  for (const s of scores) histogram[Math.min(9, Math.max(0, Math.floor(s)))] += 1;
  const mid = Math.floor(n / 2);

  return {
    count: n,
    mean: n ? round2(scores.reduce((t, s) => t + s, 0) / n) : null,
    median: n ? (n % 2 ? scores[mid] : round2((scores[mid - 1] + scores[mid]) / 2)) : null,
    max: n ? scores[n - 1] : null,
    min: n ? scores[0] : null,
    passRate: n ? Math.round(scores.filter((s) => s >= 5).length / n * 100) : null,
    histogram,
    ranking,
  };
}
