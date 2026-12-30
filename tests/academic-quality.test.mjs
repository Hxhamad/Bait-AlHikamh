import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { runHybridAgent } from '../src/agent/research-agent.mjs';
import { createLruCache } from '../src/core/cache.mjs';
import { computeRecencyMeta, countUncitedParagraphs } from '../src/core/citations.mjs';
import { translateAcademicContent } from '../src/core/translation.mjs';
import { getSpecializationById } from '../src/domains/isced.mjs';
import { doajConnector, halConnector, openaireConnector } from '../src/servers/academic-backbone.mjs';
import { DEFAULT_SOURCE_TIER, resetConnectorResilience, resolveSortAndYearFrom, SOURCE_TIER_RANK } from '../src/servers/connector-kit.mjs';
import { coreConnector, openalexConnector } from '../src/servers/fulltext-connectors.mjs';
import { europepmcConnector } from '../src/servers/health-connectors.mjs';

async function withTempEnv(overrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('criterion 1: Europe PMC defaults to relevance sort, supports recent/cited/yearFrom, excludes noise, and classifies evidence tiers honestly', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const capturedUrls = [];
  const currentYear = new Date().getFullYear();

  try {
    globalThis.fetch = async (url) => {
      const s = String(url);
      capturedUrls.push(new URL(s));
      if (s.includes('/search?')) {
        return new Response(JSON.stringify({
          hitCount: 5,
          resultList: {
            result: [
              { id: '101', source: 'MED', title: 'Meeting Abstract Noise', pubYear: String(currentYear), citedByCount: 500, pubTypeList: { pubType: ['Meeting Abstracts'] } },
              { id: '102', source: 'MED', title: 'Retracted Paper', pubYear: String(currentYear), citedByCount: 999, pubTypeList: { pubType: ['Retracted Publication'] } },
              { id: '103', source: 'MED', title: 'Editorial Commentary', pubYear: String(currentYear - 1), citedByCount: 80, pubTypeList: { pubType: ['Editorial'] } },
              { id: '104', source: 'PPR', title: 'Proprioception Preprint', pubYear: String(currentYear - 1), citedByCount: 40, pubTypeList: { pubType: ['preprint'] } },
              { id: '105', source: 'MED', title: 'Recent TMS Proprioception Study', pubYear: String(currentYear - 1), citedByCount: 15, pubTypeList: { pubType: ['Journal Article'] } },
            ],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(url);
    };

    await withTempEnv({ EUROPEPMC_API_URL: 'https://local.test/epmc-q' }, async () => {
      const cache = createLruCache(20);

      // Default relevance sort: omits `sort`, appends default noise exclusion
      const defRes = await europepmcConnector.search({ query: 'proprioception TMS', cache });
      const uDef = capturedUrls[0];
      assert.equal(uDef.searchParams.has('sort'), false, 'default Europe PMC search must omit sort (no hardcoded CITED desc)');
      const qDef = uDef.searchParams.get('query') || '';
      assert.match(qDef, /NOT \(PUB_TYPE:"Meeting Abstracts" OR PUB_TYPE:"Published Erratum" OR PUB_TYPE:"Retracted Publication"\)/);

      const byId = new Map(defRes.items.map((it) => [it.recordId, it]));
      assert.equal(byId.get('MED:101').sourceTier, 'conference_abstract');
      assert.equal(byId.get('MED:102').sourceTier, 'unvetted_upload');
      assert.equal(byId.get('MED:103').sourceTier, 'academic_repository');
      assert.notEqual(byId.get('MED:103').sourceTier, 'peer_reviewed', 'editorial must never be stamped peer_reviewed');
      assert.equal(byId.get('PPR:104').sourceTier, 'preprint');
      assert.equal(byId.get('MED:105').sourceTier, 'peer_reviewed');
      // Noise items demoted to bottom on blended relevance ranking
      assert.equal(defRes.items[0].recordId, 'MED:105');
      assert.ok(defRes.items.indexOf(byId.get('MED:101')) > defRes.items.indexOf(byId.get('MED:103')));
      assert.ok(defRes.items.indexOf(byId.get('MED:102')) > defRes.items.indexOf(byId.get('MED:103')));

      // Recent sort + yearFrom via top-level params
      await europepmcConnector.search({ query: 'proprioception', sort: 'recent', yearFrom: 2018, cache });
      const uRec = capturedUrls[1];
      assert.equal(uRec.searchParams.get('sort'), 'P_PDATE_D desc');
      assert.match(uRec.searchParams.get('query') || '', /FIRST_PDATE:\[2018 TO \*\]/);

      // Cited sort + yearFrom via nested filters object
      await europepmcConnector.search({ query: 'proprioception', filters: { sort: 'cited', yearFrom: 2020 }, cache });
      const uCit = capturedUrls[2];
      assert.equal(uCit.searchParams.get('sort'), 'CITED desc');
      assert.match(uCit.searchParams.get('query') || '', /FIRST_PDATE:\[2020 TO \*\]/);

      // Explicit erratum/retracted query skips default noise exclusion
      await europepmcConnector.search({ query: 'metformin retracted', cache });
      const qRet = capturedUrls[3].searchParams.get('query') || '';
      assert.doesNotMatch(qRet, /NOT \(PUB_TYPE:"Meeting Abstracts"/);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('criterion 2: sourceTier taxonomy & OpenAlex/OpenAIRE/HAL classify dissertation, preprint, repository, and journal works accurately', async () => {
  assert.equal(SOURCE_TIER_RANK.thesis, 3);
  assert.equal(SOURCE_TIER_RANK.preprint, 3);
  assert.equal(SOURCE_TIER_RANK.conference_abstract, 1);
  assert.equal(DEFAULT_SOURCE_TIER.openalex, 'academic_repository');

  assert.deepEqual(resolveSortAndYearFrom({ sort: 'recent', yearFrom: '2019' }), { effectiveSort: 'recent', effectiveYearFrom: 2019 });
  assert.deepEqual(resolveSortAndYearFrom({ filters: { sort: 'cited', yearFrom: 2021 } }), { effectiveSort: 'cited', effectiveYearFrom: 2021 });
  assert.deepEqual(resolveSortAndYearFrom({ sort: 'invalid', yearFrom: 1200 }), { effectiveSort: 'relevance', effectiveYearFrom: null });

  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const seenUrls = [];
  try {
    globalThis.fetch = async (url) => {
      const s = String(url);
      seenUrls.push(new URL(s));
      if (s.includes('openalex-q/works')) {
        return new Response(JSON.stringify({
          meta: { count: 5 },
          results: [
            { id: 'https://openalex.org/W1', type: 'dissertation', title: 'PhD Thesis on Motor Control', publication_year: 2022, primary_location: { source: { type: 'repository' } } },
            { id: 'https://openalex.org/W2', type: 'preprint', title: 'Preprint on Efference Copy', publication_year: 2024, primary_location: { source: { type: 'repository' } } },
            { id: 'https://openalex.org/W3', type: 'article', title: 'Repository Deposit Article', publication_year: 2021, primary_location: { source: { type: 'repository' } } },
            { id: 'https://openalex.org/W4', type: 'article', title: 'Journal Peer-Reviewed Article', publication_year: 2023, primary_location: { source: { type: 'journal', display_name: 'Nature Neuroscience' } } },
            { id: 'https://openalex.org/W5', type: 'erratum', title: 'Erratum Notice', publication_year: 2023, primary_location: { source: { type: 'journal' } } },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('core-q/search/works')) {
        return new Response(JSON.stringify({ totalHits: 1, results: [{ id: 1, title: 'CORE Paper', yearPublished: 2022 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('doaj-q/search/articles')) {
        return new Response(JSON.stringify({ total: 0, results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('openaire-q/graph/v2/researchProducts')) {
        return new Response(JSON.stringify({
          header: { numFound: 2 },
          results: [
            { id: 'oa-1', mainTitle: 'Doctoral Thesis', subType: 'doctoral thesis', publicationDate: '2021-06-01' },
            { id: 'oa-2', mainTitle: 'Journal Paper', subType: 'article', container: { name: 'NeuroImage' }, publicationDate: '2023-02-01' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('hal-q/search/')) {
        return new Response(JSON.stringify({
          response: {
            numFound: 3,
            docs: [
              { docid: '1', halId_s: 'tel-001', docType_s: 'THESE', title_s: ['French Thesis'], producedDateY_i: 2020 },
              { docid: '2', halId_s: 'hal-002', docType_s: 'UNDEFINED', title_s: ['HAL Preprint'], producedDateY_i: 2024 },
              { docid: '3', halId_s: 'hal-003', docType_s: 'ART', title_s: ['HAL Journal Article'], producedDateY_i: 2023 },
            ],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(url);
    };

    await withTempEnv({
      OPENALEX_API_URL: 'https://local.test/openalex-q',
      OPENALEX_API_KEY: 'offline-openalex-key',
      CORE_API_URL: 'https://local.test/core-q',
      CORE_API_KEY: 'offline-core-key',
      DOAJ_API_URL: 'https://local.test/doaj-q',
      OPENAIRE_API_URL: 'https://local.test/openaire-q',
      HAL_API_URL: 'https://local.test/hal-q',
    }, async () => {
      const cache = createLruCache(20);
      const oaRes = await openalexConnector.search({ query: 'motor control', sort: 'recent', yearFrom: 2019, cache });
      const oaById = new Map(oaRes.items.map((x) => [x.recordId, x.sourceTier]));
      assert.equal(oaById.get('W1'), 'thesis');
      assert.equal(oaById.get('W2'), 'preprint');
      assert.equal(oaById.get('W3'), 'academic_repository');
      assert.equal(oaById.get('W4'), 'peer_reviewed');
      assert.equal(oaById.get('W5'), 'unvetted_upload');
      assert.equal(seenUrls[0].searchParams.get('sort'), 'publication_year:desc');
      assert.match(seenUrls[0].searchParams.get('filter') || '', /from_publication_date:2019-01-01/);

      await coreConnector.search({ query: 'motor', filters: { sort: 'recent', yearFrom: 2020 }, cache });
      assert.match(seenUrls[1].searchParams.get('q') || '', /yearPublished>=2020/);
      assert.equal(seenUrls[1].searchParams.get('sort'), 'yearPublished:desc');

      await doajConnector.search({ query: 'motor', sort: 'recent', yearFrom: 2020, cache });
      assert.match(decodeURIComponent(seenUrls[2].pathname), /bibjson\.year:\[2020 TO \*\]/);
      assert.equal(seenUrls[2].searchParams.get('sort'), 'bibjson.year:desc');

      const oaireRes = await openaireConnector.search({ query: 'motor', sort: 'recent', yearFrom: 2020, cache });
      assert.equal(oaireRes.items[0].sourceTier, 'thesis');
      assert.equal(oaireRes.items[1].sourceTier, 'peer_reviewed');
      assert.equal(seenUrls[3].searchParams.get('fromPublicationDate'), '2020-01-01');
      assert.equal(seenUrls[3].searchParams.get('sortBy'), 'publicationdate DESC');

      const halRes = await halConnector.search({ query: 'motor', sort: 'recent', yearFrom: 2020, cache });
      assert.equal(halRes.items[0].sourceTier, 'thesis');
      assert.equal(halRes.items[1].sourceTier, 'preprint');
      assert.equal(halRes.items[2].sourceTier, 'peer_reviewed');
      assert.equal(seenUrls[4].searchParams.get('sort'), 'producedDateY_i desc');
      assert.match(seenUrls[4].searchParams.getAll('fq').join(' '), /producedDateY_i:\[2020 TO \*\]/);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('criterion 3: toolTrail and UI createToolDisclosure never double-count retrieved vs opened, and expose new tier labels', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const discStart = js.indexOf('function createToolDisclosure(');
  const discEnd = js.indexOf('function createEvidenceCard(');
  assert.ok(discStart > 0 && discEnd > discStart);

  function makeEl(tag) {
    const classes = new Set();
    const children = [];
    const attrs = {};
    const listeners = {};
    return {
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      textContent: '',
      hidden: false,
      type: '',
      children,
      attrs,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        },
      },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      appendChild: (c) => { children.push(c); return c; },
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      querySelector: () => ({ textContent: '' }),
    };
  }

  const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const toArabicDigits = (n) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  const formatLatency = (ms) => (ms ? `${ms}ms` : '');

  const ctx = runInNewContext(
    `${js.slice(discStart, discEnd)}\n({ createToolDisclosure, getSourceTierLabel })`,
    {
      document: { createElement: makeEl },
      escapeHtml,
      toArabicDigits,
      formatLatency,
    },
  );

  // New format: 20 retrieved + 3 opened MUST NOT become 23 سجلًا مفتوحًا
  const trail = [
    { name: 'academic_search', server: 'europepmc', args: { query: 'a' }, ok: true, latencyMs: 120, summary: { count: 100, retrieved: 20, opened: 0 } },
    { name: 'academic_open', server: 'europepmc', args: { id: 'PMC1' }, ok: true, latencyMs: 200, summary: { count: 1, retrieved: 0, opened: 1 } },
    { name: 'academic_open', server: 'europepmc', args: { id: 'PMC2' }, ok: true, latencyMs: 200, summary: { count: 1, retrieved: 0, opened: 1 } },
    { name: 'academic_open', server: 'europepmc', args: { id: 'PMC3' }, ok: true, latencyMs: 200, summary: { count: 1, retrieved: 0, opened: 1 } },
  ];
  const nodeNew = ctx.createToolDisclosure(trail, 720, { allVerified: true }, null, [{ id: 'europepmc', nameAr: 'Europe PMC' }], { filteredNoiseCount: 4 });
  const btnHtml = nodeNew.children[0].innerHTML;
  assert.doesNotMatch(btnHtml, /سجلًا مفتوحًا/);
  assert.doesNotMatch(btnHtml, /٢٣/);
  assert.match(btnHtml, /٢٠ مصدرًا مسترجعًا/);
  assert.match(btnHtml, /٣ بنص كامل/);
  const details = nodeNew.children[1];
  assert.ok(details.children.some((c) => /استُبعدت ٤ نتيجة منخفضة الصلة/.test(c.textContent)));

  // Legacy saved session format lacking summary.retrieved
  const legacyTrail = [
    { name: 'academic_search', server: 'europepmc', args: {}, ok: true, summary: { count: 50, opened: 10 } },
    { name: 'academic_open', server: 'europepmc', args: {}, ok: true, summary: { count: 1, opened: 1 } },
  ];
  const nodeLegacy = ctx.createToolDisclosure(legacyTrail, 300, { allVerified: true }, null, []);
  const legacyHtml = nodeLegacy.children[0].innerHTML;
  assert.doesNotMatch(legacyHtml, /سجلًا مفتوحًا/);
  assert.doesNotMatch(legacyHtml, /١١/);
  assert.match(legacyHtml, /١٠ مصدرًا مسترجعًا/);
  assert.match(legacyHtml, /١ بنص كامل/);

  // New sourceTier labels
  assert.equal(ctx.getSourceTierLabel('thesis'), 'أطروحة جامعية');
  assert.equal(ctx.getSourceTierLabel('preprint'), 'مسودة أولية');
  assert.equal(ctx.getSourceTierLabel('conference_abstract'), 'ملخص مؤتمر');
  assert.equal(ctx.getSourceTierLabel('peer_reviewed'), 'محكّم');
  assert.equal(ctx.getSourceTierLabel('academic_repository'), 'مستودع أكاديمي');
});

test('criterion 4 & 5: multi-part Arabic neuroscience query decomposes in Gemini single-round path, fixes toolTrail counts, and filters uncited noise without dropping cited items', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const neuroQuestion = 'هل يمكن خداع الدماغ بإشارات حسية أو حركية متعارضة عبر الإشارات الواردة أو الصادرة أو التحفيز المغناطيسي عبر الجمجمة؟';
  const capturedEpmcQueries = [];
  let capturedSystemInstruction = '';

  try {
    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s.startsWith('https://generativelanguage.googleapis.com/')) {
        const payload = JSON.parse(init?.body || '{}');
        const sys = payload?.systemInstruction?.parts?.[0]?.text || '';
        if (sys.includes('JSON array')) {
          return new Response(JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify([
                    'afferent proprioceptive sensory deception illusion',
                    'efference copy motor command corollary discharge',
                    'transcranial magnetic stimulation motor cortex perception',
                  ]),
                }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        capturedSystemInstruction = sys;
        // Deliberately cite the conference_abstract MED:902 to prove cited items are NEVER dropped
        return new Response(JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: 'تُشير دراسة [Afferent Study (2022)](https://europepmc.org/article/PMC/PMC100001) إلى الدور الحسي، كما يرد تنبيه في [Cited Notice (2012)](https://europepmc.org/article/MED/902).',
              }],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('epmc-neuro/search?')) {
        const q = new URL(s).searchParams.get('query') || '';
        capturedEpmcQueries.push(q);
        const allRows = [
          { id: '100001', pmcid: 'PMC100001', source: 'PMC', title: 'Afferent Sensory Deception Study', pubYear: '2022', pubTypeList: { pubType: ['Journal Article'] }, isOpenAccess: 'Y', abstractText: 'Sensory afferent deception.' },
          { id: '901', source: 'MED', title: 'Completely Unrelated Banana Recipe', pubYear: '2011', pubTypeList: { pubType: ['Meeting Abstracts'] }, abstractText: 'Cooking tips unrelated.' },
          { id: '902', source: 'MED', title: 'Unrelated Meeting Item But Cited', pubYear: '2012', pubTypeList: { pubType: ['Meeting Abstracts'] }, abstractText: 'Legacy abstract.' },
        ];
        const extMatch = q.match(/EXT_ID:(\S+)/i);
        const rows = extMatch ? allRows.filter((r) => r.id === extMatch[1]) : allRows;
        return new Response(JSON.stringify({
          hitCount: rows.length,
          resultList: { result: rows },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('epmc-neuro/PMC100001/fullTextXML')) {
        return new Response('<article><front><article-meta><title-group><article-title>Afferent Sensory Deception Study</article-title></title-group></article-meta></front><body><p>Full text body about afferent proprioceptive deception during muscle contraction (n = 24).</p></body></article>', { status: 200 });
      }
      return origFetch(url, init);
    };

    await withTempEnv({
      EUROPEPMC_API_URL: 'https://local.test/epmc-neuro',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'offline-gemini-neuro-key',
      LLM_MODEL: 'gemini-2.5-flash',
    }, async () => {
      const res = await runHybridAgent({
        question: neuroQuestion,
        specializationId: 'hub-medicine-health',
        options: { serverIds: ['europepmc'] },
      });

      // Criterion 4: 3 decomposed parallel sub-queries executed
      const searchCalls = res.toolTrail.filter((t) => t.name === 'academic_search' && t.server === 'europepmc');
      assert.equal(searchCalls.length, 3);
      assert.ok(searchCalls.every((c) => c.summary.opened === 0), 'academic_search must emit opened: 0');
      assert.ok(searchCalls.every((c) => c.summary.retrieved > 0), 'academic_search must emit retrieved > 0');

      const openCalls = res.toolTrail.filter((t) => t.name === 'academic_open' && t.server === 'europepmc');
      assert.ok(openCalls.length >= 1);
      assert.ok(openCalls.every((c) => c.summary.retrieved === 0 && c.summary.opened === 1));

      // Top-level telemetry fields present
      assert.equal(res.fullTextOpenedCount, 1);
      assert.equal(res.citedCount, 2);
      assert.equal(res.filteredNoiseCount, 1, 'uncited zero-overlap conference_abstract must be filtered and counted');
      assert.equal(res.uncitedCount, 0);
      assert.ok(res.evidenceBuckets.cited.some((e) => e.recordId === 'MED:902'), 'cited conference_abstract must NEVER be dropped');
      assert.ok(!res.evidenceBuckets.uncited.some((e) => e.recordId === 'MED:901'), 'uncited zero-overlap noise must be dropped');
      assert.deepEqual(res.recencyMeta, {
        oldestCitedYear: 2012,
        newestCitedYear: 2022,
        hasRecencyGap: new Date().getFullYear() - 2022 > 8,
      });

      // System prompt emitted at runtime satisfies criterion 4 + 6
      assert.match(capturedSystemInstruction, /تفكيك السؤال متعدد الأجزاء/);
      assert.match(capturedSystemInstruction, /نازل\/صادر/);
      assert.match(capturedSystemInstruction, /عبر الجمجمة/);
      assert.match(capturedSystemInstruction, /ضلالة/);
      assert.match(capturedSystemInstruction, /مُزاح\/مُحرَّف/);
      assert.match(capturedSystemInstruction, /لا يثبت العدم/);
      assert.match(capturedSystemInstruction, /ملحوظة عن عمق القراءة والتغطية/);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('criterion 6: translation prompt, hub-medicine-health guidance, and citation helpers enforce terminology invariants and rigor', async () => {
  const origFetch = globalThis.fetch;
  let capturedTrSystem = '';
  try {
    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s.startsWith('https://generativelanguage.googleapis.com/')) {
        const payload = JSON.parse(init?.body || '{}');
        capturedTrSystem = payload?.systemInstruction?.parts?.[0]?.text || '';
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'ترجمة أكاديمية دقيقة.' }] } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(url, init);
    };

    await withTempEnv({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'offline-gemini-tr-key',
      LLM_MODEL: 'gemini-2.5-flash',
    }, async () => {
      await translateAcademicContent({
        sourceId: 'europepmc:term-check-1',
        text: 'Efferent motor commands perturbed via TMS during awake brain surgery.',
        sourceLang: 'en',
        targetLang: 'ar',
      });
    });

    assert.match(capturedTrSystem, /نازل \/ صادر/);
    assert.match(capturedTrSystem, /وارد \/ صاعد/);
    assert.match(capturedTrSystem, /ضلالة/);
    assert.match(capturedTrSystem, /وهم/);
    assert.match(capturedTrSystem, /عبر الجمجمة/);
    assert.match(capturedTrSystem, /عبر القحفية/);
    assert.match(capturedTrSystem, /مُزاح \/ مُحرَّف/);
    assert.match(capturedTrSystem, /جراحة الدماغ مع يقظة المريض/);
    assert.match(capturedTrSystem, /سلوك الاستخدام الاستجراري/);

    const medHub = getSpecializationById('hub-medicine-health');
    assert.match(medHub.systemGuidanceAr, /2018\+/);
    assert.match(medHub.systemGuidanceAr, /المراجعات المنهجية/);
    assert.match(medHub.systemGuidanceAr, /حجم العينة \(n\)/);

    assert.deepEqual(computeRecencyMeta([{ year: '2010' }, { year: '2015' }], 2026), {
      oldestCitedYear: 2010,
      newestCitedYear: 2015,
      hasRecencyGap: true,
    });
    assert.deepEqual(computeRecencyMeta([{ year: '2022' }], 2026), {
      oldestCitedYear: 2022,
      newestCitedYear: 2022,
      hasRecencyGap: false,
    });
    assert.deepEqual(computeRecencyMeta([], 2026), {
      oldestCitedYear: null,
      newestCitedYear: null,
      hasRecencyGap: false,
    });
    assert.equal(
      countUncitedParagraphs('## عنوان\n\nفقرة موثّقة طويلة نسبيًا تحتوي على مصدر معتمد [Study](https://europepmc.org/article/PMC/PMC1).\n\nفقرة علمية غير موثّقة طويلة بما يكفي لاختبار دالة عدّ الفقرات غير المسندة.'),
      1,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('criterion 7: public/ asset versions bumped to ?v=20270126 and Illuminated Shamsa / strict CSP / no-glyph invariants hold', async () => {
  const [html, css, js, exportJs, serverSrc] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/styles.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/export-utils.js', import.meta.url), 'utf8'),
    readFile(new URL('../server.mjs', import.meta.url), 'utf8'),
  ]);

  assert.equal((html.match(/\?v=20270126/g) || []).length, 2, 'public/index.html must contain both ?v=20270126 asset links');
  assert.doesNotMatch(html, /\?v=20270125/);
  assert.match(html, /\/styles\.css\?v=20270126/);
  assert.match(html, /\/app\.js\?v=20270126/);
  assert.match(js, /\.\/export-utils\.js\?v=20270126/);
  assert.match(html, /id="btnGeneralMode"/);
  assert.match(html, /id="tabBtnGeneral"/);
  assert.match(html, /id="scopeTabGeneral"/);
  assert.doesNotMatch(html, /btnCopyCite|نسخ العزو|reader-copy-group/);
  assert.doesNotMatch(js, /btnCopyCite|btn-copy-cite|نسخ العزو/);
  assert.doesNotMatch(exportJs, /btnCopyCite|btn-copy-cite|نسخ العزو/);

  for (const [name, content] of [['index.html', html], ['styles.css', css], ['app.js', js], ['export-utils.js', exportJs]]) {
    assert.doesNotMatch(content, /[✓●▾↗]/, `${name} must contain zero forbidden glyphs`);
    assert.doesNotMatch(content, /<img\b/i, `${name} must contain zero <img>`);
    assert.doesNotMatch(content, /\bstyle\s*=/i, `${name} must contain zero inline style=`);
    assert.doesNotMatch(content, /unsafe-inline/i, `${name} must contain zero unsafe-inline`);
  }
  assert.doesNotMatch(css, /<svg\b/i, 'styles.css must contain zero <svg>');
  assert.doesNotMatch(js, /<svg\b/i, 'app.js must contain zero <svg>');
  assert.doesNotMatch(exportJs, /<svg\b/i, 'export-utils.js must contain zero <svg>');
  const htmlSvgs = html.match(/<svg\b[^>]*>/gi) || [];
  assert.equal(htmlSvgs.length, 2, 'index.html must contain only the 2 decorative Shamsa SVGs');
  assert.doesNotMatch(serverSrc, /unsafe-inline/i, 'server.mjs CSP must contain zero unsafe-inline');
  const hexColors = [...new Set((css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((c) => c.toUpperCase()))];
  assert.deepEqual(hexColors.sort(), [
    '#12141E', '#18171C', '#191C2B', '#1F3D73', '#494754', '#82ADE8',
    '#875F16', '#BFB8C9', '#DFB45A', '#EFE8D5', '#F2ECDC', '#F7F2E4',
  ]);
});
