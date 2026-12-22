// pdf.js 4.10.38 (ESM), tự host trong public/vendor
const PDFJS_BASE = new URL('../vendor/pdfjs-4.10.38/build/', import.meta.url).href;

import { compressImageToWebp, escapeHtml } from './ui-helpers.js';

const OMML_SYMBOL_MAP = {
  'α': '\\alpha ', 'β': '\\beta ', 'γ': '\\gamma ', 'δ': '\\delta ',
  'θ': '\\theta ', 'π': '\\pi ', 'ω': '\\omega ', 'Δ': '\\Delta ',
  'Ω': '\\Omega ', '∞': '\\infty ', '≤': '\\le ', '≥': '\\ge ',
  '≠': '\\neq ', '±': '\\pm ', '∓': '\\mp ', '×': '\\times ',
  '⋅': '\\cdot ', '÷': '\\div ', '∫': '\\int ', '∑': '\\sum ',
  '∏': '\\prod ', '∈': '\\in ', '∉': '\\notin ', '⊂': '\\subset ',
  '∪': '\\cup ', '∩': '\\cap ', '∀': '\\forall ', '∃': '\\exists ',
  'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}',
  '→': '\\to ', '⇒': '\\Rightarrow ', '⇔': '\\Leftrightarrow ',
  '⊥': '\\perp ', '−': '-'
};

function xmlTag(node) {
  return node?.localName || node?.nodeName?.split(':').pop() || '';
}

function xmlChild(parent, tag) {
  return [...(parent?.children || [])].find((node) => xmlTag(node) === tag) || null;
}

function xmlChildren(parent, tag) {
  return [...(parent?.children || [])].filter((node) => xmlTag(node) === tag);
}

function xmlAttr(node, name) {
  if (!node?.attributes) return '';
  return [...node.attributes].find((attribute) =>
    (attribute.localName || attribute.name.split(':').pop()) === name
  )?.value || '';
}

function ommlNodeToLatex(node) {
  if (!node) return '';
  const tag = xmlTag(node);
  const joinChildren = () => [...node.childNodes].map(ommlNodeToLatex).join('');
  const childText = (name) => ommlNodeToLatex(xmlChild(node, name)).trim();

  switch (tag) {
    case 'r':
      return [...node.children]
        .filter((child) => xmlTag(child) === 't')
        .map((child) => Object.entries(OMML_SYMBOL_MAP).reduce(
          (text, [symbol, command]) => text.replaceAll(symbol, command),
          child.textContent || ''
        ))
        .join('');
    case 'f':
      return `\\frac{${childText('num')}}{${childText('den')}}`;
    case 'rad': {
      const hidden = xmlAttr(xmlChild(xmlChild(node, 'radPr'), 'degHide'), 'val') !== '0';
      const degree = childText('deg');
      return !hidden && degree ? `\\sqrt[${degree}]{${childText('e')}}` : `\\sqrt{${childText('e')}}`;
    }
    case 'sSup':
      return `{${childText('e')}}^{${childText('sup')}}`;
    case 'sSub':
      return `{${childText('e')}}_{${childText('sub')}}`;
    case 'sSubSup':
      return `{${childText('e')}}_{${childText('sub')}}^{${childText('sup')}}`;
    case 'nary': {
      const symbol = xmlAttr(xmlChild(xmlChild(node, 'naryPr'), 'chr'), 'val') || '∫';
      let result = OMML_SYMBOL_MAP[symbol]?.trim() || '\\int';
      const lower = childText('sub');
      const upper = childText('sup');
      if (lower) result += `_{${lower}}`;
      if (upper) result += `^{${upper}}`;
      return `${result} ${childText('e')}`;
    }
    case 'd': {
      const properties = xmlChild(node, 'dPr');
      const start = xmlAttr(xmlChild(properties, 'begChr'), 'val') || '(';
      const end = xmlAttr(xmlChild(properties, 'endChr'), 'val') || ')';
      return `\\left${start} ${xmlChildren(node, 'e').map(ommlNodeToLatex).join(', ')} \\right${end}`;
    }
    case 'eqArr':
      return `\\begin{aligned}${xmlChildren(node, 'e').map(ommlNodeToLatex).join(' \\\\ ')}\\end{aligned}`;
    case 'm':
      return `\\begin{matrix}${xmlChildren(node, 'mr').map((row) =>
        xmlChildren(row, 'e').map(ommlNodeToLatex).join(' & ')
      ).join(' \\\\ ')}\\end{matrix}`;
    case 'func': {
      let name = childText('fName');
      if (['sin', 'cos', 'tan', 'cot', 'ln', 'log', 'lim', 'max', 'min'].includes(name)) {
        name = `\\${name}`;
      }
      return `${name} ${childText('e')}`;
    }
    case 'limLow':
      return `${childText('e')}_{${childText('lim')}}`;
    case 'acc': {
      const mark = xmlAttr(xmlChild(xmlChild(node, 'accPr'), 'chr'), 'val');
      const base = childText('e');
      if (mark === '^' || mark === '̂') return base.length > 1 ? `\\widehat{${base}}` : `\\hat{${base}}`;
      if (mark === '-' || mark === '̅') return `\\overline{${base}}`;
      return base.length > 1 ? `\\overrightarrow{${base}}` : `\\vec{${base}}`;
    }
    case 'bar':
      return `\\overline{${childText('e')}}`;
    case 'groupChr':
      return `{${childText('e')}}`;
    default:
      return joinChildren();
  }
}

function parseDocxParagraph(paragraph, onMedia) {
  let output = '';
  const walk = (node) => {
    const tag = xmlTag(node);
    if (tag === 'oMath' || tag === 'oMathPara') {
      const latex = ommlNodeToLatex(node).replace(/\s+/g, ' ').trim();
      if (latex) output += ` $${latex}$ `;
      return;
    }
    if (tag === 'r') {
      const vertical = xmlAttr(xmlChild(xmlChild(node, 'rPr'), 'vertAlign'), 'val');
      let text = '';
      [...node.children].forEach((child) => {
        const childTag = xmlTag(child);
        if (childTag === 't') text += child.textContent || '';
        else if (childTag === 'tab') text += ' ';
        else if (childTag === 'br') text += '\n';
        else if (childTag === 'drawing' || childTag === 'pict' || childTag === 'object') walk(child);
      });
      if (text) {
        if (vertical === 'superscript') output = `${output.trimEnd()}$^{${text.trim()}}$`;
        else if (vertical === 'subscript') output = `${output.trimEnd()}$_{${text.trim()}}$`;
        else output += text;
      }
      return;
    }
    if (tag === 'blip' || tag === 'imagedata') {
      const relationshipId = xmlAttr(node, 'embed') || xmlAttr(node, 'id');
      if (relationshipId) output += onMedia(relationshipId);
      return;
    }
    [...node.childNodes].forEach(walk);
  };
  [...paragraph.childNodes].forEach(walk);
  return output.replace(/[ \t]+/g, ' ').trim();
}

async function extractDocxData(file, onProgress = () => {}) {
  if (!window.JSZip) throw new Error('Thư viện JSZip chưa được tải. Vui lòng làm mới trang rồi thử lại.');
  onProgress('Đang giải nén cấu trúc XML và công thức Word...');
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const parser = new DOMParser();
  const relationshipsFile = zip.file('word/_rels/document.xml.rels');
  const media = new Map();

  if (relationshipsFile) {
    const relationships = parser.parseFromString(await relationshipsFile.async('string'), 'application/xml');
    const relationshipNodes = [...relationships.getElementsByTagName('Relationship')];
    for (const relationship of relationshipNodes) {
      const id = relationship.getAttribute('Id');
      const target = relationship.getAttribute('Target') || '';
      const type = relationship.getAttribute('Type') || '';
      if (!id || !target || !type.includes('/image')) continue;
      const path = target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`;
      const entry = zip.file(path);
      if (!entry) continue;
      onProgress(`Đang tối ưu hình ảnh ${path.split('/').pop()}...`);
      const webp = await compressImageToWebp(await entry.async('blob'), 1100, 0.9);
      media.set(id, webp);
    }
  }

  const documentEntry = zip.file('word/document.xml');
  if (!documentEntry) throw new Error('File Word không hợp lệ: thiếu word/document.xml.');
  const documentXml = parser.parseFromString(await documentEntry.async('string'), 'application/xml');
  const body = documentXml.getElementsByTagNameNS('*', 'body')[0];
  if (!body) throw new Error('File Word không có nội dung.');
  const lines = [];
  const answerKey = {};
  const onMedia = (relationshipId) => {
    const image = media.get(relationshipId);
    return image ? `\nHình: ${image}\n` : '';
  };

  [...body.childNodes].forEach((node) => {
    const tag = xmlTag(node);
    if (tag === 'p') {
      const text = parseDocxParagraph(node, onMedia);
      if (text) lines.push(text);
    } else if (tag === 'tbl') {
      const rows = xmlChildren(node, 'tr').map((row) =>
        xmlChildren(row, 'tc').map((cell) =>
          xmlChildren(cell, 'p').map((paragraph) => parseDocxParagraph(paragraph, onMedia))
            .filter(Boolean).join('<br>')
        )
      );
      if (!rows.length) return;
      const flatCells = rows.flat().map((cell) =>
        cell.replace(/<br>/g, ' ').replace(/<[^>]*>/g, '').replace(/\$/g, '').trim()
      );
      const pairs = [];
      flatCells.forEach((cell) => {
        const direct = cell.match(/^(\d+)\s*[.:\-)]\s*([A-D])$/i);
        if (direct) pairs.push([Number(direct[1]), direct[2].toUpperCase()]);
      });
      rows.forEach((row) => {
        if (/^\d+$/.test(row[0]) && /^[A-D]$/i.test(row[1])) {
          pairs.push([Number(row[0]), row[1].toUpperCase()]);
        }
      });
      if (pairs.length >= 1) {
        pairs.forEach(([number, answer]) => {
          answerKey[number] = answer;
        });
        return;
      }
      const table = `<table class="math-table"><tbody>${rows.map((row, rowIndex) =>
        `<tr>${row.map((cell) => `<${rowIndex === 0 ? 'th' : 'td'}>${escapeHtml(cell)}</${rowIndex === 0 ? 'th' : 'td'}>`).join('')}</tr>`
      ).join('')}</tbody></table>`;
      lines.push(table);
    }
  });

  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('File Word không chứa nội dung văn bản có thể đọc.');
  onProgress('Đang ghép câu hỏi, bảng và hình minh họa từ Word...');
  return { text, pages: [], answerKey };
}

function renderOptionExpression(values, baseline) {
  const consumed = new Set();
  const fractions = [];
  const denominatorItems = values.filter((item) => item.y < baseline - 6);

  for (const denominatorItem of denominatorItems) {
    if (consumed.has(denominatorItem)) continue;
    const nearbyDenominator = denominatorItems.filter((item) =>
      item.x >= denominatorItem.x - 12 && item.x <= denominatorItem.x + 52
    );
    const numerator = values.filter((item) =>
      item.y > baseline + 3 &&
      item.x + item.width >= denominatorItem.x - 6 &&
      item.x <= Math.max(...nearbyDenominator.map((part) => part.x + part.width)) + 18
    );
    if (!numerator.length) continue;

    const numeratorText = renderExpressionItems(numerator, baseline);
    const denominatorText = renderExpressionItems(nearbyDenominator, baseline);
    if (!numeratorText || !denominatorText) continue;
    numerator.forEach((item) => consumed.add(item));
    nearbyDenominator.forEach((item) => consumed.add(item));
    fractions.push({
      x: Math.min(...numerator.map((item) => item.x), denominatorItem.x),
      text: `\\frac{${numeratorText}}{${denominatorText}}`
    });
  }

  const mainItems = values.filter((item) => !consumed.has(item));
  const parts = [];
  let cursor = 0;
  const sortedFractions = fractions.sort((a, b) => a.x - b.x);
  for (const fraction of sortedFractions) {
    const before = mainItems.filter((item) => item.x < fraction.x && item.x >= cursor);
    const beforeText = renderExpressionItems(before, baseline);
    if (beforeText) parts.push(beforeText);
    parts.push(fraction.text);
    cursor = fraction.x + 1;
  }
  const afterText = renderExpressionItems(mainItems.filter((item) => item.x >= cursor), baseline);
  if (afterText) parts.push(afterText);
  return parts.length ? `$${parts.join('')}$` : '';
}

function renderExpressionItems(items, baseline) {
  const sorted = [...items].sort((a, b) => a.x - b.x || b.y - a.y);
  const tokens = [];
  let pendingRoot = false;
  for (const item of sorted) {
    const text = item.text.trim();
    if (!text) continue;
    if (text === '√') {
      pendingRoot = true;
      continue;
    }
    if (item.height < 11 && item.y > baseline + 3 && tokens.length) {
      const previous = tokens[tokens.length - 1];
      previous.sup = `${previous.sup || ''}${text}`;
      continue;
    }
    if (item.height < 11 && item.y < baseline - 3 && tokens.length) {
      const previous = tokens[tokens.length - 1];
      previous.sub = `${previous.sub || ''}${text}`;
      continue;
    }
    if (pendingRoot) {
      tokens.push({ text: `\\sqrt{${text}}`, x: item.x });
      pendingRoot = false;
    } else {
      tokens.push({ text, x: item.x });
    }
  }
  return tokens.map((token) => {
    let value = token.text;
    if (token.sub) value += `_{${token.sub}}`;
    if (token.sup) value += `^{${token.sup}}`;
    return value;
  }).join('')
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/−/g, '-')
    .replace(/′/g, '\\prime')
    .replace(/∞/g, '\\infty')
    .replace(/π/g, '\\pi ')
    .replace(/∫/g, '\\int ')
    .replace(/≤/g, '\\le ')
    .replace(/≥/g, '\\ge ')
    .replace(/≠/g, '\\ne ')
    .replace(/cos(?=[A-Za-z(])/g, '\\cos ')
    .replace(/sin(?=[A-Za-z(])/g, '\\sin ')
    .replace(/ln(?=[A-Za-z(])/g, '\\ln ');
}

function normalizePdfMathItems(items) {
  const removed = new Set();
  const additions = [];

  for (const integral of items.filter((item) => item.text.trim() === '∫')) {
    const baseline = items
      .filter((item) =>
        item.text.trim() &&
        item.x > integral.x &&
        item.x < integral.x + 45 &&
        item.y < integral.y &&
        item.y > integral.y - 30 &&
        item.height >= 11
      )
      .sort((a, b) => Math.abs((a.y - integral.y) + 16) - Math.abs((b.y - integral.y) + 16))[0];
    if (!baseline) continue;
    const upper = items.filter((item) =>
      item !== integral &&
      item.x > integral.x + 5 &&
      item.x <= integral.x + 28 &&
      item.y > baseline.y + 3 &&
      item.y <= integral.y + 8
    );
    const lower = items.filter((item) =>
      item !== integral &&
      item.x >= integral.x + 2 &&
      item.x <= integral.x + 24 &&
      item.y < baseline.y - 3 &&
      item.y >= baseline.y - 16
    );
    if (!upper.length) continue;
    const upperGroups = [...upper].sort((a, b) => b.y - a.y);
    const upperText = upperGroups.length >= 2 &&
      Math.abs(upperGroups[0].x - upperGroups[1].x) < 4 &&
      upperGroups[0].y - upperGroups[1].y > 4
      ? `\\frac{${upperGroups[0].text.trim()}}{${upperGroups[1].text.trim()}}`
      : renderExpressionItems(upper, baseline.y);
    const lowerText = renderExpressionItems(lower, baseline.y);
    upper.forEach((item) => removed.add(item));
    lower.forEach((item) => removed.add(item));
    removed.add(integral);
    additions.push({
      ...integral,
      x: integral.x,
      y: baseline.y,
      height: 13,
      text: `\\int_{${lowerText}}^{${upperText}}`
    });
  }

  for (const equals of items.filter((item) => item.text.trim() === '=' && !removed.has(item))) {
    const baseline = equals.y;
    const rightText = items.find((item) =>
      item.y === baseline &&
      item.x > equals.x + 15 &&
      /\s/.test(item.text.trim()) &&
      /[a-zà-ỹ]/i.test(item.text)
    );
    const right = rightText?.x || equals.x + 75;
    const upper = items.filter((item) =>
      !removed.has(item) &&
      item.x > equals.x + 4 &&
      item.x < right &&
      item.y > baseline + 5 &&
      item.y < baseline + 16
    );
    const lower = items.filter((item) =>
      !removed.has(item) &&
      item.x > equals.x + 4 &&
      item.x < right &&
      item.y < baseline - 5 &&
      item.y > baseline - 16
    );
    if (!upper.length || !lower.length) continue;
    const upperRange = [Math.min(...upper.map((item) => item.x)), Math.max(...upper.map((item) => item.x + item.width))];
    const lowerRange = [Math.min(...lower.map((item) => item.x)), Math.max(...lower.map((item) => item.x + item.width))];
    const overlap = Math.min(upperRange[1], lowerRange[1]) - Math.max(upperRange[0], lowerRange[0]);
    if (overlap < 8) continue;
    upper.forEach((item) => removed.add(item));
    lower.forEach((item) => removed.add(item));
    additions.push({
      ...equals,
      x: Math.min(...upper.map((item) => item.x)),
      text: `\\frac{${renderExpressionItems(upper, baseline)}}{${renderExpressionItems(lower, baseline)}}`
    });
  }

  return items.filter((item) => !removed.has(item)).concat(additions);
}

function extractPdfLines(textItems) {
  const sorted = [...textItems].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    let line = lines.find((candidate) =>
      Math.abs(candidate.y - item.y) <= 12 &&
      (!candidate.items.length ||
        item.x <= candidate.items[candidate.items.length - 1].x + 180)
    );
    if (!line) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.y = line.items.reduce((sum, entry) => sum + entry.y, 0) / line.items.length;
  }

  return lines.map((line) => {
    const items = [...line.items].sort((a, b) => a.x - b.x || b.y - a.y);
    const baseline = [...items]
      .filter((item) => item.height >= 11)
      .map((item) => Math.round(item.y))
      .sort((a, b) =>
        items.filter((item) => Math.round(item.y) === b).length -
        items.filter((item) => Math.round(item.y) === a).length
      )[0] ?? line.y;
    const tokens = [];

    const fractionItems = new Set();
    const upperRows = items.filter((item) => item.y > baseline + 5);
    const lowerRows = items.filter((item) => item.y < baseline - 5);
    for (const lower of lowerRows) {
      const upper = upperRows.find((item) =>
        item.x + item.width >= lower.x - 8 &&
        item.x <= lower.x + lower.width + 8
      );
      if (!upper) continue;
      const numerator = upperRows
        .filter((item) => item.x + item.width >= lower.x - 14 && item.x <= lower.x + lower.width + 14);
      const denominator = lowerRows
        .filter((item) => item.x + item.width >= lower.x - 14 && item.x <= lower.x + lower.width + 14);
      numerator.forEach((item) => fractionItems.add(item));
      denominator.forEach((item) => fractionItems.add(item));
      tokens.push({
        text: `\\frac{${numerator.map((item) => item.text.trim()).join('')}}{${denominator.map((item) => item.text.trim()).join('')}}`,
        x: lower.x,
        latex: true
      });
    }

    for (const item of items) {
      if (fractionItems.has(item)) continue;
      const text = item.text.trim();
      if (!text) continue;
      const scriptDelta = item.y - baseline;
      const previousToken = tokens[tokens.length - 1];
      const canAttachScript = previousToken &&
        /^(?:[A-Za-z0-9πθ]|\\?[A-Za-z][^\\s]*)$/.test(previousToken.text);
      if (scriptDelta > 2.5 && item.height < 11 && canAttachScript) {
        const previous = tokens.pop();
        previous.sup = `${previous.sup || ''}${text}`;
        tokens.push(previous);
      } else if (scriptDelta < -2.5 && item.height < 11 && canAttachScript) {
        const previous = tokens.pop();
        previous.sub = `${previous.sub || ''}${text}`;
        tokens.push(previous);
      } else {
        tokens.push({ text, x: item.x });
      }
    }

    return {
      y: baseline,
      ids: items.map((item) => item.id),
      text: tokens.sort((a, b) => (a.x || 0) - (b.x || 0)).map((token) => {
        let value = token.text;
        if (token.sub) value += `_{${token.sub}}`;
        if (token.sup) value += `^{${token.sup}}`;
        return token.sub || token.sup || token.latex ||
          /\\(?:frac|int|sqrt|pi|infty|cos|sin|log|ln)/.test(value)
          ? `$${value}$`
          : value;
      }).join(' ')
    };
  });
}

function extractStructuredOptions(textItems) {
  const excluded = new Set();
  const blocks = new Map();
  const rows = new Map();

  for (const item of textItems) {
    if (!/^[A-D]\.$/.test(item.text.trim())) continue;
    const rowY = Math.round(item.y);
    if (!rows.has(rowY)) rows.set(rowY, []);
    rows.get(rowY).push(item);
  }

  for (const [rowY, labels] of rows) {
    const ordered = [...labels].sort((a, b) => a.x - b.x);
    const labelRow = ordered.map((item) => item.text.trim()).join('');
    if (!['A.B.C.D.', 'A.B.', 'C.D.'].includes(labelRow)) continue;
    const hasLowerOptionRow = labelRow === 'A.B.' && rows.get(rowY - 23);
    const rowExcluded = new Set();
    const lines = ordered.map((label, index) => {
      const left = label.x - 3;
      const right = ordered[index + 1] ? ordered[index + 1].x - 3 : label.x + 105;
      const values = textItems
        .filter((item) =>
          item.id !== label.id &&
          item.text.trim() &&
          !/^[A-D]\.$/.test(item.text.trim()) &&
          item.x >= left &&
          item.x < right &&
          item.x + (item.width || 0) <= right + 4 &&
          Math.abs(item.y - label.y) <=
            (item.text.trim() === '√' ? 20 : (item.height < 11 ? 15 : 11)) &&
          (!hasLowerOptionRow || item.y >= label.y - 5) &&
          (!hasLowerOptionRow || item.text.trim() !== '√' || item.y > label.y + 5) &&
          !/(?:Câu|Question|Lời giải|Bước|Chọn|Trang)\s*/i.test(item.text)
        )
        .sort((a, b) => b.y - a.y || a.x - b.x);
      values.forEach((value) => rowExcluded.add(value.id));
      rowExcluded.add(label.id);

      const expression = renderOptionExpression(values, label.y);
      return `${label.text.trim()} ${expression}`.trim();
    });
    if (lines.some((line) => line.length <= 3)) continue;
    rowExcluded.forEach((id) => excluded.add(id));
    blocks.set(rowY, lines);
  }
  return { excluded, blocks };
}

function groupQuestionItems(textItems, marker, nextMarker, bottomPdfY) {
  return textItems.filter((item) =>
    item.y <= marker.item.y + 2 &&
    item.y >= bottomPdfY &&
    (!nextMarker || item.y > nextMarker.item.y)
  );
}

function findGraphicBounds(imageData, width, height, questionItems, viewport, scale, offset) {
  const textRects = questionItems.map((item) => {
    const corners = [
      viewport.convertToViewportPoint(item.x - 2, item.y - item.height - 2),
      viewport.convertToViewportPoint(item.x + (item.width || 1) + 2, item.y + 4)
    ];
    return {
      left: Math.min(corners[0][0], corners[1][0]) * scale,
      right: Math.max(corners[0][0], corners[1][0]) * scale,
      top: Math.min(corners[0][1], corners[1][1]) * scale,
      bottom: Math.max(corners[0][1], corners[1][1]) * scale
    };
  });

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let inkPixels = 0;
  const stride = 2;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const pixelOffset = (y * width + x) * 4;
      const red = imageData[pixelOffset];
      const green = imageData[pixelOffset + 1];
      const blue = imageData[pixelOffset + 2];
      if (red > 225 && green > 225 && blue > 225) continue;
      const pageX = x + offset.left;
      const pageY = y + offset.top;
      const inText = textRects.some((textRect) =>
        pageX >= textRect.left && pageX <= textRect.right &&
        pageY >= textRect.top && pageY <= textRect.bottom
      );
      if (inText) continue;
      inkPixels++;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (inkPixels < 80 || maxX < minX || maxY < minY) return null;
  const padding = 12;
  return {
    left: Math.max(0, minX - padding),
    top: Math.max(0, minY - padding),
    right: Math.min(width, maxX + padding),
    bottom: Math.min(height, maxY + padding)
  };
}

function findLargestGraphicComponent(canvas) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const step = 2;
  const columns = Math.ceil(canvas.width / step);
  const rows = Math.ceil(canvas.height / step);
  const occupied = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = column * step;
      const y = row * step;
      const offset = (y * canvas.width + x) * 4;
      if (data[offset] < 210 || data[offset + 1] < 210 || data[offset + 2] < 210) {
        occupied[row * columns + column] = 1;
      }
    }
  }

  const visited = new Uint8Array(occupied.length);
  let best = null;
  for (let start = 0; start < occupied.length; start++) {
    if (!occupied[start] || visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    let cursor = 0;
    let pixels = 0;
    let minX = columns;
    let minY = rows;
    let maxX = 0;
    let maxY = 0;
    while (cursor < queue.length) {
      const index = queue[cursor++];
      const x = index % columns;
      const y = Math.floor(index / columns);
      pixels++;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue;
          const next = ny * columns + nx;
          if (!occupied[next] || visited[next]) continue;
          visited[next] = 1;
          queue.push(next);
        }
      }
    }
    const score =
      pixels *
      (1 + Math.min(maxX - minX, 80)) *
      (1 + Math.min(maxY - minY, 80)) *
      (1 + minX / 12);
    const componentWidth = maxX - minX + 1;
    const componentHeight = maxY - minY + 1;
    if (componentWidth > componentHeight * 6 || componentHeight < 10) continue;
    if (!best || score > best.score) {
      best = {
        score,
        pixels,
        left: minX * step,
        top: minY * step,
        right: Math.min(canvas.width, (maxX + 1) * step),
        bottom: Math.min(canvas.height, (maxY + 1) * step)
      };
    }
  }
  if (!best || best.pixels < 20) return null;
  const padding = 18;
  return {
    left: Math.max(0, best.left - padding),
    top: Math.max(0, best.top - padding),
    right: Math.min(canvas.width, best.right + padding),
    bottom: Math.min(canvas.height, best.bottom + padding)
  };
}

async function extractPdfText(file) {
  const { text } = await extractPdfData(file);
  if (!text.trim()) {
    throw new Error('PDF không chứa văn bản có thể đọc. Hãy dùng PDF có text hoặc chuyển trang thành ảnh sang đề TXT.');
  }
  return text;
}

export async function extractPdfData(file, onProgress = () => {}) {
  const pdfjs = await import(`${PDFJS_BASE}pdf.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}pdf.worker.mjs`;

  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const rows = new Map();
    const rawTextItems = [];

    for (const [itemIndex, item] of content.items.entries()) {
      if (!item.str) continue;
      const y = Math.round(item.transform[5]);
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push({
        id: itemIndex,
        x: item.transform[4],
        text: item.str
      });
      rawTextItems.push({
        id: itemIndex,
        x: item.transform[4],
        y: item.transform[5],
        text: item.str,
        width: item.width || 0,
        height: Math.abs(item.height || item.transform[3] || 12)
      });
    }
    const textItems = normalizePdfMathItems(rawTextItems);

    const structuredOptions = extractStructuredOptions(textItems);
    const pageLines = extractPdfLines(textItems)
      .sort((a, b) => b.y - a.y)
      .flatMap(({ y, ids, text: lineText }) => {
        const excludedCount = ids.filter((id) => structuredOptions.excluded.has(id)).length;
        const items = textItems
          .filter((item) => ids.includes(item.id))
          .sort((a, b) => a.x - b.x);
        const plainLine = items
          .filter((item) => !structuredOptions.excluded.has(item.id))
          .map((item) => item.text.trim())
          .filter(Boolean)
          .join('  ');
        const line = excludedCount ? plainLine : lineText;
        const optionBlock = structuredOptions.blocks.get(Math.round(items[0]?.y || y));
        return [...((line || plainLine) ? [line || plainLine] : []), ...(optionBlock || [])];
      });

    const pageText = pageLines.join('\n');
    let imageUrl = '';
    let questionCrops = [];
    try {
      const viewport = page.getViewport({ scale: 1 });
      const scale = Math.max(1.8, 2);
      const renderViewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(renderViewport.width);
      canvas.height = Math.ceil(renderViewport.height);
      const context = canvas.getContext('2d', { alpha: false });
      await page.render({ canvasContext: context, viewport: renderViewport }).promise;
      imageUrl = canvas.toDataURL('image/webp', 0.86);

      const markers = textItems
        .map((item) => {
          const match = item.text.match(/Câu\s*(\d+)/i);
          return match ? { number: Number(match[1]), item } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.item.y - a.item.y);

      const cropMargin = 10;
      questionCrops = markers.map((marker, index) => {
        const topPdfY = marker.item.y;
        const nextMarker = markers[index + 1];
        const solutionItem = textItems
          .filter((item) =>
            item.y < marker.item.y &&
            (!nextMarker || item.y >= nextMarker.item.y) &&
            /(?:Lời giải|Loi giai|Chọn\s+[A-D])/i.test(item.text)
          )
          .sort((a, b) => b.y - a.y)[0];
        const bottomPdfY = solutionItem ? solutionItem.y + 8 : (nextMarker ? nextMarker.item.y - 18 : 0);
        const topPoint = viewport.convertToViewportPoint(marker.item.x, topPdfY);
        const bottomPoint = viewport.convertToViewportPoint(marker.item.x, bottomPdfY);
        const left = Math.max(0, Math.round((Math.min(topPoint[0], bottomPoint[0]) - cropMargin) * scale));
        const top = Math.max(0, Math.round((Math.min(topPoint[1], bottomPoint[1]) - cropMargin) * scale));
        const right = Math.min(canvas.width, Math.round(canvas.width - (cropMargin * scale)));
        const bottom = Math.min(canvas.height, Math.round((Math.max(topPoint[1], bottomPoint[1]) + 18) * scale));

        const width = Math.max(1, right - left);
        const height = Math.max(1, bottom - top);
        if (height < 25 || width < 100) return null;
        const questionItems = groupQuestionItems(textItems, marker, nextMarker, bottomPdfY);
        const questionText = questionItems.map((item) => item.text).join(' ');
        const referencesVisual = /(?:hình\s+(?:bên|vẽ|dưới|sau)|như\s+hình|đồ\s*thị|đô\s*thị|phần\s+tô\s+màu|biểu\s+đồ|bảng\s+biến\s+thiên|sơ\s+đồ)/i.test(questionText);
        if (!referencesVisual) return null;
        const isTable = /bảng\s+(?:biến\s+thiên|sau|dưới)|bảng\s+như/i.test(questionText);
        const optionItem = questionItems
          .filter((item) => /^A\.$/.test(item.text.trim()))
          .sort((a, b) => b.y - a.y)[0];
        const tableItems = isTable
          ? questionItems.filter((item) => item.y < marker.item.y - 25 && item.y > bottomPdfY + 12)
          : [];
        const tableLeft = tableItems.length ? Math.min(...tableItems.map((item) => item.x)) : 0;
        const tableRight = tableItems.length
          ? Math.max(...tableItems.map((item) => item.x + item.width))
          : 0;
        const cropLeft = isTable
          ? Math.max(0, Math.round((tableLeft - 12) * scale))
          : Math.round(canvas.width * 0.72);
        const cropTop = isTable
          ? Math.max(0, Math.round((viewport.convertToViewportPoint(
              marker.item.x,
              Math.max(...tableItems.map((item) => item.y))
            )[1] - 10) * scale))
          : Math.max(0, top - Math.round(2 * scale));
        const cropRight = isTable
          ? Math.min(canvas.width, Math.round((tableRight + 12) * scale))
          : canvas.width - Math.round(12 * scale);
        const cropBottom = isTable && optionItem
          ? Math.min(
              canvas.height,
              viewport.convertToViewportPoint(marker.item.x, optionItem.y)[1] * scale -
                Math.round(10 * scale)
            )
          : Math.min(
              canvas.height - Math.round(60 * scale),
              bottom - Math.round(8 * scale)
            );
        const cropWidth = cropRight - cropLeft;
        const cropHeight = cropBottom - cropTop;
        if (cropWidth < 45 || cropHeight < 35) return null;

        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = cropWidth;
        cropCanvas.height = cropHeight;
        const cropContext = cropCanvas.getContext('2d', { alpha: false });
        cropContext.drawImage(canvas, cropLeft, cropTop, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
        return {
          number: marker.number,
          pageNumber,
          imageUrl: cropCanvas.toDataURL('image/png'),
          width: cropCanvas.width,
          height: cropCanvas.height
        };
      }).filter(Boolean);
    } catch {
      imageUrl = '';
    }

    pages.push({ number: pageNumber, text: pageText, imageUrl, questionCrops });
    onProgress({ pageNumber, totalPages: pdf.numPages });
  }

  return {
    text: pages.map((page) => page.text).join('\n\n'),
    pages
  };
}

export async function extractDocumentData(file, onProgress) {
  if (!file) throw new Error('Chưa chọn file tài liệu.');
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) {
    const data = await extractPdfData(file, onProgress);
    if (!data.text.trim()) {
      throw new Error('PDF không chứa văn bản có thể đọc. Hãy dùng PDF có text hoặc chuyển trang thành ảnh sang đề TXT.');
    }
    return data;
  }
  if (name.endsWith('.docx')) return extractDocxData(file, onProgress);
  if (name.endsWith('.doc')) {
    throw new Error('File .doc là định dạng Word cũ. Hãy lưu lại thành .docx rồi tải lên.');
  }
  throw new Error('Chỉ hỗ trợ file PDF, DOCX hoặc DOC đã chuyển sang DOCX.');
}

export async function extractDocumentText(file) {
  const data = await extractDocumentData(file);
  return data.text;
}
