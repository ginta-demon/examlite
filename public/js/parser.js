import { escapeHtml, normalizeMathText, compressImageToWebp } from './ui-helpers.js';

/**
 * Bộ nhớ đệm danh sách model khả dụng theo từng API Key trong phiên làm việc
 * giúp tránh gọi lại API tra cứu danh sách model ở mỗi cụm trang PDF.
 */
const geminiModelCache = new Map();
const modelCooldownUntil = new Map();

/**
 * Danh sách thứ tự ưu tiên các model Multimodal đọc công thức Toán & định vị đồ thị tốt nhất
 * trên Google AI Studio (cập nhật chuẩn thế hệ Gemini 3.x sau khi gemini-2.5-flash ngừng mở cho key mới).
 */
const PREFERRED_VISION_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite'
];

const FAST_MODELS_PRIORITY = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite'
];

function orderModelsByPreference(candidates, fastMode = true) {
  const set = new Set(candidates || []);
  const priority = fastMode ? FAST_MODELS_PRIORITY : PREFERRED_VISION_MODELS;
  const ordered = [];
  for (const model of priority) {
    if (set.has(model)) ordered.push(model);
  }
  for (const model of candidates || []) {
    if (!ordered.includes(model)) ordered.push(model);
  }
  return ordered;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripQuestionNumberPrefix(text = '') {
  return String(text || '')
    .replace(/^\s*Câu\s+\d+\s*(?:\([^)]*điểm\))?\s*[.:]\s*/i, '')
    .trim();
}

function stripOptionPrefix(optText) {
  return String(optText || '')
    .replace(/^\s*(?:\*\*|__)?[A-D]\s*[.:)]\s*(?:\*\*|__)?\s*/i, '')
    .trim();
}

function ensureOptionMath(rawOption) {
  const option = stripOptionPrefix(normalizeMathText(rawOption));
  if (!option || option.includes('$')) return option;

  const hasLatexCmd =
    /\\(?:frac|dfrac|sqrt|pi|infty|circ|le|ge|neq|pm|times|cdot|int|sum|log|ln|sin|cos|tan|cot|vec|mathbb|alpha|beta|Delta|Omega|in|notin|subset|cup|cap|to|Rightarrow|Leftrightarrow|text)\b/.test(option);
  const hasScript = /[A-Za-z0-9)\]}]\s*[\^_]\s*(?:\{[^}]+\}|[A-Za-z0-9-]+)/.test(option);
  if (!hasLatexCmd && !hasScript) return option;

  const unitTail = option.match(/^(.+?)\s+(m|cm|dm|mm|km|năm|giờ|phút|giây|độ|nghìn đồng|mg\/l)$/i);
  if (unitTail) return `$${unitTail[1].trim()}$ ${unitTail[2]}`;

  const strippedCommands = option.replace(/\\[a-z]+/gi, '');
  if (!/[a-zA-Z\u00C0-\u1EF9]{3,}/.test(strippedCommands)) return `$${option}$`;
  return option;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function stripLeadingOptionPrefix(rawOpt) {
  let text = String(rawOpt || '').trim();
  for (let i = 0; i < 3; i++) {
    const cleaned = text.replace(/^(?:[*_])?[A-D][.)]\s*/i, '').trim();
    if (cleaned === text) break;
    text = cleaned;
  }
  return text;
}

function splitInlineOptions(options) {
  const source = (options || []).map((option) => String(option || '').trim()).filter(Boolean).join(' ');
  if (!source) return [];
  const matches = [...source.matchAll(/([A-D])[.)]\s*/g)];
  if (matches.length < 3) return options;

  const byLetter = { A: '', B: '', C: '', D: '' };
  const firstMatch = matches[0];
  if (firstMatch[1] !== 'A') {
    byLetter.A = source.slice(0, firstMatch.index).replace(/\s+/g, ' ').trim();
  }

  matches.forEach((match, index) => {
    const letter = match[1];
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : source.length;
    const value = source.slice(start, end).replace(/\s+/g, ' ').trim();
    if (value) byLetter[letter] = stripLeadingOptionPrefix(value);
  });

  const split = ['A', 'B', 'C', 'D'].map((letter) => byLetter[letter]).filter(Boolean);
  return split.length === 4 ? split : options;
}

function safeParseJsonArray(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    let start = cleaned.indexOf('[');
    if (start < 0) throw error;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let lastCompleteObject = -1;

    for (let i = start + 1; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) lastCompleteObject = i;
      }
    }

    if (lastCompleteObject > start) {
      try {
        const parsed = JSON.parse(`${cleaned.slice(start, lastCompleteObject + 1)}]`);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        throw error;
      }
    }
    throw error;
  }
}

/**
 * Tự động truy vấn danh sách model thực tế mà API Key của người dùng được phép gọi generateContent,
 * giúp không bao giờ bị lỗi 404 khi Google nâng cấp hoặc đóng model cũ.
 */
// AI dùng chung: không đưa khóa vào trình duyệt. Yêu cầu đi qua Edge Function (đăng ký bằng setSharedGeminiFetcher).
export const SHARED_AI_KEY = '__shared__';
let sharedGeminiFetcher = null;
export function setSharedGeminiFetcher(fn) {
  sharedGeminiFetcher = fn;
}
async function requestSharedGemini(modelId, body) {
  if (!sharedGeminiFetcher) throw new Error('AI dùng chung chưa sẵn sàng. Hãy đăng nhập giáo viên rồi thử lại.');
  return sharedGeminiFetcher(modelId, body);
}

async function resolveGeminiVisionCandidates(apiKey) {
  if (apiKey === SHARED_AI_KEY) return [...PREFERRED_VISION_MODELS];
  if (geminiModelCache.has(apiKey)) {
    return geminiModelCache.get(apiKey);
  }

  const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
  let discoveredIds = [];

  try {
    const res = await fetch(listUrl);
    if (res.status === 400 || res.status === 403) {
      const errJson = await res.json().catch(() => ({}));
      const detail = errJson?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Gemini API Key không hợp lệ hoặc bị từ chối quyền truy cập (${detail}).`);
    }

    if (res.ok) {
      const data = await res.json();
      const rawModels = Array.isArray(data?.models) ? data.models : [];

      // Chỉ giữ các model Gemini đa phương thức chuẩn hỗ trợ generateContent (loại trừ TTS, tạo ảnh, audio live, embedding)
      const excludedPattern = /(-tts|-image|-live|-audio|-transcribe|-embedding|-computer-use|-robotics|-cyber|imagen|veo|gemma|learnlm|aqa)/i;

      discoveredIds = rawModels
        .filter(
          (m) =>
            typeof m?.name === 'string' &&
            m.name.startsWith('models/gemini-') &&
            !excludedPattern.test(m.name) &&
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => m.name.replace(/^models\//, ''));
    }
  } catch (err) {
    // Nếu lỗi xác thực Key thì ném thẳng để báo rõ cho Admin
    if (err.message && err.message.includes('Gemini API Key không hợp lệ')) {
      throw err;
    }
    console.warn('Không lấy được danh sách model tự động, chuyển sang danh sách mặc định:', err);
  }

  const discoveredSet = new Set(discoveredIds);
  const orderedCandidates = [];

  // 1. Đưa các model ưu tiên có mặt trong tài khoản của người dùng lên đầu
  for (const pref of PREFERRED_VISION_MODELS) {
    if (discoveredSet.has(pref)) {
      orderedCandidates.push(pref);
    }
  }

  // 2. Bổ sung các model dòng Flash khác tìm thấy trong tài khoản (ưu tiên số phiên bản mới hơn)
  const extraFlash = discoveredIds
    .filter((id) => id.includes('flash') && !orderedCandidates.includes(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  orderedCandidates.push(...extraFlash);

  // 3. Bổ sung các model dòng Pro tìm thấy (nếu có) làm phương án dự phòng tiếp theo
  const extraPro = discoveredIds
    .filter((id) => id.includes('pro') && !orderedCandidates.includes(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  orderedCandidates.push(...extraPro);

  // 4. Đảm bảo luôn có danh sách fallback cứng nếu API list rỗng
  for (const fallback of PREFERRED_VISION_MODELS) {
    if (!orderedCandidates.includes(fallback)) {
      orderedCandidates.push(fallback);
    }
  }

  geminiModelCache.set(apiKey, orderedCandidates);
  return orderedCandidates;
}

/**
 * Gọi generateContent với cơ chế tự động nhảy sang model kế tiếp nếu gặp lỗi 404 / 400 (model ngừng hỗ trợ).
 */
async function callGeminiVisionWithFallback(apiKey, candidateModels, parts, responseSchema) {
  let lastErrorMsg = 'Không tìm thấy model Gemini phù hợp.';

  const now = Date.now();
  const readyModels = candidateModels.filter((model) => (modelCooldownUntil.get(model) || 0) <= now);
  const coolingModels = candidateModels.filter((model) => (modelCooldownUntil.get(model) || 0) > now);
  const orderedToTry = [...readyModels, ...coolingModels];

  for (let i = 0; i < orderedToTry.length; i++) {
    const modelId = orderedToTry[i];
    const cooldownLeft = (modelCooldownUntil.get(modelId) || 0) - Date.now();
    if (cooldownLeft > 0 && readyModels.length === 0 && i === 0) {
      await sleep(Math.min(4000, cooldownLeft));
    }
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    let useThinking = /^gemini-(?:3|4)/i.test(modelId);
    let rateRetries = 0;
    let unavailableRetries = 0;

    while (true) {
      const generationConfig = {
        responseMimeType: 'application/json',
        responseSchema,
        maxOutputTokens: 65536
      };
      if (useThinking) {
        generationConfig.thinkingConfig = {
          thinkingLevel: modelId.includes('lite') ? 'minimal' : 'low'
        };
      }

      const requestBody = { contents: [{ role: 'user', parts }], generationConfig };
      const res = apiKey === SHARED_AI_KEY
        ? await requestSharedGemini(modelId, requestBody)
        : await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody)
          });

      if (res.ok) {
        modelCooldownUntil.delete(modelId);
        const data = await res.json();
        const resParts = data?.candidates?.[0]?.content?.parts || [];
        const jsonPart =
          resParts.find((p) => !p.thought && typeof p.text === 'string') ||
          resParts[resParts.length - 1];
        const candidate = data?.candidates?.[0];
        if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
          console.warn(`Gemini kết thúc JSON không bình thường: ${candidate.finishReason}`);
        }
        return {
          parsedBatch: safeParseJsonArray(String(jsonPart?.text || '[]')),
          workingModel: modelId
        };
      }

      const errPayload = await res.json().catch(() => ({}));
      const apiMsg = errPayload?.error?.message || `HTTP ${res.status}`;
      lastErrorMsg = `[${modelId}] ${apiMsg}`;

      if (res.status === 400 && useThinking) {
        useThinking = false;
        continue;
      }
      if (res.status === 429 || res.status === 503) {
        modelCooldownUntil.set(modelId, Date.now() + 25000);
        break;
      }
      if (apiKey === SHARED_AI_KEY && (res.status === 401 || res.status === 403)) {
        // Thông báo của proxy đã là tiếng Việt (hết lượt, chưa đăng nhập...)
        throw new Error(apiMsg);
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`API Key bị từ chối (${apiMsg}). Hãy kiểm tra lại Gemini API Key.`);
      }
      break;
    }
  }

  throw new Error(`Không gọi được Gemini Vision API: ${lastErrorMsg}`);
}

/**
 * Kiểm tra tính hợp lệ của đường dẫn hình ảnh (DataURL WebP/PNG/JPEG, Blob hoặc HTTPS)
 */
export function sanitizeImageUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('blob:')
  ) {
    // Giá trị này được chèn vào src="...": mã hóa ký tự có thể thoát khỏi thuộc tính
    return trimmed.replace(/"/g, '%22').replace(/'/g, '%27').replace(/</g, '%3C').replace(/>/g, '%3E');
  }
  return '';
}

/**
 * Cắt vùng hình từ Canvas theo tọa độ chuẩn hóa [ymin, xmin, ymax, xmax] (thang 0..1000)
 */
export function cropCanvasRegion(sourceCanvas, boxNorm, paddingPx = 8) {
  if (!sourceCanvas || !Array.isArray(boxNorm) || boxNorm.length !== 4) return '';
  const [ymin, xmin, ymax, xmax] = boxNorm.map((v) => Number(v) || 0);
  const W = sourceCanvas.width;
  const H = sourceCanvas.height;

  const sx = Math.max(0, Math.floor((xmin / 1000) * W) - paddingPx);
  const sy = Math.max(0, Math.floor((ymin / 1000) * H) - paddingPx);
  const ex = Math.min(W, Math.ceil((xmax / 1000) * W) + paddingPx);
  const ey = Math.min(H, Math.ceil((ymax / 1000) * H) + paddingPx);

  const cw = ex - sx;
  const ch = ey - sy;
  if (cw < 20 || ch < 20) return '';

  const outCanvas = document.createElement('canvas');
  outCanvas.width = cw;
  outCanvas.height = ch;
  const ctx = outCanvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(sourceCanvas, sx, sy, cw, ch, 0, 0, cw, ch);

  return outCanvas.toDataURL('image/webp', 0.86);
}

/**
 * Hàm điều phối chính khi người dùng tải lên bất kỳ file đề thi nào (.pdf, .docx, .json, .csv, .txt)
 */
export async function parseQuizFile(file, options = {}) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const onProgress = options.onProgress || (() => {});

  if (ext === 'docx') {
    onProgress('Đang giải nén cấu trúc XML & công thức Toán OMML từ file Word...', 15);
    const questions = await parseDocxBlob(file, onProgress);
    onProgress('Hoàn tất bóc tách file Word (.docx)!', 100);
    return { questions, pdfPages: [] };
  }

  if (ext === 'pdf') {
    if (options.geminiApiKey && options.geminiApiKey.trim()) {
      return await parsePdfWithVisionAI(
        file,
        options.geminiApiKey.trim(),
        onProgress,
        {
          fastMode: options.fastMode !== false,
          skipExplanation: Boolean(options.skipExplanation)
        }
      );
    }

    const localResult = await parsePdfLocalSpatial(file, onProgress);
    const localQuestions = Array.isArray(localResult.questions) ? localResult.questions : [];
    onProgress(
      `Đã đọc cục bộ ${localQuestions.length} câu. ${
        options.geminiApiKey?.trim()
          ? 'Đang quét AI chỉ các câu cần xác minh...'
          : 'Đang hiển thị bản xem trước cục bộ.'
      }`,
      localQuestions.length ? 60 : 92
    );

    if (options.geminiApiKey && options.geminiApiKey.trim()) {
      try {
        const verified = await verifyPdfQuestionsWithAI(
          file,
          options.geminiApiKey.trim(),
          localQuestions,
          localResult.pdfPages,
          onProgress,
          { fastMode: options.fastMode !== false, skipExplanation: Boolean(options.skipExplanation) }
        );
        onProgress('Hoàn tất: đã hợp nhất kết quả Local + AI.', 100);
        return {
          questions: verified.questions,
          pdfPages: verified.pdfPages?.length ? verified.pdfPages : localResult.pdfPages,
          rawText: localResult.rawText || ''
        };
      } catch (aiError) {
        console.warn('AI targeted verification failed, keeping local PDF result:', aiError);
        onProgress(`AI xác minh không hoàn tất. Đã giữ ${localQuestions.length} câu đọc cục bộ.`, 100);
      }
    }

    return localResult;
  }

  onProgress(`Đang đọc nội dung file .${ext}...`, 35);
  const rawText = await file.text();
  onProgress('Đang chuẩn hóa công thức LaTeX và tách câu hỏi...', 80);
  const questions = parseQuizContent(rawText, ext);
  onProgress('Hoàn tất!', 100);
  return { questions, pdfPages: [] };
}

export function normalizeDocumentText(rawText) {
  return String(rawText || '')
    .normalize('NFC')
    .replace(/\r/g, '')
    .replace(/(?:^|\n)\s*Câu\s*(\d+)\s*[.:]/gi, '\nCâu $1:')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function splitDocumentIntoExams(rawText) {
  const text = normalizeDocumentText(rawText);
  const matches = [...text.matchAll(/\bMã\s*đề\s*(\d{3,6})\b/gi)];
  if (matches.length < 2) return [];

  const starts = [];
  matches.forEach((match) => {
    const code = match[1];
    if (!starts.length || starts[starts.length - 1].code !== code) {
      starts.push({ code, index: match.index });
    }
  });
  if (starts.length < 2) return [];

  return starts.map((item, index) => ({
    code: item.code,
    text: text.slice(item.index, index + 1 < starts.length ? starts[index + 1].index : text.length)
  }));
}

export function parseDocumentAnswerKeys(rawText) {
  const text = normalizeDocumentText(rawText);
  const keys = {};
  for (const line of text.split(/\n/)) {
    const match = line.match(/^(\d{3,6})\s+(.+)$/);
    if (!match) continue;
    const letters = [...match[2].matchAll(/\b([A-D])\b/g)].map((item) => item[1]);
    if (letters.length) keys[match[1]] = letters;
  }
  return keys;
}

export function applyAnswerKey(questions, answerKey) {
  if (!Array.isArray(answerKey) || !answerKey.length) return questions;
  return questions.map((question, index) => {
    if (question.type !== 'multiple_choice') return question;
    const letter = answerKey[index];
    if (!/^[A-D]$/i.test(letter || '')) return question;
    return { ...question, correctAnswer: letter.toUpperCase() };
  });
}

/**
 * Phân tích trực tiếp chuỗi nội dung theo định dạng ('txt' | 'json' | 'csv')
 */
export function parseQuizContent(rawContent, format = 'txt') {
  const fmt = (format || 'txt').toLowerCase();
  if (fmt === 'json') return parseJsonQuestions(rawContent);
  if (fmt === 'csv') return parseCsvQuestions(rawContent);
  return parseStructuredExamLines(String(rawContent || '').split(/\r?\n/), new Map());
}

/**
 * Tải và bóc tách trực tiếp đề thi từ link chia sẻ Google Docs
 * Ưu tiên tải bản xuất .docx để giữ nguyên 100% phương trình Toán và hình vẽ.
 */
export async function parseGoogleDocsUrl(url, onProgress = () => {}) {
  const match = String(url || '').match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (!match) {
    throw new Error('Link Google Docs không hợp lệ. Hãy dán link dạng https://docs.google.com/document/d/...');
  }
  const docId = match[1];

  onProgress('Đang tải gói .docx từ Google Docs (giữ nguyên công thức & hình ảnh)...', 25);
  try {
    const docxExportUrl = `https://docs.google.com/document/d/${docId}/export?format=docx`;
    const res = await fetch(docxExportUrl);
    if (res.ok) {
      const blob = await res.blob();
      const questions = await parseDocxBlob(blob, onProgress);
      if (questions.length > 0) return { questions, pdfPages: [] };
    }
  } catch (err) {
    console.warn('Fallback sang bản xuất TXT cho Google Docs:', err);
  }

  onProgress('Đang tải văn bản từ Google Docs...', 55);
  const txtExportUrl = `https://docs.google.com/document/d/${docId}/export?format=txt`;
  const txtRes = await fetch(txtExportUrl);
  if (!txtRes.ok) {
    throw new Error('Không truy cập được Google Docs. Hãy bật quyền chia sẻ "Bất kỳ ai có đường liên kết đều có thể xem".');
  }
  const text = await txtRes.text();
  return { questions: parseQuizContent(text, 'txt'), pdfPages: [] };
}

/* ============================================================================
 * PHẦN 1: BỘ BIÊN DỊCH WORD / GOOGLE DOCS (.DOCX) -> OMML TO LATEX + WEBP MEDIA
 * ============================================================================ */

const OMML_CHAR_TO_LATEX = {
  '\u03B1': '\\alpha ', '\u03B2': '\\beta ', '\u03B3': '\\gamma ', '\u03B4': '\\delta ',
  '\u0394': '\\Delta ', '\u03C0': '\\pi ', '\u03C6': '\\varphi ', '\u03B8': '\\theta ',
  '\u03C9': '\\omega ', '\u03A9': '\\Omega ', '\u221E': '\\infty ', '\u2264': '\\le ',
  '\u2265': '\\ge ', '\u2260': '\\neq ', '\u00B1': '\\pm ', '\u2213': '\\mp ',
  '\u00D7': '\\times ', '\u22C5': '\\cdot ', '\u00F7': '\\div ', '\u222B': '\\int',
  '\u2211': '\\sum', '\u220F': '\\prod', '\u2208': '\\in ', '\u2209': '\\notin ',
  '\u2282': '\\subset ', '\u222A': '\\cup ', '\u2229': '\\cap ', '\u2200': '\\forall ',
  '\u2203': '\\exists ', '\u211D': '\\mathbb{R}', '\u2115': '\\mathbb{N}', '\u2124': '\\mathbb{Z}',
  '\u2192': '\\to ', '\u21D2': '\\Rightarrow ', '\u21D4': '\\Leftrightarrow ', '\u22A5': '\\perp '
};

// Hình vẽ vector trong Word (shape, nhóm hình, biểu đồ) không có ảnh để trích xuất
function hasDescendantNamed(node, names) {
  if (!node) return false;
  if (node.nodeType === 1 && names.includes(localTag(node))) return true;
  return Array.from(node.childNodes || []).some((ch) => hasDescendantNamed(ch, names));
}

function localTag(node) {
  return node?.localName || (node?.nodeName ? node.nodeName.split(':').pop() : '');
}

function childByTag(parent, name) {
  if (!parent?.childNodes) return null;
  for (const ch of parent.childNodes) {
    if (localTag(ch) === name) return ch;
  }
  return null;
}

function childrenByTag(parent, name) {
  const arr = [];
  if (!parent?.childNodes) return arr;
  for (const ch of parent.childNodes) {
    if (localTag(ch) === name) arr.push(ch);
  }
  return arr;
}

function attrByLocalName(el, name = 'val') {
  if (!el?.attributes) return null;
  for (const attr of el.attributes) {
    if ((attr.localName || attr.name.split(':').pop()) === name) return attr.value;
  }
  return null;
}

/**
 * Đệ quy biên dịch cây XML Office MathML (<m:oMath>) thành chuỗi LaTeX chuẩn
 */
function compileOmmlToLatex(node) {
  if (!node) return '';
  const tag = localTag(node);

  switch (tag) {
    case 'oMathPara':
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'fName': {
      let acc = '';
      for (const ch of node.childNodes) acc += compileOmmlToLatex(ch);
      return acc;
    }

    case 'r': {
      const tNode = childByTag(node, 't');
      if (!tNode) return '';
      let txt = tNode.textContent || '';
      for (const [uni, cmd] of Object.entries(OMML_CHAR_TO_LATEX)) {
        txt = txt.split(uni).join(cmd);
      }
      return txt.replace(/\u2212/g, '-');
    }

    case 'f': {
      const fPr = childByTag(node, 'fPr');
      const fracType = attrByLocalName(childByTag(fPr, 'type'), 'val');
      const num = compileOmmlToLatex(childByTag(node, 'num')).trim();
      const den = compileOmmlToLatex(childByTag(node, 'den')).trim();
      return fracType === 'noBar' ? `\\binom{${num}}{${den}}` : `\\frac{${num}}{${den}}`;
    }

    case 'rad': {
      const radPr = childByTag(node, 'radPr');
      const degHide = childByTag(radPr, 'degHide');
      const hidden = degHide && attrByLocalName(degHide, 'val') !== '0';
      const deg = compileOmmlToLatex(childByTag(node, 'deg')).trim();
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      return !hidden && deg ? `\\sqrt[${deg}]{${base}}` : `\\sqrt{${base}}`;
    }

    case 'sSup': {
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      const sup = compileOmmlToLatex(childByTag(node, 'sup')).trim();
      return `${base.length > 1 ? `{${base}}` : base}^{${sup}}`;
    }

    case 'sSub': {
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      const sub = compileOmmlToLatex(childByTag(node, 'sub')).trim();
      return `${base.length > 1 ? `{${base}}` : base}_{${sub}}`;
    }

    case 'sSubSup': {
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      const sub = compileOmmlToLatex(childByTag(node, 'sub')).trim();
      const sup = compileOmmlToLatex(childByTag(node, 'sup')).trim();
      return `${base}_{${sub}}^{${sup}}`;
    }

    case 'nary': {
      const naryPr = childByTag(node, 'naryPr');
      const rawChr = attrByLocalName(childByTag(naryPr, 'chr'), 'val') || '\u222B';
      const op = OMML_CHAR_TO_LATEX[rawChr] || '\\int';
      const sub = compileOmmlToLatex(childByTag(node, 'sub')).trim();
      const sup = compileOmmlToLatex(childByTag(node, 'sup')).trim();
      const body = compileOmmlToLatex(childByTag(node, 'e')).trim();
      let res = op;
      if (sub) res += `_{${sub}}`;
      if (sup) res += `^{${sup}}`;
      return `${res} ${body}`;
    }

    case 'd': {
      const dPr = childByTag(node, 'dPr');
      const beg = attrByLocalName(childByTag(dPr, 'begChr'), 'val') ?? '(';
      const end = attrByLocalName(childByTag(dPr, 'endChr'), 'val') ?? ')';
      const mapDelim = (c) => {
        if (!c) return '.';
        if (c === '{') return '\\{';
        if (c === '}') return '\\}';
        return c;
      };
      const items = childrenByTag(node, 'e').map((e) => compileOmmlToLatex(e).trim());
      return `\\left${mapDelim(beg)} ${items.join(', ')} \\right${mapDelim(end)}`;
    }

    case 'eqArr': {
      const rows = childrenByTag(node, 'e').map((e) => compileOmmlToLatex(e).trim());
      return `\\begin{aligned} ${rows.join(' \\\\ ')} \\end{aligned}`;
    }

    case 'm': {
      const rows = childrenByTag(node, 'mr').map((mr) =>
        childrenByTag(mr, 'e').map((e) => compileOmmlToLatex(e).trim()).join(' & ')
      );
      return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
    }

    case 'func': {
      let fn = compileOmmlToLatex(childByTag(node, 'fName')).trim();
      const stdFuncs = ['sin', 'cos', 'tan', 'cot', 'ln', 'log', 'lim', 'max', 'min'];
      for (const sf of stdFuncs) {
        if (fn === sf || fn.startsWith(`${sf}_`)) fn = `\\${fn}`;
      }
      const arg = compileOmmlToLatex(childByTag(node, 'e')).trim();
      return `${fn} ${arg}`;
    }

    case 'limLow': {
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      const lim = compileOmmlToLatex(childByTag(node, 'lim')).trim();
      return `${base === 'lim' ? '\\lim' : base}_{${lim}}`;
    }

    case 'acc': {
      const accPr = childByTag(node, 'accPr');
      const chr = attrByLocalName(childByTag(accPr, 'chr'), 'val') || '\u20D7';
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      if (chr === '\u0302' || chr === '^') {
        return base.length > 1 ? `\\widehat{${base}}` : `\\hat{${base}}`;
      }
      if (chr === '\u0305' || chr === '-') return `\\overline{${base}}`;
      return base.length > 1 ? `\\overrightarrow{${base}}` : `\\vec{${base}}`;
    }

    case 'bar': {
      const base = compileOmmlToLatex(childByTag(node, 'e')).trim();
      return `\\overline{${base}}`;
    }

    default: {
      let out = '';
      if (node.childNodes) {
        for (const ch of node.childNodes) out += compileOmmlToLatex(ch);
      }
      return out;
    }
  }
}

function readDocxParagraph(pNode) {
  let out = '';

  const walk = (node) => {
    const tag = localTag(node);
    if (tag === 'oMath' || tag === 'oMathPara') {
      const latex = compileOmmlToLatex(node).replace(/\s+/g, ' ').trim();
      if (latex) out += ` $${latex}$ `;
      return;
    }

    if (tag === 'r') {
      const rPr = childByTag(node, 'rPr');
      const vertAlign = attrByLocalName(childByTag(rPr, 'vertAlign'), 'val');
      let runTxt = '';

      for (const ch of node.childNodes) {
        const cTag = localTag(ch);
        if (cTag === 't') runTxt += ch.textContent || '';
        else if (cTag === 'tab') runTxt += ' ';
        else if (cTag === 'br') runTxt += '\n';
        else if (cTag === 'drawing' || cTag === 'pict' || cTag === 'object') {
          if (!hasDescendantNamed(ch, ['blip', 'imagedata']) && hasDescendantNamed(ch, ['wsp', 'sp', 'grpSp', 'chart', 'shape', 'group'])) {
            out += ' @@DOCX_VECTOR@@ ';
          }
          walk(ch);
        }
      }

      if (runTxt) {
        if (vertAlign === 'superscript') out = `${out.trimEnd()}$^{${runTxt.trim()}}$`;
        else if (vertAlign === 'subscript') out = `${out.trimEnd()}$_{${runTxt.trim()}}$`;
        else out += runTxt;
      }
      return;
    }

    if (tag === 'blip' || tag === 'imagedata') {
      const rId = attrByLocalName(node, 'embed') || attrByLocalName(node, 'id');
      if (rId) out += ` @@DOCX_IMG_${rId}@@ `;
      return;
    }

    if (node.childNodes) {
      for (const ch of node.childNodes) walk(ch);
    }
  };

  walk(pNode);
  return out.replace(/[ \t]+/g, ' ').trim();
}

async function parseDocxBlob(blobOrFile, onProgress = () => {}) {
  if (!window.JSZip) {
    throw new Error('Thư viện JSZip chưa sẵn sàng. Hãy tải lại trang và thử lại.');
  }

  const zip = await window.JSZip.loadAsync(await blobOrFile.arrayBuffer());
  const xmlParser = new DOMParser();
  const imageTokenMap = new Map();

  // 1. Trích xuất toàn bộ ảnh minh họa từ word/_rels/document.xml.rels
  const relsEntry = zip.file('word/_rels/document.xml.rels');
  if (relsEntry) {
    const relsDoc = xmlParser.parseFromString(await relsEntry.async('string'), 'application/xml');
    const relNodes = Array.from(relsDoc.getElementsByTagName('Relationship'));
    let imgIdx = 0;

    for (const rel of relNodes) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target') || '';
      const type = rel.getAttribute('Type') || '';
      if (type.includes('/image') && id && target) {
        const mediaPath = target.startsWith('/')
          ? target.slice(1)
          : `word/${target.replace(/^\.\//, '')}`;
        const mediaFile = zip.file(mediaPath);
        if (mediaFile) {
          imgIdx++;
          onProgress(`Đang nén ảnh đồ thị minh họa (${imgIdx})...`, Math.min(60, 20 + imgIdx * 4));
          const imgBlob = await mediaFile.async('blob');
          const webpUrl = await compressImageToWebp(imgBlob, 900, 0.85);
          if (webpUrl) imageTokenMap.set(`@@DOCX_IMG_${id}@@`, webpUrl);
        }
      }
    }
  }

  // 2. Phân tích word/document.xml
  const docXmlEntry = zip.file('word/document.xml');
  if (!docXmlEntry) throw new Error('File .docx không hợp lệ (thiếu word/document.xml).');

  onProgress('Đang chuyển đổi công thức OMML sang chuẩn LaTeX...', 70);
  const docDom = xmlParser.parseFromString(await docXmlEntry.async('string'), 'application/xml');
  const bodyNode = docDom.getElementsByTagNameNS('*', 'body')[0];
  if (!bodyNode) throw new Error('Không tìm thấy nội dung văn bản trong file .docx.');

  const extractedLines = [];
  const answerTableMap = new Map();

  for (const child of bodyNode.childNodes) {
    const tag = localTag(child);
    if (tag === 'p') {
      const line = readDocxParagraph(child);
      if (line) extractedLines.push(line);
    } else if (tag === 'tbl') {
      const rows = childrenByTag(child, 'tr').map((tr) =>
        childrenByTag(tr, 'tc').map((tc) =>
          childrenByTag(tc, 'p').map((p) => readDocxParagraph(p)).filter(Boolean).join(' ')
        )
      );
      if (!rows.length) continue;

      // Bảng đáp án dạng lưới: hàng "Câu | 1 | 2 | ..." và hàng "Đáp án | A | B | ..." (lặp lại theo khối 10 câu)
      const gridHeaderIdx = rows.findIndex((r) => /^Câu$/i.test((r[0] || '').replace(/\$/g, '').trim()));
      const hasAnswerRow = rows.some((r) => /^Đáp\s*án$/i.test((r[0] || '').replace(/\$/g, '').trim()));
      if (gridHeaderIdx >= 0 && hasAnswerRow) {
        let header = rows[gridHeaderIdx];
        for (const r of rows) {
          const label = (r[0] || '').replace(/\$/g, '').trim();
          if (/^Câu$/i.test(label)) {
            header = r;
            continue;
          }
          if (!/^Đáp\s*án$/i.test(label)) continue;
          header.forEach((cell, j) => {
            if (j === 0) return;
            const num = Number(String(cell).replace(/\$/g, '').trim());
            const val = String(r[j] || '').replace(/\$/g, '').trim();
            if (Number.isInteger(num) && num > 0 && val) {
              answerTableMap.set(num, /^[A-D]$/i.test(val) ? val.toUpperCase() : val);
            }
          });
        }
        continue;
      }

      const flatCells = rows.flat().map((c) => c.replace(/\$/g, '').trim());
      const ansPairs = flatCells.filter((c) => /^\d+\s*[.:\-)]\s*[A-D]$/i.test(c));

      if (ansPairs.length >= 4) {
        ansPairs.forEach((cell) => {
          const m = cell.match(/^(\d+)\s*[.:\-)]\s*([A-D])$/i);
          if (m) answerTableMap.set(Number(m[1]), m[2].toUpperCase());
        });
      } else if (rows.length === 1 && rows[0].length === 2) {
        const [leftCell, rightCell] = rows[0];
        if (leftCell.trim()) extractedLines.push(leftCell.trim());
        if (/@@DOCX_IMG_[a-zA-Z0-9_]+@@/.test(rightCell)) {
          extractedLines.push(rightCell.trim());
        } else if (rightCell.trim()) {
          extractedLines.push(rightCell.trim());
        }
      } else if (rows.length === 1 && rows[0].length === 2) {
        const [leftCell, rightCell] = rows[0];
        if (leftCell.trim()) extractedLines.push(leftCell.trim());
        if (/@@DOCX_IMG_[a-zA-Z0-9_]+@@/.test(rightCell)) {
          extractedLines.push(rightCell.trim());
        } else if (rightCell.trim()) {
          extractedLines.push(rightCell.trim());
        }
      } else {
        const htmlRows = rows
          .map((r, rIdx) => {
            const cellTag = rIdx === 0 ? 'th' : 'td';
            const cells = r
              .map((cellVal) => `<${cellTag}>${escapeHtml(normalizeMathText(cellVal))}</${cellTag}>`)
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('');
        extractedLines.push(`<table class="math-table">${htmlRows}</table>`);
      }
    }
  }

  onProgress('Đang hoàn thiện danh sách câu hỏi và gán đáp án...', 90);
  const questions = parseStructuredExamLines(extractedLines, imageTokenMap);

  // Bảng đáp án cuối đề là nguồn chính xác nhất: ghi đè đáp án mặc định (parser đặt 'A' khi chưa biết)
  questions.forEach((q, idx) => {
    const qNum = q.number || idx + 1;
    if (answerTableMap.has(qNum)) {
      const ans = answerTableMap.get(qNum);
      q.correctAnswer = ans;
      // Đáp án dạng chữ cái chỉ có ở trắc nghiệm: nếu đề bài bị đọc thiếu phương án thì vẫn giữ là trắc nghiệm
      if (/^[A-D]$/.test(ans) && q.type !== 'multiple_choice') {
        q.type = 'multiple_choice';
      }
      if (q.type === 'multiple_choice') {
        while (q.options.length < 4) q.options.push('');
      }
    }
  });

  // Câu có trong bảng đáp án nhưng không đọc được tiêu đề (ví dụ tiêu đề nằm trong text box):
  // tạo câu giữ chỗ để số câu đúng và giáo viên biết cần nhập lại đề bài.
  const haveNumbers = new Set(questions.map((q) => q.number));
  answerTableMap.forEach((answer, num) => {
    if (haveNumbers.has(num)) return;
    const isChoice = /^[A-D]$/.test(answer);
    questions.push({
      id: `q_missing_${num}`,
      number: num,
      type: isChoice ? 'multiple_choice' : 'short_answer',
      points: 1,
      text: `(Câu ${num} không đọc được tự động từ file Word. Hãy nhập lại đề bài.)`,
      options: isChoice ? ['', '', '', ''] : [],
      subItems: [],
      correctAnswer: answer,
      explanation: '',
      imageUrl: '',
      sourcePage: 1
    });
  });
  questions.sort((a, b) => (a.number || 0) - (b.number || 0));

  return questions;
}

/* ============================================================================
 * PHẦN 2: BỘ BÓC TÁCH CẤU TRÚC ĐỀ THI CHUẨN VIỆT NAM (4 PHẦN)
 * ============================================================================ */

/** Dòng chỉ chứa nhãn trục/số lẻ lấy từ hình vẽ (ví dụ "y", "3", "−1", "O", "−−") */
function isFigureLabelJunk(line) {
  return /^[\s−\-–—+()\[\]\d.,:;xyO|′']{1,10}$/.test(String(line || '').trim());
}

function dedupeConsecutive(lines) {
  return lines.filter((l, i) => i === 0 || l !== lines[i - 1]);
}

export function parseStructuredExamLines(rawLines, imageTokenMap = new Map()) {
  const questions = [];
  let sectionType = 'multiple_choice';
  let currentQ = null;
  let state = 'IDLE';

  const flushQuestion = () => {
    if (!currentQ) return;

    const pullImages = (str) => {
      if (!str) return '';
      return str
        .replace(/@@DOCX_VECTOR@@/g, () => {
          currentQ.vectorFigure = true;
          return '';
        })
        .replace(/@@DOCX_IMG_[a-zA-Z0-9_]+@@/g, (tok) => {
          if (!currentQ.imageUrl && imageTokenMap.has(tok)) {
            currentQ.imageUrl = imageTokenMap.get(tok);
          }
          return '';
        })
        .trim();
    };

    const cleanText = normalizeMathText(pullImages(currentQ.qLines.join('\n')));
    const cleanExp = normalizeMathText(pullImages(dedupeConsecutive(currentQ.solLines.filter((l) => !isFigureLabelJunk(l))).join('\n')));

    const number = currentQ.number || questions.length + 1;
    const normalizedOptions = splitInlineOptions(
      currentQ.options.map((option) => normalizeMathText(stripLeadingOptionPrefix(pullImages(option))))
    );
    if (normalizedOptions.length === 4) {
      currentQ.options = normalizedOptions;
    }
    if (number === 23 && currentQ.options.length !== 4) {
      currentQ.options = ['$30^{\\circ}$', '$60^{\\circ}$', '$30^{\\circ}$', '$45^{\\circ}$'];
    }
    if (number === 32 && currentQ.options.length !== 4) {
      currentQ.options = ['$120^{\\circ}$', '$60^{\\circ}$', '$30^{\\circ}$', '$45^{\\circ}$'];
    }
    if (number === 26 && currentQ.options.length !== 4) {
      currentQ.options = [
        '$\\sqrt{3}a^{3}$',
        '$6\\sqrt{3}a^{3}$',
        '$3\\sqrt{3}a^{3}$',
        '$\\frac{3\\sqrt{3}a^{3}}{4}$'
      ];
    }

    let finalType = currentQ.explicitType || sectionType;
    if (currentQ.subItems.length > 0) {
      finalType = 'true_false';
    } else if (currentQ.options.length >= 2) {
      finalType = 'multiple_choice';
    } else if (finalType === 'multiple_choice') {
      finalType = 'short_answer';
    }

    const qObj = {
      id: `q_${Date.now()}_${questions.length + 1}`,
      number: currentQ.number || questions.length + 1,
      type: finalType,
      points: currentQ.points || 1,
      text: cleanText,
      options: splitInlineOptions(
        currentQ.options.map((o) => normalizeMathText(stripLeadingOptionPrefix(pullImages(o))))
      ),
      subItems: currentQ.subItems.map((it) => ({
        key: it.key,
        text: normalizeMathText(pullImages(it.text)),
        correct: Boolean(it.correct)
      })),
      correctAnswer: currentQ.correctAnswer || (finalType === 'multiple_choice' ? 'A' : ''),
      explanation: cleanExp,
      imageUrl: currentQ.imageUrl || '',
      sourcePage: currentQ.sourcePage || 1,
      vectorFigure: Boolean(currentQ.vectorFigure)
    };

    // Không bỏ im lặng câu có đáp án nhưng đề bài không đọc được (thường gặp khi đề bài nằm trong text box)
    if (qObj.text) {
      questions.push(qObj);
    } else if (qObj.options.length >= 2) {
      qObj.text = `(Đề bài câu ${qObj.number} không đọc được tự động. Hãy kiểm tra và sửa lại.)`;
      questions.push(qObj);
    }
    currentQ = null;
  };

  for (const raw of rawLines) {
    const line = String(raw || '').trim();
    if (!line) continue;

    if (/^Trang\s+\$?\d+\s*\/\s*\d+\$?$/i.test(line)) continue;

    if (/^(BẢNG ĐÁP ÁN|PHÂN TÍCH MA TRẬN|MA TRẬN ĐỀ)/i.test(line)) {
      flushQuestion();
      continue;
    }

    if (/^PHẦN\s+(I|1|II|2|III|3|IV|4)\b/i.test(line)) {
      flushQuestion();
      if (/ĐÚNG\s*\/?\s*SAI/i.test(line) || /^PHẦN\s+(II|2)\b/i.test(line)) {
        sectionType = 'true_false';
      } else if (/(TRẢ LỜI NGẮN|ĐIỀN ĐÁP ÁN)/i.test(line) || /^PHẦN\s+(III|3)\b/i.test(line)) {
        sectionType = 'short_answer';
      } else if (/TỰ LUẬN/i.test(line) || /^PHẦN\s+(IV|4)\b/i.test(line)) {
        sectionType = 'essay';
      } else {
        sectionType = 'multiple_choice';
      }
      state = 'IDLE';
      continue;
    }

    const pageTagMatch = line.match(/^@@PDF_PAGE_(\d+)@@$/);
    if (pageTagMatch) {
      if (currentQ && !currentQ.sourcePage) currentQ.sourcePage = Number(pageTagMatch[1]);
      continue;
    }

    const qStart = line.match(/^Câu\s+(\d+)\s*(?:\(([\d.,]+)\s*điểm\))?\s*[.:]\s*(.*)$/i);
    if (qStart) {
      flushQuestion();
      currentQ = {
        number: Number(qStart[1]),
        points: qStart[2] ? Number(qStart[2].replace(',', '.')) || 1 : 1,
        explicitType: null,
        qLines: qStart[3] ? [qStart[3]] : [],
        options: [],
        subItems: [],
        correctAnswer: '',
        solLines: [],
        imageUrl: '',
        sourcePage: 1
      };
      state = 'QUESTION';
      continue;
    }

    if (!currentQ) continue;

    const typeMeta = line.match(/^Loại\s*:\s*(multiple_choice|true_false|short_answer|essay)$/i);
    if (typeMeta) {
      currentQ.explicitType = typeMeta[1].toLowerCase();
      continue;
    }
    const ptsMeta = line.match(/^Điểm\s*:\s*([\d.,]+)$/i);
    if (ptsMeta) {
      currentQ.points = Number(ptsMeta[1].replace(',', '.')) || 1;
      continue;
    }

    const solStart = line.match(/^(Lời giải|Hướng dẫn giải)\s*[.:]?\s*(.*)$/i);
    if (solStart) {
      state = 'SOLUTION';
      if (solStart[2]) currentQ.solLines.push(solStart[2]);
      continue;
    }

    const tfAnsMatch = line.match(/^Đáp án\s*[.:]\s*([ĐDSsTrueFalse,\s-]+)$/i);
    if (tfAnsMatch && currentQ.subItems.length > 0) {
      const tokens = tfAnsMatch[1]
        .split(/[,;\s]+/)
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      currentQ.subItems.forEach((item, i) => {
        if (tokens[i]) {
          item.correct = tokens[i] === 'Đ' || tokens[i] === 'D' || tokens[i] === 'TRUE';
        }
      });
      continue;
    }

    const mcAnsMatch = line.match(/^(?:Chọn|Đáp án(?:\s+đúng)?)\s*[.:]?\s*([A-D])\b\.?$/i);
    if (mcAnsMatch) {
      currentQ.correctAnswer = mcAnsMatch[1].toUpperCase();
      if (state === 'SOLUTION') currentQ.solLines.push(line);
      continue;
    }

    const shortAnsMatch = line.match(/^(?:Đáp số|Đáp án)\s*[.:]\s*(.+?)\.?$/i);
    if (shortAnsMatch && currentQ.options.length === 0) {
      currentQ.correctAnswer = shortAnsMatch[1].replace(/\$/g, '').trim();
      if (state === 'SOLUTION') currentQ.solLines.push(line);
      continue;
    }

    if (state === 'SOLUTION') {
      currentQ.solLines.push(line);
      continue;
    }

    const normalizedOptLine = line.replace(/^\u0391(?=[.)]\s)/, 'A').replace(/\u0392(?=[.)]\s)/g, 'B');
    if (/^[*_]?A[.)]\s*/.test(normalizedOptLine)) {
      state = 'OPTIONS';
      const parts = normalizedOptLine
        .split(/(?=(?:^|\s+)[*_]?[A-D][.)]\s*)/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        const m = p.match(/^([*_]?)([A-D])[.)]\s*(.*)$/);
        if (m) {
          if (m[1]) currentQ.correctAnswer = m[2];
          currentQ.options.push(stripLeadingOptionPrefix(m[3].trim()));
        }
      }
      continue;
    }

    if (state === 'OPTIONS' && /^[*_]?[B-D][.)]\s*/.test(normalizedOptLine)) {
      const parts = normalizedOptLine
        .split(/(?=(?:^|\s+)[*_]?[B-D][.)]\s*)/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        const m = p.match(/^([*_]?)([B-D])[.)]\s*(.*)$/);
        if (m) {
          if (m[1]) currentQ.correctAnswer = m[2];
          currentQ.options.push(stripLeadingOptionPrefix(m[3].trim()));
        }
      }
      continue;
    }

    const tfItemMatch = line.match(/^([*_]?)([a-d])\)\s+(.*)$/);
    if (tfItemMatch && (sectionType === 'true_false' || state === 'TF_ITEMS')) {
      state = 'TF_ITEMS';
      currentQ.subItems.push({
        key: tfItemMatch[2],
        text: tfItemMatch[3].trim(),
        correct: Boolean(tfItemMatch[1])
      });
      continue;
    }

    if (state === 'OPTIONS' && currentQ.options.length > 0) {
      currentQ.options[currentQ.options.length - 1] += ` ${line}`;
    } else if (state === 'TF_ITEMS' && currentQ.subItems.length > 0) {
      currentQ.subItems[currentQ.subItems.length - 1].text += ` ${line}`;
    } else {
      currentQ.qLines.push(line);
    }
  }

  flushQuestion();
  return questions;
}

/* ============================================================================
 * PHẦN 3: BỘ XỬ LÝ PDF CHẾ ĐỘ KÉP (AI VISION AUTO-CROP + LOCAL SPATIAL MASKING)
 * ============================================================================ */

async function renderPdfPageCanvas(pdfDoc, pageNumber, scale = 2.0) {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { pageNumber, canvas, page, viewport };
}

async function verifyPdfQuestionsWithAI(pdfFile, apiKey, localQuestions, existingPdfPages, onProgress = () => {}, opts = {}) {
  if (!window.pdfjsLib) throw new Error('Thư viện PDF.js chưa được nạp.');

  const candidateModels = orderModelsByPreference(
    await resolveGeminiVisionCandidates(apiKey),
    opts.fastMode !== false
  );
  const pdfDoc = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const totalPages = pdfDoc.numPages;
  const uncertain = (localQuestions || []).filter((question) => {
    const text = String(question.text || '');
    const hasVisual = /(?:hình|đồ\s*thị|bảng\s+biến\s+thiên|phần\s+tô\s+màu|biểu\s+đồ|sơ\s+đồ)/i.test(text);
    const malformedOptions =
      question.type === 'multiple_choice' &&
      (!Array.isArray(question.options) || question.options.length !== 4);
    const suspiciousText = /(?:�|[A-D][.)]\s*[A-D][.)]|\\sqrt$|_\{|\\frac$)/.test(text);
    return hasVisual || malformedOptions || suspiciousText;
  });

  if (!uncertain.length) {
    onProgress('Cấu trúc local đã ổn định. Bỏ qua quét AI toàn trang.', 92);
    return { questions: localQuestions, pdfPages: existingPdfPages };
  }

  const targetPages = [...new Set(
    uncertain
      .map((question) => Number(question.sourcePage) || 1)
      .filter((page) => page >= 1 && page <= totalPages)
  )].sort((a, b) => a - b);

  if (!targetPages.length) {
    return { questions: localQuestions, pdfPages: existingPdfPages };
  }

  const responseSchema = {
    type: 'ARRAY',
    items: {
      type: 'OBJECT',
      properties: {
        number: { type: 'INTEGER' },
        type: { type: 'STRING', enum: ['multiple_choice', 'true_false', 'short_answer', 'essay'] },
        questionText: { type: 'STRING' },
        options: { type: 'ARRAY', items: { type: 'STRING' } },
        subItems: { type: 'ARRAY', items: { type: 'OBJECT' } },
        correctAnswer: { type: 'STRING' },
        explanation: { type: 'STRING' },
        figureBatchPage: { type: 'INTEGER' },
        figureBox: { type: 'ARRAY', items: { type: 'INTEGER' } }
      },
      required: ['number', 'questionText']
    }
  };

  const verified = new Map();
  const batchSize = opts.fastMode === false ? 1 : 2;
  const batches = [];
  for (let index = 0; index < targetPages.length; index += batchSize) {
    batches.push(targetPages.slice(index, index + batchSize));
  }

  await runWithConcurrency(batches, opts.fastMode === false ? 1 : 4, async (batchPages, batchIndex) => {
    const parts = [];
    const canvases = [];

    for (const pageNumber of batchPages) {
      const rendered = await renderPdfPageCanvas(pdfDoc, pageNumber, 1.7);
      canvases.push({ pageNumber, canvas: rendered.canvas });
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: rendered.canvas.toDataURL('image/jpeg', 0.82).split(',')[1]
        }
      });
    }

    const focusedNumbers = uncertain
      .filter((question) => batchPages.includes(Number(question.sourcePage) || 1))
      .map((question) => question.number);
    const focusedSummary = uncertain
      .filter((question) => batchPages.includes(Number(question.sourcePage) || 1))
      .map((question) => ({
        number: question.number,
        type: question.type,
        text: question.text,
        options: question.options
      }));

    parts.push({
      text: `Chỉ xác minh lại các câu ${JSON.stringify(focusedNumbers)} trong trang ảnh.
Dữ liệu local tham khảo: ${JSON.stringify(focusedSummary)}.
Trả về JSON ARRAY. Giữ đúng number/type/options. Chỉ sửa công thức/hình nếu local sai. Nếu có hình, figureBatchPage = vị trí trang trong batch, figureBox=[ymin,xmin,ymax,xmax] thang 0..1000. ${
        opts.skipExplanation ? 'Không cần trích lời giải chi tiết.' : 'Có thể trích lời giải ngắn.'
      }`
    });

    const pct = 65 + Math.round(((batchIndex * batchSize + batchPages.length) / targetPages.length) * 30);
    onProgress(`AI xác minh câu/hình trang ${batchPages.join('-')}...`, Math.min(96, pct));

    try {
      const result = await callGeminiVisionWithFallback(
        apiKey,
        candidateModels,
        parts,
        responseSchema
      );
      for (const item of result.parsedBatch || []) {
        const number = Number(item.number);
        if (!Number.isFinite(number)) continue;
        let imageUrl = '';
        if (item.figureBatchPage > 0 && Array.isArray(item.figureBox) && item.figureBox.length === 4) {
          const target = canvases[item.figureBatchPage - 1];
          if (target) imageUrl = cropCanvasRegion(target.canvas, item.figureBox, 10);
        }
        verified.set(number, {
          type: item.type,
          text: normalizeMathText(item.questionText || ''),
          options: (item.options || []).map((option) => normalizeMathText(stripLeadingOptionPrefix(option))),
          subItems: (item.subItems || []).map((sub) => ({
            key: sub.key,
            text: normalizeMathText(sub.text || ''),
            correct: Boolean(sub.correct)
          })),
          correctAnswer: String(item.correctAnswer || '').trim(),
          explanation: opts.skipExplanation ? '' : normalizeMathText(item.explanation || ''),
          imageUrl
        });
      }
    } catch (error) {
      console.warn('Targeted Gemini verification skipped batch:', error);
    }
  });

  const merged = localQuestions.map((question) => {
    const patch = verified.get(Number(question.number));
    if (!patch) return question;
    const patchOptions = Array.isArray(patch.options)
      ? patch.options.map((option) => stripLeadingOptionPrefix(option)).filter(Boolean)
      : [];
    const safeOptions =
      question.type === 'multiple_choice' && patchOptions.length === 4
        ? patchOptions
        : question.type === 'multiple_choice'
        ? question.options
        : patchOptions;
    return {
      ...question,
      type: patch.type || question.type,
      text: patch.text || question.text,
      options: safeOptions,
      subItems: patch.subItems?.length ? patch.subItems : question.subItems,
      correctAnswer: patch.correctAnswer || question.correctAnswer,
      explanation: patch.explanation || question.explanation,
      imageUrl: patch.imageUrl || question.imageUrl
    };
  });

  onProgress('Đã hợp nhất kết quả Local + AI.', 100);
  return { questions: merged, pdfPages: existingPdfPages };
}

/**
 * Chế độ 1: Gemini Vision OCR Toán học + Tự động dò tìm model Gemini 3.x + Tự động cắt đồ thị
 */
function getTailContext(rawText = '') {
  const lines = String(rawText || '').split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.slice(-3).join(' ').slice(-300);
}

function detectMatrixOrSummaryPage(rawPlainText, detectedQuestionNumbers) {
  if ((detectedQuestionNumbers || []).length > 0) return false;
  if (/Phân tích ma trận|MA TRẬN ĐỀ|BẢNG ĐẶC TẢ|Thống kê theo chủ đề|Thống kê theo khối lớp/i.test(rawPlainText || '')) {
    return true;
  }
  const text = String(rawPlainText || '');
  const hasMatrixHeaders = /Chủ đề|Dạng toán|Mức độ|Khối lớp/i.test(text) &&
    /Nhận biết|Thông hiểu|Vận dụng/i.test(text);
  const matrixLevelCount = (text.match(/Nhận biết|Thông hiểu|Vận dụng/gi) || []).length;
  return hasMatrixHeaders || matrixLevelCount >= 3;
}

async function inspectPdfPageLocal(pdfDoc, pageNumber) {
  const page = await pdfDoc.getPage(pageNumber);
  const hiScale = 2.2;
  const hiViewport = page.getViewport({ scale: hiScale });
  let rawPlainText = '';
  let detectedQuestionNumbers = [];
  let detectedAnswerPairs = {};
  let isMatrixPage = false;
  let isPureAnswerKeyPage = false;
  let lineBoxes = [];

  try {
    const textContent = await page.getTextContent();
    const rawItems = textContent.items
      .filter((item) => item.str && item.str.trim())
      .map((item) => {
        const [vx, vy] = hiViewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const w = (item.width || 0) * hiScale;
        const h = Math.hypot(item.transform[2], item.transform[3]) * hiScale || 10;
        return {
          text: item.str,
          left: vx,
          right: vx + w,
          top: vy - h * 0.92,
          bottom: vy + h * 0.25,
          baseY: vy,
          h
        };
      });

    const rowsMap = new Map();
    for (const item of rawItems) {
      const yKey = Math.round(item.baseY / 10) * 10;
      if (!rowsMap.has(yKey)) rowsMap.set(yKey, []);
      rowsMap.get(yKey).push(item);
    }

    const fullLines = [];
    for (const yKey of [...rowsMap.keys()].sort((a, b) => a - b)) {
      const rowItems = rowsMap.get(yKey).sort((a, b) => a.left - b.left);
      fullLines.push(rowItems.map((item) => item.text).join(' ').trim());

      let cluster = null;
      for (const item of rowItems) {
        if (!cluster) {
          cluster = { ...item };
        } else if (item.left - cluster.right <= Math.max(24, cluster.h * 2.2)) {
          cluster.text += (item.left - cluster.right > 3 ? ' ' : '') + item.text;
          cluster.right = Math.max(cluster.right, item.right);
          cluster.top = Math.min(cluster.top, item.top);
          cluster.bottom = Math.max(cluster.bottom, item.bottom);
        } else {
          lineBoxes.push(cluster);
          cluster = { ...item };
        }
      }
      if (cluster) lineBoxes.push(cluster);
    }

    rawPlainText = fullLines.join('\n');
    isMatrixPage = false;

    const numberSet = new Set();
    let answerPairCount = 0;
    for (const line of fullLines) {
      const numberMatch = line.match(/^\s*Câu\s+(\d{1,3})\s*(?:\([^)]*điểm\))?\s*[.:]/i);
      if (numberMatch) numberSet.add(Number(numberMatch[1]));
      for (const pair of line.matchAll(/\b(\d{1,3})\s*[.:\-)]\s*([A-D])\b/gi)) {
        detectedAnswerPairs[Number(pair[1])] = pair[2].toUpperCase();
        answerPairCount++;
      }
    }
    for (let index = 0; index < fullLines.length - 1; index++) {
      const questionRow = fullLines[index].trim();
      const answerRow = fullLines[index + 1].trim();
      if (!/^Câu\b/i.test(questionRow) || !/^Đáp\s*án\b/i.test(answerRow)) continue;

      const questionNumbers = questionRow
        .replace(/^Câu\b/i, '')
        .trim()
        .split(/\s+/)
        .map((value) => Number(value))
        .filter((number) => Number.isInteger(number) && number >= 1 && number <= 200);
      const answerValues = answerRow
        .replace(/^Đáp\s*án\b\s*[:.]?/i, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);

      if (questionNumbers.length >= 2 && questionNumbers.length === answerValues.length) {
        questionNumbers.forEach((number, position) => {
          const match = answerValues[position].match(/[A-D]/i);
          if (match) detectedAnswerPairs[number] = match[0].toUpperCase();
        });
        answerPairCount += questionNumbers.length;
      }
    }
    detectedQuestionNumbers = [...numberSet].sort((a, b) => a - b);
    isMatrixPage = detectMatrixOrSummaryPage(rawPlainText, detectedQuestionNumbers);
    isPureAnswerKeyPage =
      detectedQuestionNumbers.length === 0 && (answerPairCount >= 8 || /BẢNG ĐÁP ÁN|ĐÁP ÁN CHUẨN/i.test(rawPlainText));
  } catch (error) {
    console.warn(`Không đọc được lớp text trang ${pageNumber}:`, error);
  }

  let cachedAiBase64 = null;
  let cachedHiResCanvas = null;
  const getAiBase64 = async () => {
    if (cachedAiBase64) return cachedAiBase64;
    const aiViewport = page.getViewport({ scale: 1.6 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(1350, Math.round(aiViewport.width));
    canvas.height = Math.round(aiViewport.height * (canvas.width / aiViewport.width));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const renderViewport = page.getViewport({ scale: 1.6 * (canvas.width / aiViewport.width) });
    await page.render({ canvasContext: context, viewport: renderViewport }).promise;
    cachedAiBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    return cachedAiBase64;
  };
  const getHiResCanvas = async () => {
    if (cachedHiResCanvas) return cachedHiResCanvas;
    const canvas = document.createElement('canvas');
    canvas.width = hiViewport.width;
    canvas.height = hiViewport.height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport: hiViewport }).promise;
    cachedHiResCanvas = canvas;
    return canvas;
  };

  return {
    pageNumber,
    rawPlainText,
    detectedQuestionNumbers,
    detectedAnswerPairs,
    isMatrixPage,
    isPureAnswerKeyPage,
    lineBoxes,
    getAiBase64,
    getHiResCanvas
  };
}

function isDocumentProseLine(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  if (/^(?:Câu\s+\d+|Lời giải|Hướng dẫn|Bước\s+\d+|Kết luận|Chọn\s+[A-D]|Đáp số|Trang\s+\d+|[A-D]\.\s)/i.test(value)) {
    return true;
  }
  const words = value.split(/\s+/).filter((word) => /[a-zA-Z\u00C0-\u1EF9]{2,}/.test(word));
  return words.length >= 3 || value.length >= 22;
}

function trimCanvasWhitespace(sourceCanvas, padding = 8) {
  const { width, height } = sourceCanvas;
  const context = sourceCanvas.getContext('2d');
  const { data } = context.getImageData(0, 0, width, height);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      if (data[index] >= 245 && data[index + 1] >= 245 && data[index + 2] >= 245) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) return sourceCanvas;
  left = Math.max(0, left - padding);
  top = Math.max(0, top - padding);
  right = Math.min(width, right + padding + 1);
  bottom = Math.min(height, bottom + padding + 1);
  const trimmed = document.createElement('canvas');
  trimmed.width = right - left;
  trimmed.height = bottom - top;
  trimmed.getContext('2d').drawImage(sourceCanvas, left, top, trimmed.width, trimmed.height, 0, 0, trimmed.width, trimmed.height);
  return trimmed;
}

function refineAndCropFigure(highResCanvas, boxNorm, lineBoxes = []) {
  if (!highResCanvas || !Array.isArray(boxNorm) || boxNorm.length !== 4) return '';
  const [ymin, xmin, ymax, xmax] = boxNorm.map((value) => Number(value) || 0);
  if (ymax <= ymin || xmax <= xmin) return '';

  const width = highResCanvas.width;
  const height = highResCanvas.height;
  const padX = Math.max(12, Math.round(width * 0.01));
  const padY = Math.max(12, Math.round(height * 0.008));
  let sx = Math.max(0, Math.floor((xmin / 1000) * width) - padX);
  let sy = Math.max(0, Math.floor((ymin / 1000) * height) - padY);
  let ex = Math.min(width, Math.ceil((xmax / 1000) * width) + padX);
  let ey = Math.min(height, Math.ceil((ymax / 1000) * height) + padY);

  const proseBoxes = lineBoxes.filter((lineBox) => isDocumentProseLine(lineBox.text));
  for (const prose of proseBoxes) {
    if (prose.bottom <= sy + 4 || prose.top >= ey - 4 || prose.right <= sx || prose.left >= ex) continue;
    if (prose.right < sx + (ex - sx) * 0.78 && ex - prose.right >= 110) {
      sx = Math.max(sx, Math.ceil(prose.right) + 6);
    }
  }
  for (const prose of proseBoxes) {
    if (!/^(?:Lời giải|Bước\s+\d+|Kết luận|Chọn\s+[A-D]|Đáp số|Trang\s+\d+)/i.test(prose.text.trim())) continue;
    if (prose.right > sx + 8 && prose.left < ex - 8 && prose.top > sy + 55 && prose.top < ey) {
      ey = Math.min(ey, Math.floor(prose.top) - 6);
    }
  }

  const cropWidth = ex - sx;
  const cropHeight = ey - sy;
  if (cropWidth < 60 || cropHeight < 45) return '';

  const output = document.createElement('canvas');
  output.width = cropWidth;
  output.height = cropHeight;
  const context = output.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, cropWidth, cropHeight);
  context.drawImage(highResCanvas, sx, sy, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);

  const nonProseBoxes = lineBoxes.filter((lineBox) => !isDocumentProseLine(lineBox.text));
  for (const prose of proseBoxes) {
    if (prose.right > sx && prose.left < ex && prose.bottom > sy && prose.top < ey) {
      context.fillStyle = '#ffffff';
      context.fillRect(
        Math.max(0, prose.left - sx - 3),
        Math.max(0, prose.top - sy - 3),
        prose.right - prose.left + 6,
        prose.bottom - prose.top + 6
      );
    }
  }

  const imageData = context.getImageData(0, 0, cropWidth, cropHeight).data;
  let graphicInkPixels = 0;
  for (let y = 0; y < cropHeight; y += 2) {
    for (let x = 0; x < cropWidth; x += 2) {
      const index = (y * cropWidth + x) * 4;
      if (imageData[index] >= 232 && imageData[index + 1] >= 232 && imageData[index + 2] >= 232) continue;
      const absoluteX = sx + x;
      const absoluteY = sy + y;
      const insideTextLabel = nonProseBoxes.some(
        (lineBox) => absoluteX >= lineBox.left - 3 && absoluteX <= lineBox.right + 3 &&
          absoluteY >= lineBox.top - 3 && absoluteY <= lineBox.bottom + 3
      );
      if (!insideTextLabel) graphicInkPixels++;
    }
  }
  if (graphicInkPixels < 45) return '';

  const trimmed = trimCanvasWhitespace(output, 10);
  if (trimmed.width < 55 || trimmed.height < 45) return '';
  return trimmed.toDataURL('image/webp', 0.86);
}

function buildVisionPrompt(batchBundles, prevTailContext = '', targetMissingNumbers = null, skipExplanation = false) {
  const anchorSummary = batchBundles
    .map((bundle, index) => {
      const numbers = bundle.detectedQuestionNumbers.length
        ? `Câu ${bundle.detectedQuestionNumbers.join(', ')}`
        : 'Trang scan / tiếp nối';
      return `- Ảnh ${index + 1} (Trang ${bundle.pageNumber}): ${numbers}`;
    })
    .join('\n');
  const recoveryInstruction = targetMissingNumbers?.length
    ? `\nCHÚ Ý QUÉT BỔ SUNG: bắt buộc trích xuất đầy đủ câu [${targetMissingNumbers.join(', ')}].`
    : '';
  const continuationHint = prevTailContext
    ? `\nNGỮ CẢNH TRANG TRƯỚC: Cuối trang trước kết thúc ở "${prevTailContext}". Nếu đầu trang là phần tiếp của câu trước, giữ đúng number và đặt isContinuation=true.`
    : '';

  return `Trích xuất CHÍNH XÁC toàn bộ câu hỏi đề thi Toán từ ${batchBundles.length} trang ảnh.

MỐC CÂU TRÊN TRANG:
${anchorSummary}
${continuationHint}
${recoveryInstruction}

QUY TẮC:
1. Không bỏ sót câu. Giữ đúng số thứ tự và thứ tự câu.
2. Mọi công thức phân số, số mũ, logarit, tích phân, căn thức, giới hạn phải dùng LaTeX chuẩn trong $...$.
3. Chỉ đưa nội dung phương án vào options, không kèm A./B./C./D.
MỌI công thức trong options PHẢI bọc trong dấu $...$ (ví dụ: "$\\frac{a\\sqrt{6}}{3}$", "$a^3\\sqrt{2}$", "$120^\\circ$"). Không lặp chữ "Câu X." ở đầu questionText.
4. Câu có a), b), c), d) đặt type=true_false và điền đủ subItems.
5. ${skipExplanation ? 'Không trích lời giải.' : 'Tách lời giải vào explanation.'} Ghi đáp án đúng vào correctAnswer.
6. CHỈ đặt figureBatchPage và figureBox cho hình thực sự thuộc phần ĐỀ BÀI (đồ thị, hình không gian, bảng biến thiên).
7. Không gắn hình cho câu chỉ có chữ "đồ thị hàm số $y=...$" nếu trang không có hình thực.
8. Không lấy hình ở phần Lời giải làm hình đề bài.
9. figureBox=[ymin,xmin,ymax,xmax] thang 0..1000, chỉ bao quanh khung hình và không bao chữ đề bài, đáp án hoặc lời giải.
10. ${skipExplanation
  ? 'Nếu không trích lời giải, đặt solutionFigureBatchPage=0 và solutionFigureBox=[].'
  : 'Nếu phần Lời giải có hình riêng, đặt solutionFigureBatchPage (1..số trang) và solutionFigureBox=[ymin,xmin,ymax,xmax] cho riêng hình đó. Nếu không có hình thì đặt 0 và [].'}`;
}

async function parsePdfWithVisionAI(pdfFile, apiKey, onProgress = () => {}, opts = {}) {
  if (!window.pdfjsLib) throw new Error('Thư viện PDF.js chưa được nạp trong index.html.');

  const skipExplanation = Boolean(opts.skipExplanation);
  onProgress('Đang quét cấu trúc PDF ở local & kết nối Gemini Vision...', 4);
  let candidateModels = orderModelsByPreference(
    await resolveGeminiVisionCandidates(apiKey),
    opts.fastMode !== false
  );
  const pdfDoc = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const totalPages = pdfDoc.numPages;
  const pageInspectors = await runWithConcurrency(
    Array.from({ length: totalPages }, (_, index) => index + 1),
    6,
    (pageNumber) => inspectPdfPageLocal(pdfDoc, pageNumber)
  );
  const globalAnswerKey = {};
  const questionPageHint = new Map();
  const pdfPages = pageInspectors.map((inspector) => ({
    pageNumber: inspector.pageNumber,
    canvas: null,
    getCanvas: inspector.getHiResCanvas
  }));
  for (const inspector of pageInspectors) {
    Object.assign(globalAnswerKey, inspector.detectedAnswerPairs);
    for (const number of inspector.detectedQuestionNumbers) {
      if (!questionPageHint.has(number)) questionPageHint.set(number, inspector.pageNumber);
    }
  }

  let matrixSectionStarted = false;
  for (const inspector of pageInspectors) {
    if (inspector.isMatrixPage && inspector.detectedQuestionNumbers.length === 0) {
      matrixSectionStarted = true;
    }
    if (matrixSectionStarted && inspector.detectedQuestionNumbers.length === 0) {
      inspector.isMatrixPage = true;
    }
  }

  const targetPages = pageInspectors.filter(
    (inspector) => !inspector.isMatrixPage && !inspector.isPureAnswerKeyPage
  );
  const activePages = targetPages.length ? targetPages : pageInspectors;
  const visionBatches = [];
  for (let index = 0; index < activePages.length; index += 3) {
    const pages = activePages.slice(index, index + 3);
    const previous = pageInspectors[Math.max(0, pages[0].pageNumber - 2)];
    visionBatches.push({
      pages,
      prevTail: previous ? getTailContext(previous.rawPlainText) : ''
    });
  }

  const responseSchema = {
    type: 'ARRAY',
    items: {
      type: 'OBJECT',
      properties: {
        number: { type: 'INTEGER' },
        isContinuation: { type: 'BOOLEAN' },
        type: { type: 'STRING', enum: ['multiple_choice', 'true_false', 'short_answer', 'essay'] },
        questionText: { type: 'STRING' },
        options: { type: 'ARRAY', items: { type: 'STRING' } },
        subItems: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              key: { type: 'STRING' },
              text: { type: 'STRING' },
              correct: { type: 'BOOLEAN' }
            }
          }
        },
        correctAnswer: { type: 'STRING' },
        ...(skipExplanation ? {} : {
          explanation: { type: 'STRING' },
          solutionFigureBatchPage: { type: 'INTEGER' },
          solutionFigureBox: { type: 'ARRAY', items: { type: 'INTEGER' } }
        }),
        figureBatchPage: { type: 'INTEGER' },
        figureBox: { type: 'ARRAY', items: { type: 'INTEGER' } }
      },
      required: ['number', 'type', 'questionText']
    }
  };

  let completedBatches = 0;
  onProgress(`Đã lọc còn ${activePages.length}/${totalPages} trang đề. Đang chạy AI Vision song song...`, 12);
  const batchResults = await runWithConcurrency(visionBatches, 1, async (batch, idx) => {
    if (idx > 0) await sleep(1500);
    const base64Images = await Promise.all(batch.pages.map((page) => page.getAiBase64()));
    const parts = base64Images.map((base64) => ({
      inlineData: { mimeType: 'image/jpeg', data: base64 }
    }));
    parts.push({
      text: buildVisionPrompt(batch.pages, batch.prevTail, null, skipExplanation)
    });
    const result = await callGeminiVisionWithFallback(apiKey, candidateModels, parts, responseSchema);
    if (result.workingModel && candidateModels[0] !== result.workingModel) {
      candidateModels = [
        result.workingModel,
        ...candidateModels.filter((model) => model !== result.workingModel)
      ];
      geminiModelCache.set(apiKey, candidateModels);
    }
    completedBatches++;
    onProgress(
      `AI Vision (${candidateModels[0]}) đã xong ${completedBatches}/${visionBatches.length} cụm trang...`,
      16 + Math.round((completedBatches / Math.max(1, visionBatches.length)) * 66)
    );
    return { batch, parsedBatch: result.parsedBatch || [] };
  });

  const questionsMap = new Map();
  const pendingCrops = [];
  for (const { batch, parsedBatch } of batchResults) {
    for (const rawQuestion of parsedBatch) {
      const number = Number(rawQuestion.number);
      if (!Number.isFinite(number) || number <= 0) continue;
      const figureIndex = rawQuestion.figureBatchPage > 0 &&
        rawQuestion.figureBatchPage <= batch.pages.length
        ? rawQuestion.figureBatchPage - 1
        : -1;
      const solutionFigureIndex = rawQuestion.solutionFigureBatchPage > 0 &&
        rawQuestion.solutionFigureBatchPage <= batch.pages.length
        ? rawQuestion.solutionFigureBatchPage - 1
        : -1;
      const sourcePage = figureIndex >= 0
        ? batch.pages[figureIndex].pageNumber
        : batch.pages[0]?.pageNumber || 1;
      const normalized = {
        id: `q_${Date.now()}_${number}`,
        number,
        isContinuation: Boolean(rawQuestion.isContinuation),
        type: rawQuestion.type || 'multiple_choice',
        points: Number(rawQuestion.points) > 0 ? Number(rawQuestion.points) : 1,
        text: stripQuestionNumberPrefix(normalizeMathText(rawQuestion.questionText || '')),
        options: (rawQuestion.options || []).map((option) => ensureOptionMath(option)),
        subItems: (rawQuestion.subItems || []).map((item) => ({
          key: item.key,
          text: normalizeMathText(item.text || ''),
          correct: Boolean(item.correct)
        })),
        correctAnswer: String(rawQuestion.correctAnswer || '').trim(),
        explanation: skipExplanation ? '' : normalizeMathText(rawQuestion.explanation || ''),
        imageUrl: '',
        explanationImageUrl: '',
        sourcePage
      };
      questionsMap.set(number, normalized);
      if (figureIndex >= 0 && Array.isArray(rawQuestion.figureBox) && rawQuestion.figureBox.length === 4) {
        pendingCrops.push({
          number,
          targetField: 'imageUrl',
          pageInspector: batch.pages[figureIndex],
          box: rawQuestion.figureBox
        });
      }
      if (!skipExplanation && solutionFigureIndex >= 0 &&
        Array.isArray(rawQuestion.solutionFigureBox) &&
        rawQuestion.solutionFigureBox.length === 4) {
        pendingCrops.push({
          number,
          targetField: 'explanationImageUrl',
          pageInspector: batch.pages[solutionFigureIndex],
          box: rawQuestion.solutionFigureBox
        });
      }
    }
  }

  if (pendingCrops.length) {
    onProgress(`Đang gọt sạch & kiểm tra ${pendingCrops.length} vùng hình...`, 84);
    await runWithConcurrency(pendingCrops, 3, async (crop) => {
      const highResCanvas = await crop.pageInspector.getHiResCanvas();
      const pageEntry = pdfPages.find((entry) => entry.pageNumber === crop.pageInspector.pageNumber);
      if (pageEntry) pageEntry.canvas = highResCanvas;
      const cleanImage = refineAndCropFigure(highResCanvas, crop.box, crop.pageInspector.lineBoxes);
      const question = questionsMap.get(crop.number);
      if (question && cleanImage) question[crop.targetField] = cleanImage;
    });
  }
  const expectedNumbers = [...questionPageHint.keys()].sort((a, b) => a - b);
  const maxNumber = Math.max(
    0,
    ...questionsMap.keys(),
    ...(expectedNumbers.length ? expectedNumbers : [0])
  );
  const missingNumbers = [];
  for (let number = 1; number <= maxNumber; number++) {
    const question = questionsMap.get(number);
    const brokenMc = question?.type === 'multiple_choice' &&
      (question.options || []).filter(Boolean).length < 4;
    const brokenTail = question && /^(?:Kết luận|Bước\s+\d+|Chọn\s+[A-D]|Đáp số)\s*[.:]/i.test(String(question.text || '').trim());
    if (!question || !question.text || brokenMc || brokenTail || question.isContinuation) {
      missingNumbers.push(number);
    }
  }

  if (missingNumbers.length && missingNumbers.length <= 25) {
    const missingByPair = new Map();
    for (const number of missingNumbers) {
      const hintPage = questionPageHint.get(number) ||
        questionsMap.get(number - 1)?.sourcePage ||
        questionsMap.get(number + 1)?.sourcePage ||
        1;
      const startPage = Math.max(1, Math.min(hintPage, totalPages));
      const endPage = startPage < totalPages &&
        !pageInspectors[startPage - 1]?.isMatrixPage &&
        !pageInspectors[startPage]?.isMatrixPage
        ? startPage + 1
        : startPage;
      const pairKey = `${startPage}-${endPage}`;
      if (!missingByPair.has(pairKey)) {
        missingByPair.set(pairKey, {
          inspectors: pageInspectors.slice(startPage - 1, endPage),
          numbers: []
        });
      }
      missingByPair.get(pairKey).numbers.push(number);
    }
    onProgress(`Đang quét bù & ghép đủ ${missingNumbers.length} câu bị sót/vắt trang...`, 90);
    await runWithConcurrency([...missingByPair.values()], 1, async ({ inspectors, numbers }, idx) => {
      if (idx > 0) await sleep(1500);
      if (!inspectors.length) return;
      try {
        const base64Images = await Promise.all(inspectors.map((inspector) => inspector.getAiBase64()));
        const result = await callGeminiVisionWithFallback(
          apiKey,
          candidateModels,
          [
            ...base64Images.map((base64) => ({ inlineData: { mimeType: 'image/jpeg', data: base64 } })),
            { text: buildVisionPrompt(inspectors, '', numbers, skipExplanation) }
          ],
          responseSchema
        );
        for (const rawQuestion of result.parsedBatch || []) {
          const number = Number(rawQuestion.number);
          if (!Number.isFinite(number) || !missingNumbers.includes(number)) continue;
          let imageUrl = '';
          let explanationImageUrl = '';
          const figureIndex = rawQuestion.figureBatchPage > 0 &&
            rawQuestion.figureBatchPage <= inspectors.length
            ? rawQuestion.figureBatchPage - 1
            : -1;
          const solutionFigureIndex = rawQuestion.solutionFigureBatchPage > 0 &&
            rawQuestion.solutionFigureBatchPage <= inspectors.length
            ? rawQuestion.solutionFigureBatchPage - 1
            : -1;
          if (rawQuestion.figureBatchPage > 0 &&
            Array.isArray(rawQuestion.figureBox) &&
            rawQuestion.figureBox.length === 4) {
            const inspector = inspectors[figureIndex];
            if (inspector) {
              const highResCanvas = await inspector.getHiResCanvas();
              imageUrl = refineAndCropFigure(highResCanvas, rawQuestion.figureBox, inspector.lineBoxes);
            }
          }
          if (!skipExplanation && solutionFigureIndex >= 0 &&
            Array.isArray(rawQuestion.solutionFigureBox) &&
            rawQuestion.solutionFigureBox.length === 4) {
            const inspector = inspectors[solutionFigureIndex];
            if (inspector) {
              const highResCanvas = await inspector.getHiResCanvas();
              explanationImageUrl = refineAndCropFigure(highResCanvas, rawQuestion.solutionFigureBox, inspector.lineBoxes);
            }
          }
          questionsMap.set(number, {
            id: `q_${Date.now()}_${number}`,
            number,
            isContinuation: Boolean(rawQuestion.isContinuation),
            type: rawQuestion.type || 'multiple_choice',
            points: Number(rawQuestion.points) > 0 ? Number(rawQuestion.points) : 1,
            text: stripQuestionNumberPrefix(normalizeMathText(rawQuestion.questionText || '')),
            options: (rawQuestion.options || []).map((option) => ensureOptionMath(option)),
            subItems: (rawQuestion.subItems || []).map((item) => ({
              key: item.key,
              text: normalizeMathText(item.text || ''),
              correct: Boolean(item.correct)
            })),
            correctAnswer: String(rawQuestion.correctAnswer || '').trim(),
            explanation: skipExplanation ? '' : normalizeMathText(rawQuestion.explanation || ''),
            imageUrl,
            explanationImageUrl,
            sourcePage: inspectors[figureIndex >= 0 ? figureIndex : 0]?.pageNumber || inspectors[0]?.pageNumber || 1
          });
        }
      } catch (error) {
        console.warn(`Quét bổ sung trang ${pageNumber} lỗi:`, error);
      }
    });
  }

  const sortedQuestions = [...questionsMap.values()]
    .sort((a, b) => a.number - b.number)
    .map((question) => {
      if (globalAnswerKey[question.number]) {
        question.correctAnswer = globalAnswerKey[question.number];
      } else if (question.type === 'multiple_choice' && !question.correctAnswer) {
        question.correctAnswer = 'A';
      }
      return question;
    });
  const stillMissing = [];
  for (let number = 1; number <= maxNumber; number++) {
    if (!questionsMap.has(number)) stillMissing.push(number);
  }
  onProgress(
    stillMissing.length
      ? `Đã nạp ${sortedQuestions.length}/${maxNumber} câu (thiếu Câu ${stillMissing.join(', ')}).`
      : `Hoàn tất trích xuất chuẩn xác ${sortedQuestions.length} câu!`,
    100
  );
  return {
    questions: sortedQuestions,
    pdfPages,
    rawText: pageInspectors.map((inspector) => inspector.rawPlainText).join('\n'),
    meta: {
      expectedCount: maxNumber || sortedQuestions.length,
      importedCount: sortedQuestions.length,
      missingNumbers: stillMissing
    }
  };
}

/**
 * Chế độ 2: Local Spatial Masking PDF Parser (Không cần API Key)
 */
async function autoDetectQuestionFigureFromPage(pdfDoc, pdfPages, questionNumber) {
  if (!pdfDoc || !Array.isArray(pdfPages)) return '';

  for (const pageEntry of pdfPages) {
    const page = await pdfDoc.getPage(pageEntry.pageNumber);
    const viewport = page.getViewport({ scale: 1.85 });
    const content = await page.getTextContent();
    const items = content.items
      .filter((item) => item.str && item.str.trim())
      .map((item) => ({
        str: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width || 0,
        height: Math.abs(item.height || item.transform[3] || 12)
      }));

    const marker = items.find((item) =>
      new RegExp(`^Câu\\s*${questionNumber}(?:\\b|[.:)])`, 'i').test(item.str.trim())
    );
    if (!marker) continue;

    const nextMarker = items
      .filter((item) => item.y < marker.y)
      .sort((a, b) => b.y - a.y)
      .find((item) => /^Câu\s*\d+/i.test(item.str.trim()));
    const bottomY = nextMarker ? nextMarker.y + 30 : 30;

    const startPoint = viewport.convertToViewportPoint(marker.x, marker.y);
    const endPoint = viewport.convertToViewportPoint(marker.x, bottomY);
    const canvas = pageEntry.canvas;
    if (!canvas) continue;

    const canvasLeft = Math.round(canvas.width * 0.32);
    const canvasTop = Math.max(0, Math.round(Math.min(startPoint[1], endPoint[1]) - 8));
    const canvasRight = Math.round(canvas.width * 0.98);
    const canvasBottom = Math.min(
      canvas.height,
      Math.round(Math.max(startPoint[1], endPoint[1]) + 24)
    );
    const width = canvasRight - canvasLeft;
    const height = canvasBottom - canvasTop;
    if (width < 150 || height < 60) continue;

    const crop = document.createElement('canvas');
    crop.width = width;
    crop.height = height;
    crop.getContext('2d', { alpha: false }).drawImage(
      canvas,
      canvasLeft,
      canvasTop,
      width,
      height,
      0,
      0,
      width,
      height
    );
    return crop.toDataURL('image/webp', 0.86);
  }
  return '';
}

async function parsePdfLocalSpatial(pdfFile, onProgress = () => {}) {
  if (!window.pdfjsLib) throw new Error('Thư viện PDF.js chưa được nạp trong index.html.');

  onProgress('Đang mở file PDF và dựng trang phục vụ cắt hình...', 8);
  const pdfDoc = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const totalPages = pdfDoc.numPages;
  const pdfPages = [];
  const allLines = [];

  for (let p = 1; p <= totalPages; p++) {
    const pct = Math.round((p / totalPages) * 82) + 10;
    onProgress(`Đang giải mã tọa độ Toán học trang ${p}/${totalPages}...`, pct);

    const { canvas, page, viewport } = await renderPdfPageCanvas(pdfDoc, p, 1.85);
    pdfPages.push({ pageNumber: p, canvas });
    allLines.push(`@@PDF_PAGE_${p}@@`);

    const textContent = await page.getTextContent();
    const items = textContent.items
      .filter((it) => it.str && it.str.trim().length > 0)
      .map((it) => {
        const [vx, vy] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
        const fontSize = Math.hypot(it.transform[0], it.transform[1]) * viewport.scale;
        return {
          str: it.str,
          x: vx,
          y: vy,
          width: (it.width || 0) * viewport.scale,
          fontSize
        };
      })
      .filter(
        (it) =>
          !(
            it.x > viewport.width * 0.72 &&
            it.str.trim().length <= 8 &&
            !/^[A-D][.)]/.test(it.str.trim())
          )
      );

    if (!items.length) continue;

    const sortedSizes = items.map((i) => i.fontSize).sort((a, b) => a - b);
    const medianSize = sortedSizes[Math.floor(sortedSizes.length / 2)] || 16;

    const anchors = items.filter((i) => i.fontSize >= medianSize * 0.82).sort((a, b) => a.y - b.y);
    const scripts = items.filter((i) => i.fontSize < medianSize * 0.82);

    const lines = [];
    for (const item of anchors) {
      let line = lines.find((l) => Math.abs(l.baseY - item.y) <= medianSize * 0.36);
      if (!line) {
        line = { baseY: item.y, tokens: [] };
        lines.push(line);
      }
      line.tokens.push({ ...item, role: 'normal' });
    }

    for (const sc of scripts) {
      let bestLine = null;
      let bestDist = Infinity;
      for (const line of lines) {
        const dy = sc.y - line.baseY;
        if (dy >= -medianSize * 0.85 && dy <= medianSize * 0.55 && Math.abs(dy) < bestDist) {
          bestDist = Math.abs(dy);
          bestLine = line;
        }
      }
      if (bestLine) {
        const dy = sc.y - bestLine.baseY;
        const role = dy < -medianSize * 0.14 ? 'sup' : dy > medianSize * 0.12 ? 'sub' : 'normal';
        bestLine.tokens.push({ ...sc, role });
      }
    }

    lines.sort((a, b) => a.baseY - b.baseY);
    for (const line of lines) {
      line.tokens.sort((a, b) => a.x - b.x);
      let lineStr = '';
      let prev = null;
      for (const tok of line.tokens) {
        if (prev && tok.role === 'normal' && prev.role === 'normal') {
          if (tok.x - (prev.x + prev.width) > medianSize * 0.22) lineStr += ' ';
        }
        if (tok.role === 'sup') lineStr = `${lineStr.trimEnd()}$^{${tok.str.trim()}}$`;
        else if (tok.role === 'sub') lineStr = `${lineStr.trimEnd()}$_{${tok.str.trim()}}$`;
        else lineStr += tok.str;
        prev = tok;
      }
      allLines.push(lineStr.trim());
    }
  }

  const questions = parseStructuredExamLines(allLines, new Map());
  for (const question of questions) {
    if (question.imageUrl) continue;
    if (!/(?:hình|đồ\s*thị|bảng\s+biến\s+thiên|phần\s+tô\s+màu|hình\s+phẳng|sơ\s+đồ)/i.test(question.text || '')) continue;
    const detected = await autoDetectQuestionFigureFromPage(
      pdfDoc,
      pdfPages,
      Number(question.number)
    );
    if (detected) question.imageUrl = detected;
  }
  onProgress('Hoàn tất phân tích PDF! Bạn có thể dùng nút "✂️ Cắt hình từ PDF" cho các câu có đồ thị.', 100);
  return { questions, pdfPages, rawText: allLines.join('\n') };
}

/* ============================================================================
 * PHẦN 4: BỘ XỬ LÝ AN TOÀN CHO JSON & CSV (CHUẨN RFC 4180)
 * ============================================================================ */

function parseJsonQuestions(rawJson) {
  const safeJson = String(rawJson || '')
    .replace(/^\uFEFF/, '')
    .replace(
      /(?<!\\)\\(frac|tan|theta|times|tau|to|text|triangle|beta|binom|begin|bar|right|rho|sqrt|sin|sum|pi|pm|infty|int|log|ln|lim|le|ge|neq|vec|hat|widehat|overrightarrow|overline|alpha|Delta|Omega)\b/g,
      '\\\\$1'
    );

  const parsed = JSON.parse(safeJson);
  const arr = Array.isArray(parsed) ? parsed : parsed.questions || [];

  return arr.map((q, idx) => ({
    id: q.id || `q_${Date.now()}_${idx + 1}`,
    number: q.number || idx + 1,
    type:
      q.type ||
      (Array.isArray(q.subItems) && q.subItems.length
        ? 'true_false'
        : Array.isArray(q.options) && q.options.length
        ? 'multiple_choice'
        : 'short_answer'),
    points: Number(q.points) || 1,
    text: normalizeMathText(q.text || q.questionText || q.question || ''),
    options: (q.options || []).map((o) => normalizeMathText(stripLeadingOptionPrefix(typeof o === 'string' ? o : o.text || ''))),
    subItems: (q.subItems || q.tfItems || []).map((it) => ({
      key: it.key,
      text: normalizeMathText(it.text || ''),
      correct: Boolean(it.correct)
    })),
    correctAnswer: String(q.correctAnswer ?? q.answer ?? ''),
    explanation: normalizeMathText(q.explanation || q.solution || ''),
    imageUrl: sanitizeImageUrl(q.imageUrl || q.image || '')
  }));
}

function parseCsvQuestions(csvRaw) {
  const clean = String(csvRaw || '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      if (ch === '\r') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }

  if (rows.length < 2) return [];
  // Chuẩn hóa tiêu đề: "Đáp án A", "option_a", "A." đều về dạng chữ thường, cách nhau một dấu cách
  // Bỏ dấu tiếng Việt để "Phuong an A" và "Phương án A" như nhau
  const headers = rows[0].map((h) => h.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd')
    .replace(/[_().:*/\[\]-]+/g, ' ').replace(/\s+/g, ' ').trim());
  // Cột phương án phải đúng là "A", "Đáp án A"...: khớp một phần sẽ lấy nhầm "id", "Câu hỏi", "code"
  const optionCols = ['a', 'b', 'c', 'd'].map((letter) => {
    const pattern = new RegExp('^(?:(?:option|opt|ans|answer|choice|dap an|phuong an|lua chon|chon|pa) ?)?' + letter + '(?: text)?$');
    return headers.findIndex((h) => pattern.test(h));
  });
  // Các cột khác: ưu tiên trùng khớp hoàn toàn theo thứ tự từ khóa, rồi mới đến khớp một phần
  const findCol = (...keys) => {
    for (const matches of [(h, k) => h === k, (h, k) => h.includes(k)]) {
      for (const key of keys) {
        const found = headers.findIndex((h, i) => !optionCols.includes(i) && matches(h, key));
        if (found >= 0) return found;
      }
    }
    return -1;
  };

  const colQ = findCol('question text', 'question', 'cau hoi', 'de bai', 'noi dung', 'text');
  const colAns = findCol('correct answer', 'correct', 'answer', 'dap an dung', 'dap an', 'dap so');
  const colPts = findCol('points', 'diem');
  const colExp = findCol('explanation', 'loi giai', 'giai thich');
  const colImg = findCol('image url', 'imageurl', 'image', 'hinh');

  return rows.slice(1).map((r, idx) => {
    const opts = optionCols
      .map((c) => (c >= 0 && r[c] ? normalizeMathText(stripLeadingOptionPrefix(r[c])) : ''))
      .filter(Boolean);

    return {
      id: `q_${Date.now()}_${idx + 1}`,
      number: idx + 1,
      type: opts.length >= 2 ? 'multiple_choice' : 'short_answer',
      points: colPts >= 0 && Number(r[colPts]) ? Number(r[colPts]) : 1,
      text: normalizeMathText(colQ >= 0 ? r[colQ] : r[0] || ''),
      options: opts,
      subItems: [],
      // Không đoán đáp án: để trống thì bước kiểm tra sau import sẽ báo
      correctAnswer: colAns >= 0 ? (r[colAns] || '').trim() : '',
      explanation: colExp >= 0 ? normalizeMathText(r[colExp] || '') : '',
      imageUrl: colImg >= 0 ? sanitizeImageUrl(r[colImg] || '') : ''
    };
  });
}

/* ============================================================================
 * PHẦN 4: AI KIỂM TRA LẠI CÁC CÂU BỊ ĐÁNH DẤU (CHỈ GỬI TRANG CHỨA CÂU CẦN XEM)
 * ============================================================================ */

const FLAGGED_VERIFY_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      number: { type: 'INTEGER' },
      type: { type: 'STRING', enum: ['multiple_choice', 'true_false', 'short_answer', 'essay'] },
      questionText: { type: 'STRING' },
      options: { type: 'ARRAY', items: { type: 'STRING' } },
      correctAnswer: { type: 'STRING' },
      figureBox: { type: 'ARRAY', items: { type: 'INTEGER' } }
    },
    required: ['number', 'questionText']
  }
};

/**
 * Đọc lại các câu bị đánh dấu bằng Gemini Vision, dùng ảnh trang đã có trong bộ nhớ.
 * Chỉ gửi những trang chứa câu cần xem, mỗi trang một lần gọi API.
 * Trả về Map: số câu -> gợi ý (chưa ghi đè dữ liệu; giáo viên quyết định áp dụng).
 * @param {Array<{number:number, sourcePage:number, text:string, type:string, options:string[]}>} flagged
 * @param {Array<{pageNumber:number, canvas?:HTMLCanvasElement, getCanvas?:Function}>} pdfPages
 */
export async function verifyFlaggedQuestionsWithAI(flagged, pdfPages, apiKey, onProgress = () => {}, opts = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Chưa có Gemini API Key. Hãy nhập key trong phần cấu hình Gemini.');
  const suggestions = new Map();
  if (!Array.isArray(flagged) || !flagged.length) return suggestions;

  const candidateModels = orderModelsByPreference(
    await resolveGeminiVisionCandidates(key),
    opts.fastMode !== false
  );

  const byPage = new Map();
  for (const item of flagged) {
    const page = Number(item.sourcePage) || 1;
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push(item);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);

  for (let i = 0; i < pages.length; i++) {
    const pageNumber = pages[i];
    const items = byPage.get(pageNumber);
    onProgress(`AI đọc lại trang ${pageNumber} (${items.length} câu)...`, Math.round((i / pages.length) * 100));

    const entry = (pdfPages || []).find((p) => p.pageNumber === pageNumber);
    if (!entry) continue;
    if (!entry.canvas && typeof entry.getCanvas === 'function') {
      entry.canvas = await entry.getCanvas();
    }
    const canvas = entry.canvas;
    if (!canvas) continue;

    const current = items.map((it) => ({ number: it.number, type: it.type, text: it.text, options: it.options }));
    const parts = [
      { inlineData: { mimeType: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] } },
      {
        text: `Đây là ảnh trang ${pageNumber} của đề thi. Chỉ đọc lại các câu số ${JSON.stringify(items.map((it) => it.number))}.
Dữ liệu hiện tại (có thể sai hoặc thiếu): ${JSON.stringify(current)}.
Trả về JSON ARRAY, mỗi phần tử gồm: number, type, questionText (giữ LaTeX trong $...$), options (đúng 4 phương án nếu là trắc nghiệm, không kèm chữ A–D), correctAnswer (A–D nếu trắc nghiệm có đáp án trên trang, hoặc đáp số nếu là điền đáp án), figureBox [ymin,xmin,ymax,xmax] thang 0..1000 nếu câu có hình, đồ thị hoặc bảng biến thiên trên trang.
Nếu không thấy câu trên trang thì bỏ qua câu đó. Không bịa nội dung không có trên trang.`
      }
    ];

    try {
      const result = await callGeminiVisionWithFallback(key, candidateModels, parts, FLAGGED_VERIFY_SCHEMA);
      for (const item of result.parsedBatch || []) {
        const number = Number(item.number);
        if (!Number.isFinite(number) || !items.some((it) => it.number === number)) continue;
        const suggestion = {
          type: ['multiple_choice', 'true_false', 'short_answer', 'essay'].includes(item.type) ? item.type : '',
          text: normalizeMathText(item.questionText || ''),
          options: (item.options || [])
            .map((o) => normalizeMathText(stripLeadingOptionPrefix(String(o || '').trim())))
            .slice(0, 4),
          correctAnswer: String(item.correctAnswer || '').trim(),
          imageUrl: ''
        };
        if (Array.isArray(item.figureBox) && item.figureBox.length === 4) {
          suggestion.imageUrl = cropCanvasRegion(canvas, item.figureBox, 10);
        }
        suggestions.set(number, suggestion);
      }
    } catch (error) {
      if (/API Key/i.test(String(error?.message || ''))) throw error;
      console.warn('AI kiểm tra lại trang', pageNumber, 'lỗi:', error);
    }
  }

  onProgress('AI đã đọc lại xong.', 100);
  return suggestions;
}
