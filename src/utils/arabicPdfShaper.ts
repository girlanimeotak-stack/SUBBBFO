/**
 * Pure TypeScript Arabic Contextual Shaper & RTL Visual BiDi Reordering
 * for Searchable Vector PDF Generation (jsPDF + DejaVuSans TTF).
 *
 * Ensures Arabic letters render connected (Presentation Forms-B + Lam-Alef ligatures),
 * mixed numbers/dates/IDs/signed amounts stay left-to-right (e.g. 2026-12-07, -450.00, EXP-2026-0001),
 * and wrapped multi-line cells break in logical reading order before visual RTL shaping.
 */

type FormTuple = [
  isolated: string,
  final: string,
  initial: string | null,
  medial: string | null,
];

const ARABIC_FORMS: Record<string, FormTuple> = {
  '\u0621': ['\uFE80', '\uFE80', null, null], // ء
  '\u0622': ['\uFE81', '\uFE82', null, null], // آ
  '\u0623': ['\uFE83', '\uFE84', null, null], // أ
  '\u0624': ['\uFE85', '\uFE86', null, null], // ؤ
  '\u0625': ['\uFE87', '\uFE88', null, null], // إ
  '\u0626': ['\uFE89', '\uFE8A', '\uFE8B', '\uFE8C'], // ئ
  '\u0627': ['\uFE8D', '\uFE8E', null, null], // ا
  '\u0628': ['\uFE8F', '\uFE90', '\uFE91', '\uFE92'], // ب
  '\u0629': ['\uFE93', '\uFE94', null, null], // ة
  '\u062A': ['\uFE95', '\uFE96', '\uFE97', '\uFE98'], // ت
  '\u062B': ['\uFE99', '\uFE9A', '\uFE9B', '\uFE9C'], // ث
  '\u062C': ['\uFE9D', '\uFE9E', '\uFE9F', '\uFEA0'], // ج
  '\u062D': ['\uFEA1', '\uFEA2', '\uFEA3', '\uFEA4'], // ح
  '\u062E': ['\uFEA5', '\uFEA6', '\uFEA7', '\uFEA8'], // خ
  '\u062F': ['\uFEA9', '\uFEAA', null, null], // د
  '\u0630': ['\uFEAB', '\uFEAC', null, null], // ذ
  '\u0631': ['\uFEAD', '\uFEAE', null, null], // ر
  '\u0632': ['\uFEAF', '\uFEB0', null, null], // ز
  '\u0633': ['\uFEB1', '\uFEB2', '\uFEB3', '\uFEB4'], // س
  '\u0634': ['\uFEB5', '\uFEB6', '\uFEB7', '\uFEB8'], // ش
  '\u0635': ['\uFEB9', '\uFEBA', '\uFEBB', '\uFEBC'], // ص
  '\u0636': ['\uFEBD', '\uFEBE', '\uFEBF', '\uFEC0'], // ض
  '\u0637': ['\uFEC1', '\uFEC2', '\uFEC3', '\uFEC4'], // ط
  '\u0638': ['\uFEC5', '\uFEC6', '\uFEC7', '\uFEC8'], // ظ
  '\u0639': ['\uFEC9', '\uFECA', '\uFECB', '\uFECC'], // ع
  '\u063A': ['\uFECD', '\uFECE', '\uFECF', '\uFED0'], // غ
  '\u0640': ['\u0640', '\u0640', '\u0640', '\u0640'], // ـ Tatweel
  '\u0641': ['\uFED1', '\uFED2', '\uFED3', '\uFED4'], // ف
  '\u0642': ['\uFED5', '\uFED6', '\uFED7', '\uFED8'], // ق
  '\u0643': ['\uFED9', '\uFEDA', '\uFEDB', '\uFEDC'], // ك
  '\u0644': ['\uFEDD', '\uFEDE', '\uFEDF', '\uFEE0'], // ل
  '\u0645': ['\uFEE1', '\uFEE2', '\uFEE3', '\uFEE4'], // م
  '\u0646': ['\uFEE5', '\uFEE6', '\uFEE7', '\uFEE8'], // ن
  '\u0647': ['\uFEE9', '\uFEEA', '\uFEEB', '\uFEEC'], // ه
  '\u0648': ['\uFEED', '\uFEEE', null, null], // و
  '\u0649': ['\uFEEF', '\uFEF0', null, null], // ى
  '\u064A': ['\uFEF1', '\uFEF2', '\uFEF3', '\uFEF4'], // ي
  '\u067E': ['\uFB56', '\uFB57', '\uFB58', '\uFB59'], // پ
  '\u0686': ['\uFB7A', '\uFB7B', '\uFB7C', '\uFB7D'], // چ
  '\u0698': ['\uFB8A', '\uFB8B', null, null], // ژ
  '\u06A9': ['\uFB8E', '\uFB8F', '\uFB90', '\uFB91'], // ک
  '\u06AF': ['\uFB92', '\uFB93', '\uFB94', '\uFB95'], // گ
  '\u06CC': ['\uFBFC', '\uFBFD', '\uFBFE', '\uFBFF'], // ی
};

const LAM_ALEF_LIGATURES: Record<string, [isolated: string, final: string]> = {
  '\u0622': ['\uFEF5', '\uFEF6'], // لآ
  '\u0623': ['\uFEF7', '\uFEF8'], // لأ
  '\u0625': ['\uFEF9', '\uFEFA'], // لإ
  '\u0627': ['\uFEFB', '\uFEFC'], // لا
};

function isCombiningMark(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x064b && code <= 0x065f) || code === 0x0670;
}

function isArabicLetter(ch: string): boolean {
  return Boolean(ARABIC_FORMS[ch]);
}

function connectsToNext(ch: string): boolean {
  const entry = ARABIC_FORMS[ch];
  return Boolean(entry && entry[2] !== null);
}

function connectsToPrev(ch: string): boolean {
  return Boolean(ARABIC_FORMS[ch]);
}

/**
 * Reshapes a pure logical Arabic string (without reversing RTL order)
 * into Presentation Forms-B with Lam-Alef ligatures.
 */
export function reshapeArabicWord(input: string): string {
  // Strip combining marks cleanly before shaping so ligatures don't break in PDF glyph tables
  const chars = Array.from(input).filter((c) => !isCombiningMark(c));
  const out: string[] = [];

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (!isArabicLetter(ch)) {
      out.push(ch);
      i += 1;
      continue;
    }

    const prevCh = i > 0 ? chars[i - 1] : null;
    const prevConnects = Boolean(prevCh && connectsToNext(prevCh));

    // Handle mandatory Lam-Alef ligature
    if (ch === '\u0644' && i + 1 < chars.length && LAM_ALEF_LIGATURES[chars[i + 1]]) {
      const lig = LAM_ALEF_LIGATURES[chars[i + 1]];
      out.push(prevConnects ? lig[1] : lig[0]);
      i += 2;
      continue;
    }

    const nextCh = i + 1 < chars.length ? chars[i + 1] : null;
    const nextConnects = Boolean(nextCh && connectsToPrev(nextCh));
    const form = ARABIC_FORMS[ch];

    if (prevConnects && nextConnects && form[3]) {
      out.push(form[3]); // medial
    } else if (prevConnects && !nextConnects) {
      out.push(form[1]); // final
    } else if (!prevConnects && nextConnects && form[2]) {
      out.push(form[2]); // initial
    } else {
      out.push(form[0]); // isolated
    }
    i += 1;
  }

  return out.join('');
}

const MIRRORED_BRACKETS: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '<': '>',
  '>': '<',
};

function isArabicCharCode(code: number): boolean {
  return (
    (code >= 0x0600 && code <= 0x06ff) ||
    (code >= 0x0750 && code <= 0x077f) ||
    (code >= 0xfe70 && code <= 0xfefc)
  );
}

function isLtrTokenChar(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function normalizeIndicDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * Converts a logical RTL Arabic/mixed string into visual LTR display order
 * suitable for jsPDF text drawing (where jsPDF places glyphs left-to-right).
 */
export function shapeArabicForPdf(logicalText: string): string {
  const text = normalizeIndicDigits(String(logicalText ?? ''));
  if (!text) return '';

  const hasArabic = Array.from(text).some((ch) => isArabicCharCode(ch.charCodeAt(0)));
  if (!hasArabic) {
    return text;
  }

  // Strip directional formatting marks cleanly
  const cleaned = text.replace(/\u200f|\u200e/g, '');

  // Tokenize into directional runs:
  // - 'rtl': Arabic letters + Arabic punctuation
  // - 'ltr': ASCII alphanumeric sequences possibly joined by . , - / : % +
  // - 'neutral': spaces, parentheses, pipes, slashes between runs
  interface Run {
    dir: 'rtl' | 'ltr' | 'neutral';
    raw: string;
  }

  const rawRuns: Run[] = [];
  const chars = Array.from(cleaned);
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    const code = ch.charCodeAt(0);

    if (isArabicCharCode(code)) {
      let buf = ch;
      i += 1;
      while (i < chars.length && isArabicCharCode(chars[i].charCodeAt(0))) {
        buf += chars[i];
        i += 1;
      }
      rawRuns.push({ dir: 'rtl', raw: buf });
      continue;
    }

    const isSignedNumberStart =
      (ch === '-' || ch === '+') &&
      i + 1 < chars.length &&
      /[0-9]/.test(chars[i + 1]);

    if (isLtrTokenChar(ch) || isSignedNumberStart) {
      let buf = ch;
      i += 1;
      while (i < chars.length) {
        const cur = chars[i];
        if (isLtrTokenChar(cur)) {
          buf += cur;
          i += 1;
          continue;
        }
        // Keep internal numeric/date/code punctuation attached to LTR run if followed by LTR
        if (
          /[.,\-/:%+]/.test(cur) &&
          i + 1 < chars.length &&
          isLtrTokenChar(chars[i + 1])
        ) {
          buf += cur;
          i += 1;
          continue;
        }
        // Trailing '%' on numbers stays LTR (e.g. "85%")
        if (cur === '%') {
          buf += cur;
          i += 1;
          continue;
        }
        break;
      }
      rawRuns.push({ dir: 'ltr', raw: buf });
      continue;
    }

    let buf = ch;
    i += 1;
    while (i < chars.length) {
      const nextCh = chars[i];
      const nextIsSignedNum =
        (nextCh === '-' || nextCh === '+') &&
        i + 1 < chars.length &&
        /[0-9]/.test(chars[i + 1]);
      if (
        isArabicCharCode(nextCh.charCodeAt(0)) ||
        isLtrTokenChar(nextCh) ||
        nextIsSignedNum
      ) {
        break;
      }
      buf += nextCh;
      i += 1;
    }
    rawRuns.push({ dir: 'neutral', raw: buf });
  }

  // Merge consecutive LTR tokens separated only by spaces or inline LTR punctuation
  // so multi-word English/LTR phrases (e.g. "John Doe", "Visa Card") keep LTR word order.
  const runs: Run[] = [];
  for (let idx = 0; idx < rawRuns.length; idx++) {
    const cur = rawRuns[idx];
    if (
      runs.length >= 2 &&
      cur.dir === 'ltr' &&
      runs[runs.length - 1].dir === 'neutral' &&
      runs[runs.length - 2].dir === 'ltr' &&
      /^[ \t.,\-/:%+&]+$/.test(runs[runs.length - 1].raw)
    ) {
      const sep = runs.pop()!;
      const prevLtr = runs.pop()!;
      runs.push({ dir: 'ltr', raw: `${prevLtr.raw}${sep.raw}${cur.raw}` });
    } else {
      runs.push(cur);
    }
  }

  const visualPieces = runs.map((run) => {
    if (run.dir === 'ltr') {
      return run.raw;
    }
    if (run.dir === 'rtl') {
      const reshaped = reshapeArabicWord(run.raw);
      return Array.from(reshaped).reverse().join('');
    }
    // Neutral punctuation in RTL context: mirror brackets & reverse order
    return Array.from(run.raw)
      .map((c) => MIRRORED_BRACKETS[c] ?? c)
      .reverse()
      .join('');
  });

  return visualPieces.reverse().join('');
}

function splitOversizedToken(
  token: string,
  maxWidthMm: number,
  measureWidthMm: (visualText: string) => number
): string[] {
  const chars = Array.from(token);
  if (chars.length <= 1 || maxWidthMm <= 0) return [token];
  const chunks: string[] = [];
  let acc = '';
  for (const ch of chars) {
    const candidate = `${acc}${ch}`;
    if (acc && measureWidthMm(shapeArabicForPdf(candidate)) > maxWidthMm) {
      chunks.push(acc);
      acc = ch;
    } else {
      acc = candidate;
    }
  }
  if (acc) chunks.push(acc);
  return chunks.length > 0 ? chunks : [token];
}

/**
 * Wraps a logical string into multiple visual lines that fit within `maxWidthMm`,
 * breaking at word boundaries in logical reading order before shaping each line for PDF.
 */
export function wrapArabicTextLines(
  logicalText: string,
  maxWidthMm: number,
  measureWidthMm: (visualText: string) => number
): string[] {
  const clean = String(logicalText ?? '').trim();
  if (!clean) return ['—'];

  const paragraphs = clean.split(/\r?\n/);
  const result: string[] = [];

  for (const para of paragraphs) {
    const rawWords = para.trim().split(/\s+/).filter(Boolean);
    if (rawWords.length === 0) {
      result.push('');
      continue;
    }

    const words = rawWords.flatMap((w) =>
      measureWidthMm(shapeArabicForPdf(w)) > maxWidthMm
        ? splitOversizedToken(w, maxWidthMm, measureWidthMm)
        : [w]
    );

    let currentLine = words[0];
    for (let idx = 1; idx < words.length; idx++) {
      const candidate = `${currentLine} ${words[idx]}`;
      const visualCandidate = shapeArabicForPdf(candidate);
      if (measureWidthMm(visualCandidate) <= maxWidthMm) {
        currentLine = candidate;
      } else {
        result.push(shapeArabicForPdf(currentLine));
        currentLine = words[idx];
      }
    }
    result.push(shapeArabicForPdf(currentLine));
  }

  return result;
}
