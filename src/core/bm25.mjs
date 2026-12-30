import { normalizeArabicLoose } from './arabic.mjs';

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const PLAIN_ASCII_WORD_RE = /^[a-z]+$/;

const BM25_STOPWORDS = new Set([
  // English stopwords
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'had',
  'not', 'but', 'into', 'over', 'about', 'what', 'how', 'why', 'when', 'where', 'which', 'can',
  'does', 'did', 'between', 'their', 'there', 'they', 'them', 'then', 'than', 'been', 'being',
  'such', 'also', 'more', 'most', 'some', 'other', 'only', 'using', 'used', 'use', 'our', 'its',
  'per', 'via', 'may', 'will', 'would', 'could', 'should', 'these', 'those', 'into', 'through',
  'during', 'before', 'after', 'above', 'below', 'under', 'again', 'further', 'once', 'here',
  'all', 'any', 'both', 'each', 'few', 'same', 'very', 'just', 'your', 'you', 'his', 'her', 'she',
  // Arabic stopwords (post-normalizeArabicLoose: أإآٱ->ا, ة->ه, ى->ي)
  'في', 'من', 'علي', 'الي', 'عن', 'مع', 'هذا', 'هذه', 'التي', 'الذي', 'كيف', 'ماذا', 'هل', 'ما',
  'او', 'بين', 'عند', 'كان', 'كانت', 'يكون', 'تكون', 'لا', 'لم', 'لن', 'قد', 'ان', 'انه', 'انها',
  'كل', 'بعد', 'قبل', 'حول', 'عبر', 'منذ', 'حتي', 'لكن', 'كما', 'ايضا', 'فقط', 'غير', 'دون', 'نحو',
  'حيث', 'الذين', 'اللاتي', 'هناك', 'تلك', 'ذلك', 'هو', 'هي', 'هم', 'هن', 'وهو', 'وهي', 'وفي',
  'ومن', 'وعلي', 'بها', 'فيها', 'منها', 'اليها', 'عليها', 'به', 'فيه', 'منه', 'عليه', 'اليه',
  'التى', 'الذى', 'ليس', 'ليست', 'بينما', 'اثناء', 'خلال', 'ضمن', 'وفق', 'وفقا', 'بشكل',
]);

function stemArabicToken(token) {
  let t = token;
  if (t.length >= 6 && /^(?:وال|بال|كال|فال)/.test(t)) {
    t = t.slice(3);
  } else if (t.length >= 5 && t.startsWith('لل')) {
    t = t.slice(2);
  } else if (t.length >= 5 && t.startsWith('ال')) {
    t = t.slice(2);
  }
  return t;
}

function stemEnglishToken(token) {
  if (!PLAIN_ASCII_WORD_RE.test(token)) return token;
  const len = token.length;
  if (len >= 5 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`;
  }
  if (len >= 6 && token.endsWith('ing')) {
    const stem = token.slice(0, -3);
    return stem.length >= 3 ? stem : token;
  }
  if (len >= 5 && token.endsWith('ed') && !token.endsWith('eed')) {
    const stem = token.slice(0, -2);
    return stem.length >= 3 ? stem : token;
  }
  if (len >= 5 && /(?:ches|shes|xes|zes|sses)$/.test(token)) {
    return token.slice(0, -2);
  }
  if (len >= 4 && token.endsWith('s') && !/(?:ss|us|is)$/.test(token)) {
    return token.slice(0, -1);
  }
  return token;
}

function pushCleanToken(rawTok, out) {
  if (!rawTok) return;
  if (ARABIC_CHAR_RE.test(rawTok)) {
    const norm = normalizeArabicLoose(rawTok).replace(/[^\u0600-\u06FF0-9]/g, '');
    if (norm.length < 2 || BM25_STOPWORDS.has(norm)) return;
    const stemmed = stemArabicToken(norm);
    if (stemmed.length >= 2 && !BM25_STOPWORDS.has(stemmed)) {
      out.push(stemmed);
    }
    return;
  }

  const lower = rawTok.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9+*#]+$/g, '');
  if (!lower || lower.length < 2) return;
  if (BM25_STOPWORDS.has(lower)) return;

  // Preserve compound technical tokens (e.g. self-attention, gpt-4, cve-2024-1234)
  // AND emit meaningful sub-parts so both compound and split queries match cleanly.
  if (lower.includes('-') || lower.includes('_') || lower.includes('/')) {
    out.push(lower);
    const parts = lower.split(/[-_/]+/).filter(Boolean);
    for (const part of parts) {
      if (part.length < 2 || BM25_STOPWORDS.has(part)) continue;
      const stemmedPart = stemEnglishToken(part);
      if (stemmedPart.length >= 2 && !BM25_STOPWORDS.has(stemmedPart) && stemmedPart !== lower) {
        out.push(stemmedPart);
      }
    }
    return;
  }

  const stemmed = stemEnglishToken(lower);
  if (stemmed.length >= 2 && !BM25_STOPWORDS.has(stemmed)) {
    out.push(stemmed);
  }
}

export function tokenizeBilingual(text) {
  const input = String(text || '').trim();
  if (!input) return [];
  const rawTokens = input
    .replace(/[^\p{L}\p{M}\p{N}\s\-_/+*#]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const tokens = [];
  for (const tok of rawTokens) {
    pushCleanToken(tok, tokens);
  }
  return tokens;
}

export function scoreDocumentsBm25(query, docs, { k1 = 1.5, b = 0.75, fieldWeights = null } = {}) {
  const list = Array.isArray(docs) ? docs : [];
  if (!list.length) return [];

  const queryTokens = [...new Set(tokenizeBilingual(query))];
  if (!queryTokens.length) return list.map(() => 0);

  const N = list.length;
  const parsedDocs = [];
  const df = new Map();
  let totalLen = 0;

  const weightEntries = fieldWeights && typeof fieldWeights === 'object'
    ? Object.entries(fieldWeights).filter(([, w]) => Number(w) > 0)
    : null;

  for (const doc of list) {
    const tf = new Map();
    let docLen = 0;

    if (weightEntries && doc && typeof doc === 'object') {
      for (const [field, rawWeight] of weightEntries) {
        const w = Number(rawWeight) || 1;
        const toks = tokenizeBilingual(doc[field] || '');
        docLen += toks.length * w;
        for (const t of toks) {
          tf.set(t, (tf.get(t) || 0) + w);
        }
      }
    } else {
      const toks = tokenizeBilingual(typeof doc === 'string' ? doc : String(doc?.text || doc?.content || ''));
      docLen = toks.length;
      for (const t of toks) {
        tf.set(t, (tf.get(t) || 0) + 1);
      }
    }

    totalLen += docLen;
    parsedDocs.push({ tf, docLen });
    for (const qTerm of queryTokens) {
      if (tf.has(qTerm)) {
        df.set(qTerm, (df.get(qTerm) || 0) + 1);
      }
    }
  }

  const avgdl = totalLen > 0 ? totalLen / N : 1;
  const idfMap = new Map();
  for (const qTerm of queryTokens) {
    const n = df.get(qTerm) || 0;
    idfMap.set(qTerm, Math.log(1 + ((N - n + 0.5) / (n + 0.5))));
  }

  return parsedDocs.map(({ tf, docLen }) => {
    if (docLen <= 0) return 0;
    let score = 0;
    const lenNorm = 1 - b + b * (docLen / avgdl);
    for (const qTerm of queryTokens) {
      const freq = tf.get(qTerm) || 0;
      if (freq <= 0) continue;
      const idf = idfMap.get(qTerm) || 0;
      score += idf * ((freq * (k1 + 1)) / (freq + k1 * lenNorm));
    }
    return Number(score.toFixed(4));
  });
}

export function scorePassagesBm25(query, passages, options = {}) {
  return scoreDocumentsBm25(query, passages, options);
}
