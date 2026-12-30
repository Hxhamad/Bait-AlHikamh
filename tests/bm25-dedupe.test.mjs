import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDocumentsBm25, tokenizeBilingual } from '../src/core/bm25.mjs';
import {
  canMergeEvidenceItems,
  extractCanonicalKeys,
  mergeEvidenceItems,
  normalizeArxivBaseId,
} from '../src/core/dedupe.mjs';
import { verifyCitationsInText } from '../src/core/citations.mjs';
import { selectRelevantExcerpt } from '../src/servers/fulltext-kit.mjs';
import { resetConnectorResilience } from '../src/servers/connector-kit.mjs';
import { runHybridAgent } from '../src/agent/research-agent.mjs';
import {
  buildExportFilename,
  formatEvidenceAsBibTeX,
  formatEvidenceAsRis,
} from '../public/export-utils.js';

async function withTempEnv(overrides, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('BM25 tokenizer normalizes Arabic diacritics/prefixes and preserves English technical compounds', () => {
  const arTokens = tokenizeBilingual('آلية الانتباه الذاتي بالمحوّلات في معالجة اللغة');
  assert.ok(arTokens.includes('انتباه'));
  assert.ok(arTokens.includes('محولات'));
  assert.ok(!arTokens.includes('في'));

  const enTokens = tokenizeBilingual('Self-Attention mechanism in Transformers and CVE-2024-3094 studies');
  assert.ok(enTokens.includes('self-attention'));
  assert.ok(enTokens.includes('attention'));
  assert.ok(enTokens.includes('transformer'));
  assert.ok(enTokens.includes('cve-2024-3094'));
  assert.ok(enTokens.includes('study'));
});

test('BM25 ranks rare-term focused documents above verbose generic documents and supports field weights', () => {
  const docs = [
    'This model study evaluates model performance across general benchmarks. The model was tested on many general tasks and the study reports standard accuracy numbers across multiple datasets and model variants without discussing matrix factorization.',
    'CURSA applies CUR matrix decomposition to approximate scaled dot-product self-attention with linear complexity.',
    'A model survey discussing general study methodology and model evaluation in deep learning.',
  ];
  const scores = scoreDocumentsBm25('model CURSA self-attention', docs);
  assert.ok(scores[1] > scores[0], `Expected focused CURSA doc (${scores[1]}) > verbose generic doc (${scores[0]})`);
  assert.ok(scores[1] > scores[2]);

  const weighted = scoreDocumentsBm25(
    'metformin insulin resistance',
    [
      { title: 'General Review of Endocrinology', body: 'Metformin improves insulin resistance in patients.' },
      { title: 'Metformin Effects on Insulin Resistance', body: 'Clinical outcomes summarized.' },
    ],
    { fieldWeights: { title: 2.2, body: 1.0 } },
  );
  assert.ok(weighted[1] > weighted[0], 'Title match should outrank body-only match with higher title weight');
});

test('selectRelevantExcerpt uses bilingual BM25 to pick focused rare-term Arabic and English sections', () => {
  const padding = 'This general background section discusses standard neural model training procedures and broad evaluation trends. '.repeat(22);
  const fullText = [
    '## Abstract\n\nOverview of attention mechanisms in modern sequence architectures.',
    `## Background\n\n${padding}`,
    `## Extended Notes\n\n${padding}`,
    '## Linear Approximation\n\nThe CURSA decomposition factorizes QK^T into low-rank column and row subspaces to reduce quadratic self-attention complexity to linear time.',
    `## Appendix\n\n${padding}`,
  ].join('\n\n');

  const excerpt = selectRelevantExcerpt(fullText, 'CURSA linear complexity decomposition', 1_800);
  assert.match(excerpt, /Overview of attention mechanisms/);
  assert.match(excerpt, /CURSA decomposition factorizes/);

  const arPadding = 'هذا فصل تمهيدي عام يتحدث عن تاريخ العلوم وتطور المناهج التعليمية عبر العصور المختلفة في الجامعات. '.repeat(22);
  const arFullText = [
    '## المقدمة\n\nدراسة موجزة حول المصطلحات الفقهية والمالية.',
    `## تمهيد عام\n\n${arPadding}`,
    '## ضوابط المرابحة\n\nيشترط لصحة بيع المرابحة للآمر بالشراء تملك المصرف للسلعة وقبضها قبل بيعها للعميل.',
  ].join('\n\n');

  const arExcerpt = selectRelevantExcerpt(arFullText, 'ضوابط بيع المرابحه للامر بالشراء', 1_500);
  assert.match(arExcerpt, /تملك المصرف للسلعة/);
});

test('canonical dedupe merges identical arXiv/DOI/HAL/OpenAIRE works, preserves alternateUrls, and avoids false merges', () => {
  assert.equal(normalizeArxivBaseId('https://arxiv.org/abs/2103.05103v3'), '2103.05103');
  assert.equal(normalizeArxivBaseId('10.48550/arXiv.2103.05103'), '2103.05103');

  const fromOpenAire = {
    id: 'openaire:doi_dedup___::abc',
    recordId: 'doi_dedup___::abc',
    serverId: 'openaire',
    serverNameAr: 'OpenAIRE',
    title: 'Image Captioning using Multiple Transformers for Self-Attention Mechanism',
    originalTitle: 'Image Captioning using Multiple Transformers for Self-Attention Mechanism',
    author: 'Farrukh Olimov, Moongu Jeon',
    year: '2021',
    contentDepth: 'abstract_only',
    sourceTier: 'preprint',
    canOpenFull: true,
    text: 'Short abstract from OpenAIRE.',
    identifiers: { doi: '10.48550/arxiv.2103.05103', citedByCount: 12 },
    citation: { label: 'Image Captioning (2021)', url: 'https://doi.org/10.48550/arxiv.2103.05103', markdown: '[Image Captioning (2021)](https://doi.org/10.48550/arxiv.2103.05103)' },
    alternateUrls: ['https://explore.openaire.eu/search/result?pid=doi_dedup___%3A%3Aabc'],
  };

  const fromArxiv = {
    id: 'arxiv:2103.05103v2',
    recordId: '2103.05103v2',
    serverId: 'arxiv',
    serverNameAr: 'arXiv',
    title: 'Image Captioning using Multiple Transformers for Self-Attention Mechanism',
    originalTitle: 'Image Captioning using Multiple Transformers for Self-Attention Mechanism',
    author: 'Farrukh Olimov, Shikha Dubey, Moongu Jeon',
    year: '2021',
    contentDepth: 'full_text',
    fullTextSource: 'arxiv_html',
    sourceType: 'opened',
    sourceTier: 'academic_repository',
    canOpenFull: true,
    text: 'Full HTML paper text from arXiv explaining multi-head self-attention.',
    identifiers: { arxivId: '2103.05103v2' },
    citation: { label: 'Image Captioning (2021)', url: 'https://arxiv.org/abs/2103.05103v2', markdown: '[Image Captioning (2021)](https://arxiv.org/abs/2103.05103v2)' },
    alternateUrls: [],
  };

  const keysOa = extractCanonicalKeys(fromOpenAire);
  const keysAx = extractCanonicalKeys(fromArxiv);
  assert.ok(keysOa.hardKeys.includes('arxiv:2103.05103'));
  assert.ok(keysAx.hardKeys.includes('arxiv:2103.05103'));
  assert.equal(canMergeEvidenceItems(fromOpenAire, fromArxiv), true);

  const merged = mergeEvidenceItems(fromOpenAire, fromArxiv);
  assert.equal(merged.serverId, 'arxiv');
  assert.equal(merged.contentDepth, 'full_text');
  assert.equal(merged.fullTextSource, 'arxiv_html');
  assert.equal(merged.identifiers.citedByCount, 12);
  assert.equal(merged.identifiers.doi, '10.48550/arxiv.2103.05103');
  assert.equal(merged.identifiers.arxivId, '2103.05103v2');
  assert.ok(merged.alternateUrls.includes('https://doi.org/10.48550/arxiv.2103.05103'));
  assert.ok(merged.alternateUrls.includes('https://explore.openaire.eu/search/result?pid=doi_dedup___%3A%3Aabc'));
  assert.equal(merged.alsoFoundIn.length, 1);
  assert.equal(merged.alsoFoundIn[0].serverId, 'openaire');

  // Verify citation checker accepts BOTH primary and merged alternate URLs
  const verifiedSet = new Set([merged.citation.url, ...merged.alternateUrls]);
  const ver = verifyCitationsInText(
    'نتائج [OpenAIRE](https://doi.org/10.48550/arxiv.2103.05103) و[arXiv](https://arxiv.org/abs/2103.05103v2).',
    verifiedSet,
    [/^https:\/\/arxiv\.org\/abs\/.+$/, /^https:\/\/doi\.org\/10\..+$/],
  );
  assert.equal(ver.allVerified, true);
  assert.equal(ver.verifiedCount, 2);

  // Guard 1: Short generic titles must NOT merge without hard IDs
  const shortA = { serverId: 'openaire', recordId: '1', title: 'Introduction', year: '2024', author: 'Alice Smith' };
  const shortB = { serverId: 'hal', recordId: '2', title: 'Introduction', year: '2024', author: 'Alice Smith' };
  assert.equal(canMergeEvidenceItems(shortA, shortB), false);

  // Guard 2: Long identical titles with completely different authors must NOT merge
  const diffAuthorA = { serverId: 'openaire', recordId: '3', title: 'A Comprehensive Study of Adaptive Attention Mechanisms in Vision', year: '2024', author: 'Alice Smith' };
  const diffAuthorB = { serverId: 'hal', recordId: '4', title: 'A Comprehensive Study of Adaptive Attention Mechanisms in Vision', year: '2024', author: 'Bob Jones' };
  assert.equal(canMergeEvidenceItems(diffAuthorA, diffAuthorB), false);

  // Guard 3: Long identical titles with matching surname (ignoring ORCID digits) DO merge
  const sameAuthorA = { serverId: 'openaire', recordId: '5', title: 'The CUR Decomposition of Self-Attention Matrices in Vision Transformers', year: '2024', author: 'Chong Wu 0007, Hong Yan 0001' };
  const sameAuthorB = { serverId: 'hal', recordId: '6', title: 'The CUR Decomposition of Self-Attention Matrices in Vision Transformers', year: '2024', author: 'C. Wu, H. Yan' };
  assert.equal(canMergeEvidenceItems(sameAuthorA, sameAuthorB), true);

  // Guard 4: Distinct Shamela book pages must NEVER merge
  const shamelaP1 = { id: 'shamela:10:1', serverId: 'shamela', book_id: 10, page_id: 1, title: 'صحيح البخاري بشرح فتح الباري للعلامة ابن حجر', year: '1400', author: 'ابن حجر' };
  const shamelaP2 = { id: 'shamela:10:2', serverId: 'shamela', book_id: 10, page_id: 2, title: 'صحيح البخاري بشرح فتح الباري للعلامة ابن حجر', year: '1400', author: 'ابن حجر' };
  assert.equal(canMergeEvidenceItems(shamelaP1, shamelaP2), false);
});

test('runHybridAgent deduplicates cross-server records in both single-round and tool-calling flows', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  let arxivOpenCount = 0;
  let openaireOpenCount = 0;
  let deepseekCalls = 0;

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    // arXiv search
    if (u.startsWith('https://export.arxiv.org/api/query')) {
      const atom = `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <opensearch:totalResults xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">1</opensearch:totalResults>
          <entry>
            <id>https://arxiv.org/abs/2409.12345v1</id>
            <title>Efficient Scaled Dot-Product Self-Attention for Long Contexts</title>
            <summary>We analyze scaled dot-product self-attention and linear approximations.</summary>
            <published>2024-09-18T00:00:00Z</published>
            <author><name>Jane Doe</name></author>
          </entry>
        </feed>`;
      return new Response(atom, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
    }
    // arXiv HTML full text
    if (u.startsWith('https://arxiv.org/html/2409.12345')) {
      arxivOpenCount += 1;
      return new Response(
        '<html><body><article><h1>Efficient Scaled Dot-Product Self-Attention for Long Contexts</h1><p>' +
        'Scaled dot-product self-attention computes softmax(QK^T / sqrt(d_k))V across tokens in parallel with verified convergence bounds. '.repeat(8) +
        '</p></article></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    // OpenAIRE search returning the exact same arXiv paper via DOI
    if (u.startsWith('https://api.openaire.eu/graph/v2/researchProducts?')) {
      return new Response(JSON.stringify({
        header: { numFound: 1 },
        results: [{
          id: 'doi_dedup___::samepaper99',
          mainTitle: 'Efficient Scaled Dot-Product Self-Attention for Long Contexts',
          publicationDate: '2024-09-18',
          authors: [{ fullName: 'Jane Doe' }],
          descriptions: ['OpenAIRE abstract for scaled dot-product self-attention.'],
          pids: [
            { scheme: 'doi', value: '10.48550/arXiv.2409.12345' },
            { scheme: 'arxiv', value: '2409.12345' },
          ],
          bestAccessRight: { label: 'OPEN' },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://api.openaire.eu/graph/v2/researchProducts/')) {
      openaireOpenCount += 1;
      return new Response(JSON.stringify({
        id: 'doi_dedup___::samepaper99',
        mainTitle: 'Efficient Scaled Dot-Product Self-Attention for Long Contexts',
        publicationDate: '2024-09-18',
        authors: [{ fullName: 'Jane Doe' }],
        descriptions: ['OpenAIRE abstract for scaled dot-product self-attention.'],
        pids: [{ scheme: 'doi', value: '10.48550/arXiv.2409.12345' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    // Gemini mock (single-round)
    if (u.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(String(init.body || '{}'));
      const sysText = body?.systemInstruction?.parts?.[0]?.text || '';
      if (sysText.includes('JSON array')) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: '["scaled dot-product self-attention"]' }] } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: 'تشرح الدراسة آلية الانتباه الذاتي [Efficient Scaled Dot-Product Self-Attention (2024)](https://doi.org/10.48550/arXiv.2409.12345).',
            }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    // DeepSeek mock (tool-calling)
    if (u.includes('api.deepseek.com')) {
      deepseekCalls += 1;
      if (deepseekCalls === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'tc1', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'arxiv', query: 'scaled dot-product self-attention', limit: 3 }) } },
                { id: 'tc2', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'openaire', query: 'scaled dot-product self-attention', limit: 3 }) } },
              ],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: 'توضح الورقة آلية الانتباه الذاتي [Efficient Scaled Dot-Product Self-Attention (2024)](https://arxiv.org/abs/2409.12345v1).',
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    // 1. Single-round Gemini test
    const geminiRes = await withTempEnv({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'offline-gemini-test-key',
      LLM_MODEL: 'gemini-2.5-flash',
    }, () => runHybridAgent({
      question: 'اشرح آلية الانتباه الذاتي',
      options: { serverIds: ['arxiv', 'openaire'] },
    }));

    assert.equal(geminiRes.evidenceSources.length, 1, 'Same paper from arXiv and OpenAIRE must collapse into 1 canonical source');
    assert.equal(geminiRes.dedupedMergedCount, 1);
    assert.equal(geminiRes.evidenceSources[0].alsoFoundIn.length, 1);
    assert.equal(geminiRes.verification.allVerified, true, 'Citing DOI URL of merged OpenAIRE/arXiv paper must verify');
    assert.equal(arxivOpenCount + openaireOpenCount, 1, 'Auto-open must open the deduplicated paper only once');

    // 2. Tool-calling DeepSeek test
    const dsRes = await withTempEnv({
      LLM_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: 'offline-ds-test-key',
      LLM_MODEL: 'deepseek-flash',
    }, () => runHybridAgent({
      question: 'اشرح آلية الانتباه الذاتي',
      options: { serverIds: ['arxiv', 'openaire'] },
    }));

    assert.equal(dsRes.evidenceSources.length, 1);
    assert.equal(dsRes.dedupedMergedCount, 1);
    assert.equal(dsRes.verification.allVerified, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('BibTeX and RIS formatters sanitize LaTeX chars, support Arabic UTF-8, and guarantee unique keys', () => {
  const sources = [
    {
      serverId: 'openaire',
      serverNameAr: 'OpenAIRE',
      title: 'Attention & 100% Scaling_Laws #1 {Draft}',
      author: 'Chong Wu 0007, Hong Yan 0001 وآخرون',
      year: '2024',
      venue: 'IEEE TPAMI & Vision',
      sourceTier: 'peer_reviewed',
      identifiers: { doi: '10.1109/TPAMI_2024.01' },
      citation: { url: 'https://doi.org/10.1109/TPAMI_2024.01' },
    },
    {
      serverId: 'arxiv',
      serverNameAr: 'arXiv',
      recordId: '2409.12345v1',
      title: 'Attention & 100% Scaling_Laws #1 {Draft}',
      author: 'Chong Wu, Hong Yan',
      year: '2024',
      sourceTier: 'preprint',
      identifiers: { arxivId: '2409.12345v1' },
      citation: { url: 'https://arxiv.org/abs/2409.12345v1' },
    },
    {
      serverId: 'shamela',
      serverNameAr: 'المكتبة الشاملة',
      title: 'المستصفى من علم الأصول',
      author: 'أبو حامد الغزالي',
      year: '1993',
      citation: { label: 'المستصفى (ج1 ص45)', url: 'https://shamela.ws/book/5433/45' },
    },
  ];

  const bib = formatEvidenceAsBibTeX(sources);
  assert.match(bib, /@article\{wu2024attention,/);
  assert.match(bib, /@misc\{wu2024attention2,/);
  assert.match(bib, /@book\{shamela1993item3,/);
  assert.match(bib, /title = \{Attention \\& 100\\% Scaling\\_Laws \\#1 \\\{Draft\\\}\}/);
  assert.match(bib, /doi = \{10\.1109\/TPAMI_2024\.01\}/, 'DOI must keep raw underscore');
  assert.match(bib, /eprint = \{2409\.12345v1\}/);
  assert.match(bib, /archivePrefix = \{arXiv\}/);
  assert.match(bib, /author = \{أبو حامد الغزالي\}/);
  assert.doesNotMatch(bib, /0007/, 'Numeric ORCID suffixes should be stripped from author names');

  const ris = formatEvidenceAsRis(sources);
  assert.match(ris, /TY  - JOUR/);
  assert.match(ris, /TY  - BOOK/);
  assert.match(ris, /AU  - Chong Wu\nAU  - Hong Yan/);
  assert.match(ris, /TI  - المستصفى من علم الأصول/);
  assert.match(ris, /DO  - 10\.1109\/TPAMI_2024\.01/);
  assert.match(ris, /N1  - المستصفى \(ج1 ص45\)/);
  assert.equal((ris.match(/^ER  - $/gm) || []).length, 3);

  assert.equal(buildExportFilename('bib', new Date('2026-12-30T00:00:00Z')), 'bayt-alhikma-references-2026-12-30.bib');
  assert.equal(buildExportFilename('ris', new Date('2026-12-30T00:00:00Z')), 'bayt-alhikma-references-2026-12-30.ris');
});
