import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { encodeUrlParens, normalizeUrlForMatch, trimLabelAtBoundary, verifyCitationsInText } from '../src/core/citations.mjs';
import { applyEnvLines, getLlmConfig, getServerConfig, getTranslationConfig, isAllowedLocalSidecarUrl } from '../src/core/config.mjs';
import { detectAndSanitizeScriptBleed, getSmallTalkReply } from '../src/core/arabic.mjs';
import { createLruCache, createRateLimiter } from '../src/core/cache.mjs';
import {
  assertResolvedHostIsPublic,
  decodeHtmlEntities,
  detectTextLanguage,
  extractXmlBlocks,
  extractXmlTagText,
  fetchTextSafe,
  fetchTextWithAllowedHosts,
  sanitizeErrorText,
  stripHtmlAndXml,
} from '../src/core/http-utils.mjs';
import { callAnthropicText } from '../src/core/llm.mjs';
import { sanitizeMemoryPayload, shouldCompactMemory, trimSummarySafely } from '../src/core/memory.mjs';
import { ALLOWED_QURAN_MCP_TOOLS, callQuranMcpTool, quranMcpConnector } from '../src/servers/quran-mcp.mjs';
import { classifyAndPlanQuery, compactToolResultForLlm } from '../src/servers/shamela.mjs';
import {
  getSpecializationById,
  ISCED_SPECIALIZATIONS,
  LEGACY_SPECIALIZATION_ALIASES,
} from '../src/domains/isced.mjs';
import { runHybridAgent } from '../src/agent/research-agent.mjs';
import { doajConnector, halConnector, openaireConnector, wikibooksConnector, wikipediaConnector, wikisourceArConnector, wikisourceEnConnector } from '../src/servers/academic-backbone.mjs';
import { gutenbergConnector, internetArchiveConnector, turathConnector } from '../src/servers/book-connectors.mjs';
import { libretextsConnector, openstaxConnector } from '../src/servers/textbook-connectors.mjs';
import { resetConnectorResilience, withConnectorResilience } from '../src/servers/connector-kit.mjs';
import { coreConnector, openalexConnector } from '../src/servers/fulltext-connectors.mjs';
import {
  cleanGutenbergPlainText,
  cleanInternetArchiveOcrText,
  extractInternetArchiveOcrWithPage,
  cleanWorldBankPlainText,
  extractArxivHtmlFullText,
  extractGrobidTeiFullText,
  extractJatsFullText,
  extractLibreTextsHtmlFullText,
  extractOpenStaxPageData,
  extractWikimediaParsedHtmlText,
  resolveFullTextByDoi,
  scoreOcrReadability,
  stripBoilerplateAndOrderForms,
  selectRelevantExcerpt,
} from '../src/servers/fulltext-kit.mjs';
import { europepmcConnector, openfdaConnector } from '../src/servers/health-connectors.mjs';
import { worldbankConnector } from '../src/servers/humanities-social.mjs';
import { normalizeFindResponse } from '../src/servers/shamela.mjs';
import { ARXIV_API_DEFAULT_URL, ARXIV_MIN_INTERVAL_MS, arxivConnector, nvdConnector, ostiConnector, pubchemConnector, usgsConnector } from '../src/servers/stem-connectors.mjs';

const host = '127.0.0.1';
const timeoutMs = 10_000;
const accessToken = 'multi-source-test-token';
const accessHeaders = { 'X-Access-Token': accessToken };
const appChildren = [];
let mockServer;
let mockUrl;
let appNoKeysPort;
let appFullPort;
let appDeepSeekPort;
let appMetaPort;
let translateUpstreamHits = 0;
let lastTranslateBody = null;
let capturedAgentSystemPrompt = '';
let capturedAgentTools = [];
let capturedReasoningEfforts = [];
let capturedMetaPayloads = [];
let capturedMemoryPayloads = [];
let capturedCompactionPayloads = [];
let quranLastTafsirArgs = null;
let lastArxivSearchQuery = '';
let lastShamelaFindArgs = null;
let shamelaFailToolsList = false;
let llmMode = 'default';

const EXPECTED_10_HUBS = [
  ['hub-sharia', 'الشريعة والدراسات الإسلامية والقرآن'],
  ['hub-languages-history', 'اللغات والآداب والتاريخ والتراث'],
  ['hub-medicine-health', 'الطب والصيدلة والعلوم الصحية'],
  ['hub-computing', 'الحوسبة والذكاء الاصطناعي والأمن السيبراني'],
  ['hub-math-physics', 'الرياضيات والفيزياء والفلك'],
  ['hub-chemistry-bio-earth', 'الكيمياء والأحياء والبيئة وعلوم الأرض'],
  ['hub-engineering-energy', 'الهندسة والطاقة والعمارة والنقل'],
  ['hub-economy-business', 'الاقتصاد والمالية والإدارة والتمويل الإسلامي'],
  ['hub-law-social', 'القانون والعلوم الاجتماعية والسياسية والإعلام'],
  ['hub-education-general', 'التربية والمناهج والبحث الأكاديمي العام'],
];

function sendJson(res, body, status = 200, contentType = 'application/json', extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': contentType, ...extraHeaders });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readAppPort(stdout) {
  const lines = createInterface({ input: stdout });
  const timer = setTimeout(() => lines.close(), timeoutMs);
  try {
    for await (const line of lines) {
      const m = line.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)$/);
      if (m) return Number(m[1]);
    }
    throw new Error('Server did not emit its loopback URL.');
  } finally {
    clearTimeout(timer);
    lines.close();
    stdout.resume();
  }
}

async function handleMockRequest(req, res) {
  const u = new URL(req.url || '/', `http://${host}`);
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) raw += chunk;

  // 1. Shamela MCP mock
  if (u.pathname === '/shamela') {
    const body = JSON.parse(raw || '{}');
    if (body.method === 'initialize') {
      return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { serverInfo: { title: 'الشاملة Mock', version: '8.1.0' } } });
    }
    if (body.method === 'tools/list') {
      if (shamelaFailToolsList) {
        return sendJson(res, { error: 'upstream bad gateway' }, 502);
      }
      return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'shamela_find', description: 'find', inputSchema: { type: 'object', properties: {} } }] } });
    }
    if (body.params?.name === 'shamela_find') {
      lastShamelaFindArgs = body.params?.arguments || null;
    }
    return sendJson(res, { jsonrpc: '2.0', id: body.id, result: { structuredContent: { layers: [], evidence: { sources: [] } } } });
  }

  // 2. Quran MCP mock (real edition-keyed object shape)
  if (u.pathname === '/quran-mcp') {
    const body = JSON.parse(raw || '{}');
    if (body.params?.name === 'search_quran') {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ results: [{ surah: 2, ayah: 153, ayah_key: '2:153', text: 'يَـٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُوا۟ ٱسْتَعِينُوا۟ بِٱلصَّبْرِ وَٱلصَّلَوٰةِ' }] }) }],
        },
      });
    }
    if (body.params?.name === 'fetch_quran') {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ayahs: ['2:153'],
              results: {
                'ar-uthmani-hafs': [{ ayah: '2:153', text: 'فَٱصْبِرْ صَبْرًا جَمِيلًا' }],
              },
            }),
          }],
        },
      });
    }
    quranLastTafsirArgs = body.params?.arguments || null;
    if (!quranLastTafsirArgs?.editions) {
      return sendJson(res, {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: '[invalid_request] ayahs and editions are required unless continuation is provided' }],
        },
      });
    }
    return sendJson(res, {
      jsonrpc: '2.0',
      id: body.id,
      result: {
        content: [{
          type: 'text',
          text: JSON.stringify({
            ayahs: ['2:153'],
            results: {
              'ar-al-wasit': [{ ayahs: ['2:153'], range: '2:153', text: 'تفسير الصبر الجميل من الوسيط.' }],
            },
          }),
        }],
      },
    });
  }

  // 3. Europe PMC mock (search + fullTextXML with JATS author & year)
  if (u.pathname === '/europepmc/search') {
    return sendJson(res, {
      hitCount: 1,
      resultList: {
        result: [{
          id: '12345678',
          source: 'MED',
          pmcid: 'PMC999999',
          pmid: '12345678',
          doi: '10.1000/test.epmc',
          title: 'Metformin Effects on Insulin Resistance',
          authorString: 'Al-Harbi A, Smith B.',
          pubYear: '2026',
          journalTitle: 'Open Medicine Journal',
          isOpenAccess: 'Y',
          abstractText: 'Metformin reduced HOMA-IR by 24.5% (p=0.002, 95% CI 18.1-30.9).',
        }],
      },
    });
  }
  if (u.pathname === '/europepmc/PMC999999/fullTextXML') {
    return sendJson(
      res,
      '<article><front><article-meta><title-group><article-title>Metformin Effects on Insulin Resistance</article-title></title-group><contrib-group><contrib contrib-type="author"><name><surname>Al-Harbi</surname><given-names>Ali</given-names></name></contrib></contrib-group><pub-date><year>2026</year></pub-date><abstract>Full OA abstract (p=0.002).</abstract></article-meta></front><body><p>Randomized cohort n=120 patients.</p></body></article>',
      200,
      'application/xml'
    );
  }
  if (u.pathname === '/europepmc/PMC777777/fullTextXML') {
    return sendJson(res, { error: 'EBI timeout simulation' }, 502);
  }

  // 3b. NCBI PMC efetch & ID Converter mocks
  if (u.pathname === '/ncbi/efetch.fcgi') {
    const pmcId = u.searchParams.get('id') || '';
    if (pmcId === 'PMC777777' || pmcId === 'PMC6405115') {
      return sendJson(
        res,
        `<pmc-articleset><article><front><article-meta><title-group><article-title>Fallback Study ${pmcId}</article-title></title-group><contrib-group><contrib contrib-type="author"><name><surname>Hassan</surname><given-names>Omar</given-names></name></contrib></contrib-group><pub-date><year>2026</year></pub-date><abstract><p>Abstract for ${pmcId} describing clinical trial parameters.</p></abstract></article-meta><journal-meta><journal-title>Open Science Archive</journal-title></journal-meta></front><body><sec><title>Methods</title><p>Double-blind randomized controlled methodology across 240 participants with standardized protocol measurements and longitudinal follow-up over twelve months.</p></sec><sec><title>Results</title><p>Primary outcome improved significantly by 31.2% (p=0.001, 95% CI 22.4-40.0) in the intervention arm compared with control.</p></sec><ref-list><title>References</title><ref id="r1"><mixed-citation>Should be stripped citation 2020.</mixed-citation></ref></ref-list></body></article></pmc-articleset>`,
        200,
        'application/xml'
      );
    }
    return sendJson(res, '<pmc-articleset/>', 200, 'application/xml');
  }
  if (u.pathname === '/idconv/' || u.pathname === '/idconv') {
    const ids = (u.searchParams.get('ids') || '').toLowerCase();
    if (ids === '10.1371/journal.pone.0213507') {
      return sendJson(res, { records: [{ doi: ids, pmcid: 'PMC6405115' }] });
    }
    return sendJson(res, { records: [{}] });
  }

  // 4. openFDA mock: drug/label set_id returns full label; other searches return 429 for graceful degradation!
  if (u.pathname === '/openfda/drug/label.json' && (u.searchParams.get('search') || '').includes('set_id')) {
    return sendJson(res, {
      results: [{
        set_id: '0098dec4-f0e5-45d5-8aa4-5d0faf9ab142',
        effective_time: '20260115',
        openfda: { brand_name: ['Glucophage'], generic_name: ['Metformin Hydrochloride'], manufacturer_name: ['Example Pharma'] },
        boxed_warning: ['Lactic acidosis is a rare but serious metabolic complication.'],
        indications_and_usage: ['Indicated as an adjunct to diet and exercise to improve glycemic control in adults with type 2 diabetes mellitus.'],
        dosage_and_administration: ['Starting dose is 500 mg orally twice daily with meals.'],
        contraindications: ['Severe renal impairment (eGFR below 30 mL/min/1.73 m2).'],
      }],
    });
  }
  if (u.pathname.startsWith('/openfda/')) {
    return sendJson(res, { error: { message: 'rate limited' } }, 429, 'application/json', { 'Retry-After': '0' });
  }

  // 5. arXiv Atom XML & HTML mocks
  if (u.pathname === '/arxiv') {
    const idList = u.searchParams.get('id_list') || '';
    if (idList === '2407.20595v1') {
      return sendJson(res, `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>http://arxiv.org/abs/2407.20595v1</id>
            <published>2024-07-29T00:00:00Z</published>
            <title>LaTeXML Fulltext Demo Paper</title>
            <summary>Short Atom summary for demo paper.</summary>
            <author><name>Ada Lovelace</name></author>
          </entry>
        </feed>`, 200, 'application/atom+xml');
    }
    if (idList === 'math/0601001v1') {
      return sendJson(res, `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>http://arxiv.org/abs/math/0601001v1</id>
            <published>2006-01-10T00:00:00Z</published>
            <title>Attention Mechanisms Survey</title>
            <summary>Self-attention scales quadratically with sequence length.</summary>
            <author><name>Jane Doe</name></author>
          </entry>
        </feed>`, 200, 'application/atom+xml');
    }
    lastArxivSearchQuery = u.searchParams.get('search_query') || '';
    return sendJson(res, `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>http://arxiv.org/abs/math/0601001v1</id>
          <published>2026-01-10T00:00:00Z</published>
          <title>Attention Mechanisms Survey</title>
          <summary>Self-attention scales quadratically with sequence length.</summary>
          <author><name>Jane Doe</name></author>
        </entry>
      </feed>`, 200, 'application/atom+xml');
  }
  if (u.pathname === '/arxiv-html/2407.20595v1') {
    const bodyPara = 'This section presents our detailed mathematical derivation and empirical benchmark measurements across multilingual academic corpora, showing consistent accuracy gains without external runtime dependencies. '.repeat(4);
    return sendJson(res, `<!doctype html><html><head><script>evilScript()</script></head><body>
      <nav>Skip navigation menu</nav>
      <article class="ltx_document">
        <div class="ltx_abstract"><h6 class="ltx_title ltx_title_abstract">Abstract</h6><p class="ltx_p">Unique abstract sentence for deduplication check.</p></div>
        <section class="ltx_section"><h2 class="ltx_title">1 Introduction</h2><p class="ltx_p">${bodyPara}</p></section>
        <section class="ltx_bibliography"><h2 class="ltx_title">References</h2><p class="ltx_p">Bibliography entry must be omitted.</p></section>
      </article>
    </body></html>`, 200, 'text/html');
  }
  if (u.pathname.startsWith('/arxiv-html/')) {
    return sendJson(res, 'Not found', 404, 'text/plain');
  }

  // 5b. DOAJ mock (returns DOI already prefixed with https://doi.org/)
  if (u.pathname.startsWith('/doaj/search/articles/')) {
    return sendJson(res, {
      total: 1,
      results: [{
        id: 'doaj-rec-1',
        bibjson: {
          title: 'Open Access DOI Normalization',
          abstract: 'Testing double DOI prefix stripping.',
          year: '2026',
          journal: { title: 'Test OA Journal', language: ['EN'] },
          author: [{ name: 'Noor Ahmad' }],
          identifier: [{ type: 'doi', id: 'https://doi.org/10.1234/abc' }],
        },
      }],
    });
  }
  if (u.pathname === '/doaj/articles/doaj-rec-1') {
    return sendJson(res, {
      id: 'doaj-rec-1',
      bibjson: {
        title: 'DOAJ Cascade Article',
        abstract: 'Fallback DOAJ abstract text.',
        year: '2026',
        journal: { title: 'DOAJ Test Journal', language: ['EN'] },
        author: [{ name: 'Noor Ahmad' }],
        identifier: [{ type: 'doi', id: '10.1371/journal.pone.0213507' }],
      },
    });
  }

  // 5c. OpenAIRE v2 mock (ID containing :: without DOI, plus id lookup for DOI cascade)
  if (u.pathname === '/openaire/graph/v2/researchProducts') {
    const reqId = u.searchParams.get('id') || '';
    if (reqId === 'oa-rec-doi') {
      return sendJson(res, {
        header: { numFound: 1 },
        results: [{
          id: 'oa-rec-doi',
          mainTitle: 'OpenAIRE Cascade Article',
          descriptions: ['OpenAIRE fallback abstract.'],
          publicationDate: '2026-03-01',
          authors: [{ fullName: 'Sara Ali' }],
          pids: [{ scheme: 'doi', value: '10.1371/journal.pone.0213507' }],
        }],
      });
    }
    return sendJson(res, {
      header: { numFound: 1 },
      results: [{
        id: 'openaire____::3bc409f10248abcd1234',
        mainTitle: 'Transformer Architectures for Arabic',
        descriptions: ['OpenAIRE research product without DOI.'],
        publicationDate: '2026-03-01',
        authors: [{ fullName: 'Sara Ali' }],
        pids: [],
        instances: [],
      }],
    });
  }

  // 5c2. HAL & OSTI mocks for DOI cascade
  if (u.pathname === '/hal/search/' || u.pathname === '/hal/search') {
    return sendJson(res, {
      response: {
        numFound: 1,
        docs: [{
          docid: '42',
          halId_s: 'hal-01234567',
          title_s: ['HAL Cascade Paper'],
          authFullName_s: ['Laila Haddad'],
          abstract_s: ['HAL fallback abstract.'],
          producedDateY_i: 2026,
          language_s: ['en'],
          doiId_s: '10.1371/journal.pone.0213507',
        }],
      },
    });
  }
  if (u.pathname === '/osti/12345') {
    return sendJson(res, {
      osti_id: '12345',
      title: 'OSTI Cascade Report',
      description: 'OSTI fallback abstract.',
      authors: ['Rami Saleh'],
      publication_date: '2026-01-01',
      doi: '10.1371/journal.pone.0213507',
    });
  }

  // 5d. USGS mock (ignores page_size and returns 15 rows; single ID supports DOI cascade)
  if (u.pathname === '/usgs' || u.pathname === '/usgs/') {
    const records = Array.from({ length: 15 }, (_, idx) => ({
      indexId: `usgs-${idx + 1}`,
      title: `Seismic Survey Report ${idx + 1}`,
      publicationYear: 2025,
      docAbstract: `Report abstract ${idx + 1}`,
    }));
    return sendJson(res, { records });
  }
  if (u.pathname === '/usgs/usgs-1') {
    return sendJson(res, {
      indexId: 'usgs-1',
      title: 'USGS Cascade Publication',
      publicationYear: 2025,
      docAbstract: 'USGS fallback abstract.',
      doi: '10.1371/journal.pone.0213507',
    });
  }

  // 5e. PubChem mock returning 404 for unknown compound
  if (u.pathname.startsWith('/pubchem/')) {
    return sendJson(res, { Fault: { Code: 'PUGREST.NotFound', Message: 'No records found' } }, 404);
  }

  // 6. ERIC JSON-as-text/plain mock
  if (u.pathname === '/eric') {
    return sendJson(res, JSON.stringify({
      response: {
        numFound: 1,
        docs: [{ id: 'ED500239', title: 'Understanding Curriculum', author: ['Hewitt, T.'], description: 'A foundational curriculum text.', publicationdateyear: 2024 }],
      },
    }), 200, 'text/plain');
  }

  // 7. World Bank v3 mock (normalizes http:// to https://, supports txturl & SSRF test IDs)
  if (u.pathname === '/worldbank') {
    const reqId = u.searchParams.get('id') || '';
    if (reqId === '99990001') {
      return sendJson(res, JSON.stringify({
        total: 1,
        documents: {
          D1: {
            id: '99990001',
            display_title: 'Redirect SSRF Test Report',
            url: 'http://documents.worldbank.org/curated/en/99990001',
            txturl: `${mockUrl}/wb-txt/redirect-evil.txt`,
            docdt: '2025-05-01',
            abstracts: { 'cdata!': 'Abstract for redirect SSRF test.' },
          },
        },
      }), 200, 'text/plain');
    }
    if (reqId === '99990002') {
      return sendJson(res, JSON.stringify({
        total: 1,
        documents: {
          D1: {
            id: '99990002',
            display_title: 'Blocked Host Test Report',
            url: 'http://documents.worldbank.org/curated/en/99990002',
            txturl: 'https://evil.example/leak.txt',
            docdt: '2025-05-01',
            abstracts: { 'cdata!': 'Safe abstract fallback when host blocked.' },
          },
        },
      }), 200, 'text/plain');
    }
    return sendJson(res, JSON.stringify({
      total: 1,
      documents: {
        D1: {
          id: '32426766',
          display_title: 'Islamic Finance and Inclusion',
          url: 'http://documents.worldbank.org/curated/en/834381601013056532',
          txturl: `${mockUrl}/wb-txt/32426766.txt`,
          docdt: '2025-05-01',
          abstracts: { 'cdata!': 'Report on Sukuk and financial inclusion.' },
        },
      },
    }), 200, 'text/plain');
  }
  if (u.pathname === '/wb-txt/32426766.txt') {
    const rawWb = '\uFEFF----\nPage 1 of 40\n\nIslamic finance mechanisms including sukuk and murabaha expand financial inclusion across emerging economies by offering asset-backed structures.\f2\n====\nEmpirical findings across twelve countries demonstrate measurable reductions in financing exclusion among small enterprises and rural households.';
    return sendJson(res, rawWb, 200, 'text/plain');
  }
  if (u.pathname === '/wb-txt/redirect-evil.txt') {
    res.writeHead(302, { Location: 'https://evil.example/ssrf.txt' });
    res.end();
    return;
  }

  // 7b. OpenAlex & GROBID TEI content mocks
  if (u.pathname === '/openalex/works') {
    return sendJson(res, {
      meta: { count: 1 },
      results: [{
        id: 'https://openalex.org/W123456',
        doi: 'https://doi.org/10.9999/oa-test',
        title: 'OpenAlex Fulltext Demo',
        publication_year: 2026,
        language: 'en',
        authorships: [{ author: { display_name: 'Nadia Karim' } }],
        primary_location: { source: { display_name: 'OpenAlex Journal' } },
        open_access: { is_oa: true },
        abstract_inverted_index: { OpenAlex: [0], abstract: [1], text: [2] },
        has_content: { grobid_xml: true },
        content_urls: { grobid_xml: `${mockUrl}/oa-content/W123456.xml` },
      }],
    });
  }
  const decodedPath = (() => {
    try { return decodeURIComponent(u.pathname); } catch { return u.pathname; }
  })();
  if (u.pathname === '/openalex/works/W123456' || decodedPath.startsWith('/openalex/works/https://doi.org/10.9999/oa-only')) {
    return sendJson(res, {
      id: 'https://openalex.org/W123456',
      doi: 'https://doi.org/10.9999/oa-only',
      title: 'OpenAlex GROBID Study',
      publication_year: 2026,
      language: 'en',
      authorships: [{ author: { display_name: 'Nadia Karim' } }],
      primary_location: { source: { display_name: 'OpenAlex Journal' } },
      open_access: { is_oa: true },
      abstract_inverted_index: { Fallback: [0], OpenAlex: [1], abstract: [2] },
      has_content: { grobid_xml: true },
      content_urls: { grobid_xml: `${mockUrl}/oa-content/W123456.xml` },
    });
  }
  if (decodedPath.startsWith('/openalex/works/https://doi.org/')) {
    return sendJson(res, { id: 'https://openalex.org/W000', has_content: { grobid_xml: false }, content_urls: {} });
  }
  if (u.pathname === '/oa-content/W123456.xml') {
    return sendJson(res, `<html><body><tei><teiHeader><profileDesc><abstract><p>Legacy TEI abstract summary for OpenAlex study.</p></abstract></profileDesc></teiHeader><text><div><head>Methods</head><p>We analyzed open-access scholarly repositories using structured TEI parsing across fifty institutions to evaluate retrieval completeness and reproducibility.</p></div><div><head>Results</head><p>Full-text recovery reached 74% with clean section headings and accurate metadata preservation across multiple disciplines.</p></div><back><listBibl><biblStruct>Should drop reference</biblStruct></listBibl></back></text></tei></body></html>`, 200, 'application/xml');
  }

  // 7c. CORE v3 mocks (including restricted placeholder guard)
  if (u.pathname === '/core/search/works') {
    const q = u.searchParams.get('q') || '';
    if (q.includes('10.9999/none')) {
      return sendJson(res, { totalHits: 0, results: [] });
    }
    if (q.includes('10.9999/core-restricted')) {
      return sendJson(res, {
        totalHits: 1,
        results: [{ id: 98766, title: 'Restricted CORE Record', fullText: 'Not available for public API users. Please subscribe for institutional access.' }],
      });
    }
    return sendJson(res, {
      totalHits: 2,
      results: [
        {
          id: 98765,
          doi: '10.9999/core-only',
          title: 'CORE Open Repository Paper',
          yearPublished: 2026,
          authors: [{ name: 'Tariq Mansour' }],
          abstract: 'CORE search abstract text.',
          fullText: 'This open repository manuscript provides complete full-text empirical evidence on renewable grid integration, microgrid stability, and battery storage economics across arid regions.',
        },
        {
          id: 98766,
          title: 'Restricted CORE Placeholder Paper',
          yearPublished: 2025,
          authors: ['Restricted Author'],
          abstract: 'Short abstract only.',
          fullText: 'Not available for public API users. Contact publisher.',
        },
      ],
    });
  }
  if (u.pathname === '/core/works/98765') {
    return sendJson(res, {
      id: 98765,
      doi: '10.9999/core-only',
      title: 'CORE Open Repository Paper',
      yearPublished: 2026,
      authors: [{ name: 'Tariq Mansour' }],
      abstract: 'CORE search abstract text.',
      fullText: 'This open repository manuscript provides complete full-text empirical evidence on renewable grid integration, microgrid stability, and battery storage economics across arid regions.',
    });
  }
  if (u.pathname === '/core/works/98766') {
    return sendJson(res, {
      id: 98766,
      title: 'Restricted CORE Placeholder Paper',
      yearPublished: 2025,
      authors: ['Restricted Author'],
      abstract: 'Short abstract only.',
      fullText: 'Not available for public API users.',
    });
  }

  // 8. NVD CVE 2.0 mock (out-of-order + CVSS v2 without explicit baseSeverity)
  if (u.pathname === '/nvd') {
    return sendJson(res, {
      totalResults: 2,
      vulnerabilities: [
        {
          cve: {
            id: 'CVE-2019-0002',
            published: '2019-05-01T00:00:00.000',
            descriptions: [{ lang: 'en', value: 'Older CVSS v2 issue.' }],
            metrics: { cvssMetricV2: [{ cvssData: { version: '2.0', baseScore: 7.5 } }] },
          },
        },
        {
          cve: {
            id: 'CVE-2026-0001',
            published: '2026-02-01T00:00:00.000',
            descriptions: [{ lang: 'en', value: 'Buffer overflow in example parser.' }],
            metrics: { cvssMetricV31: [{ cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL' } }] },
          },
        },
      ],
    });
  }

  // 9. Met Museum v1.1 mock
  if (u.pathname === '/met/v1.1/search') {
    return sendJson(res, { total: 1, objectIDs: [383962] });
  }
  if (u.pathname === '/met/v1/objects/383962') {
    return sendJson(res, { objectID: 383962, title: 'Islamic Astrolabe', department: 'Islamic Art', objectDate: '14th century', medium: 'Brass', isPublicDomain: true });
  }

  // 10. Translation LLM mock
  if (u.pathname === '/translate-llm/chat/completions') {
    translateUpstreamHits += 1;
    lastTranslateBody = JSON.parse(raw || '{}');
    const content = JSON.stringify({
      translatedTitle: 'آثار الميتفورمين على مقاومة الإنسولين',
      translatedText: 'خفض الميتفورمين مؤشر HOMA-IR بنسبة 24.5% (p=0.002، فترة الثقة 95% بين 18.1-30.9).',
    });
    return sendJson(res, { choices: [{ message: { role: 'assistant', content } }] });
  }

  // 11. Main Research LLM mock
  if (u.pathname === '/llm/chat/completions') {
    const body = JSON.parse(raw || '{}');
    const sys = body.messages.find((m) => m.role === 'system')?.content || '';
    const toolTurns = body.messages.filter((m) => m.role === 'tool').length;

    if (llmMode === 'memory_check') {
      capturedMemoryPayloads.push(body);
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-mem', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'white holes', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      const answer = [
        'استنادًا إلى السياق السابق حول الثقوب البيضاء، هذه دراسة حالية [Metformin Study](https://europepmc.org/article/PMC/PMC999999)',
        'ومحاولة لإحالة رابط من الذاكرة غير مُرجَع من الأدوات [Memory URL](https://arxiv.org/abs/0704.1746v4).',
      ].join(' ');
      return sendJson(res, { choices: [{ message: { role: 'assistant', content: answer } }] });
    }

    if (llmMode === 'memory_compaction' || llmMode === 'memory_compaction_fail') {
      if (sys.includes('أنت مساعد ضغط سياق بحثي')) {
        capturedCompactionPayloads.push(body);
        if (llmMode === 'memory_compaction_fail') {
          return sendJson(res, { error: { message: 'Temporary summarizer outage' } }, 500);
        }
        const summary = [
          '١. الموضوع الرئيس ومسار البحث',
          'دراسة الثقوب البيضاء والانتقال الكمومي من الثقب الأسود.',
          '٢. قيود المستخدم وتفضيلات الأسلوب',
          'التمييز الصريح بين البنية النظرية الرياضية والأثر الرصدي المحتمل.',
          '٣. أبرز الكيانات والمصطلحات والمعادلات',
          'White Holes، المفردة r = 0، معادلة أينشتاين، باردين (Bardeen).',
          '٤. مقابض المصادر المحورية',
          'arxiv:1811.06683v2',
          '٥. النقاط المغطّاة والأسئلة المفتوحة',
          'تفصيل المعادلات الرياضية.',
        ].join('\n');
        return sendJson(res, { choices: [{ message: { role: 'assistant', content: summary } }] });
      }
      capturedMemoryPayloads.push(body);
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-mc', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'white holes', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'تم دمج الملخص مع المصادر الموثّقة [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (llmMode === 'shamela_filters_and_tier') {
      capturedReasoningEfforts.push(body.reasoning_effort || '');
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-sf', type: 'function', function: { name: 'shamela_find', arguments: JSON.stringify({ keywords: ['الفقه'] }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'تم البحث وفق المرشّحات المطلوبة.' } }],
      });
    }

    if (llmMode === 'meta_full_loop') {
      capturedMetaPayloads.push(body);
      if (toolTurns < 5) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: `tc-meta-${toolTurns}`,
                  type: 'function',
                  function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: `metformin step ${toolTurns}`, limit: 2 }) },
                },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'نتيجة ميتا الموثّقة [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (llmMode === 'merge_open') {
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-s', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      if (toolTurns === 1) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-o', type: 'function', function: { name: 'academic_open', arguments: JSON.stringify({ server: 'europepmc', id: 'PMC999999' }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'تم فتح النص الكامل [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (llmMode === 'shamela_fail') {
      if (toolTurns === 0) {
        return sendJson(res, {
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'tc-epmc2', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin', limit: 2 }) } },
              ],
            },
          }],
        });
      }
      return sendJson(res, {
        choices: [{ message: { role: 'assistant', content: 'نجح البحث البديل [Metformin Study](https://europepmc.org/article/PMC/PMC999999).' } }],
      });
    }

    if (toolTurns === 0) {
      capturedAgentSystemPrompt = sys;
      capturedAgentTools = (body.tools || []).map((t) => t.function?.name);
      return sendJson(res, {
        choices: [{
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'tc-epmc', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'europepmc', query: 'metformin insulin resistance', limit: 3 }) } },
              { id: 'tc-fda', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'openfda', query: 'metformin', limit: 3 }) } },
              { id: 'tc-arx', type: 'function', function: { name: 'academic_search', arguments: JSON.stringify({ server: 'arxiv', query: 'attention transformer', limit: 2 }) } },
            ],
          },
        }],
      });
    }
    const toolMsgs = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.ok(toolMsgs.some((c) => c.includes('<external_source_data server="europepmc">')));
    const answer = [
      'أظهرت دراسة منشورة أن الميتفورمين خفّض مقاومة الإنسولين بنسبة 24.5% (p=0.002) [Metformin Study (2026)](https://europepmc.org/article/PMC/PMC999999).',
      'ولأغراض التحقّق المرجعي، هذه إحالة مزيفة غير مسموحة [Bad](javascript:alert(1)) وإحالة لم تُرجَع من الأدوات [Fake](https://open.fda.gov/apis/drug/label/fake).',
    ].join(' ');
    return sendJson(res, { choices: [{ message: { role: 'assistant', content: answer } }] });
  }

  return sendJson(res, { error: `Unmocked path: ${u.pathname}` }, 404);
}

async function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: host,
      PORT: '0',
      SHAMELA_MCP_URL: `${mockUrl}/shamela`,
      QURAN_MCP_URL: `${mockUrl}/quran-mcp`,
      EUROPEPMC_API_URL: `${mockUrl}/europepmc`,
      OPENFDA_API_URL: `${mockUrl}/openfda`,
      ARXIV_API_URL: `${mockUrl}/arxiv`,
      ERIC_API_URL: `${mockUrl}/eric`,
      WORLDBANK_API_URL: `${mockUrl}/worldbank`,
      NVD_API_URL: `${mockUrl}/nvd`,
      MET_API_URL: `${mockUrl}/met`,
      LLM_BASE_URL: `${mockUrl}/llm`,
      LLM_PROVIDER: 'compatible',
      LLM_MODEL: '',
      LLM_API_KEY: '',
      DEEPSEEK_API_KEY: '',
      META_API_KEY: '',
      MODEL_API_KEY: '',
      OPENAI_API_KEY: '',
      GEMINI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      TRANSLATION_API_KEY: '',
      TRANSLATION_PROVIDER: '',
      OPENALEX_API_KEY: '',
      CORE_API_KEY: '',
      OCR_SIDECAR_URL: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  appChildren.push(child);
  await once(child, 'spawn');
  return readAppPort(child.stdout);
}

function request(port, path, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const payloadStr = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = httpRequest({
      hostname: host,
      port,
      path,
      method,
      agent: false,
      headers: payloadStr === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout: ${path}`)));
    req.end(payloadStr);
  });
}

async function pollJob(port, jobId) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request(port, `/api/research/jobs/${jobId}`, { headers: accessHeaders });
    const data = JSON.parse(res.body);
    if (data.status !== 'running') return data;
    await delay(25);
  }
  throw new Error('Job polling timed out');
}

before(async () => {
  mockServer = createServer(handleMockRequest);
  mockServer.listen(0, host);
  await once(mockServer, 'listening');
  mockUrl = `http://${host}:${mockServer.address().port}`;
  [appNoKeysPort, appFullPort, appDeepSeekPort, appMetaPort] = await Promise.all([
    startServer({}),
    startServer({
      APP_ACCESS_TOKEN: accessToken,
      LLM_API_KEY: 'offline-research-key',
      TRANSLATION_PROVIDER: 'compatible',
      TRANSLATION_MODEL: 'gpt-6-luna',
      TRANSLATION_BASE_URL: `${mockUrl}/translate-llm`,
      TRANSLATION_API_KEY: 'offline-translate-key',
      TRANSLATION_REASONING_EFFORT: 'none',
    }),
    startServer({
      APP_ACCESS_TOKEN: accessToken,
      LLM_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: 'offline-ds-key',
      LLM_BASE_URL: `${mockUrl}/llm`,
      LLM_REASONING_EFFORT: '',
    }),
    startServer({
      APP_ACCESS_TOKEN: accessToken,
      LLM_PROVIDER: 'meta',
      META_API_KEY: 'offline-meta-key',
      LLM_BASE_URL: `${mockUrl}/llm`,
      LLM_REASONING_EFFORT: '',
      TRANSLATION_PROVIDER: 'meta',
      TRANSLATION_BASE_URL: `${mockUrl}/translate-llm`,
      TRANSLATION_REASONING_EFFORT: 'none',
    }),
  ]);
});

after(async () => {
  await Promise.all(appChildren.map(async (child) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }));
  if (mockServer?.listening) {
    mockServer.close();
    mockServer.closeAllConnections();
    await once(mockServer, 'close');
  }
});

test('all 10 Research Hubs match exact IDs/labels and resolve all 21 legacy ISCED-F aliases', async () => {
  assert.equal(ISCED_SPECIALIZATIONS.length, 10);
  assert.deepEqual(ISCED_SPECIALIZATIONS.map((s) => [s.id, s.nameAr]), EXPECTED_10_HUBS);

  const legacyKeys = Object.keys(LEGACY_SPECIALIZATION_ALIASES);
  assert.equal(legacyKeys.length, 21);
  for (const oldId of legacyKeys) {
    const resolved = getSpecializationById(oldId);
    assert.ok(resolved, `expected legacy alias ${oldId} to resolve`);
    assert.equal(resolved.id, LEGACY_SPECIALIZATION_ALIASES[oldId]);
  }
  assert.equal(getSpecializationById('isced-02-sharia').id, 'hub-sharia');

  const res = await request(appNoKeysPort, '/api/specializations');
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.specializations.length, 10);
  assert.equal(Object.keys(data.aliases || {}).length, 21);
  assert.equal(data.aliases['isced-09-medicine'], 'hub-medicine-health');
  assert.equal(data.maxActiveServers, 5);
});

test('server registry exposes 28 connectors (26 keyless available + 2 optional-key) with 25 supporting full open', async () => {
  const payload = JSON.parse((await request(appNoKeysPort, '/api/servers')).body);
  assert.equal(payload.servers.length, 28);
  const keyless = payload.servers.filter((s) => !s.needsKey);
  const optionalKey = payload.servers.filter((s) => s.needsKey);
  assert.equal(keyless.length, 26);
  for (const s of keyless) {
    assert.equal(s.available, true, `${s.id} should be available without API keys`);
  }
  assert.deepEqual(optionalKey.map((s) => s.id).sort(), ['core', 'openalex']);
  for (const s of optionalKey) {
    assert.equal(s.available, false, `${s.id} should be unavailable without its optional API key`);
  }
  const openIds = payload.servers.filter((s) => s.supportsOpen).map((s) => s.id).sort();
  assert.deepEqual(openIds, [
    'arxiv',
    'clinicaltrials',
    'core',
    'doaj',
    'europepmc',
    'gutenberg',
    'hal',
    'internet_archive',
    'libretexts',
    'met_museum',
    'openaire',
    'openalex',
    'openfda',
    'openstax',
    'osti',
    'pubchem',
    'quran_mcp',
    'shamela',
    'turath',
    'usgs',
    'wikibooks',
    'wikipedia',
    'wikisource_ar',
    'wikisource_en',
    'worldbank',
  ]);
});

test('custom server stack enforces max-5 cap and rejects unknown servers', async () => {
  const tooMany = await request(appNoKeysPort, '/api/research/jobs', {
    body: { question: 'اختبار', options: { serverIds: ['shamela', 'europepmc', 'openfda', 'arxiv', 'eric', 'nvd'] } },
  });
  assert.equal(tooMany.status, 400);
  assert.equal(JSON.parse(tooMany.body).error, 'TOO_MANY_SERVERS');

  const unknown = await request(appNoKeysPort, '/api/research/jobs', {
    body: { question: 'اختبار', options: { serverIds: ['evil_ssrf_server'] } },
  });
  assert.equal(unknown.status, 400);
  assert.equal(JSON.parse(unknown.body).error, 'UNKNOWN_SERVER');
});

test('multi-source custom stack degrades gracefully when one server returns 429 and verifies cross-connector citations', async () => {
  const start = await request(appFullPort, '/api/research/jobs', {
    headers: accessHeaders,
    body: {
      question: 'أثر الميتفورمين على مقاومة الإنسولين',
      options: { serverIds: ['europepmc', 'openfda', 'arxiv'] },
    },
  });
  assert.equal(start.status, 202);
  const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
  assert.equal(job.status, 'done');
  assert.ok(capturedAgentTools.includes('academic_search'));
  assert.ok(capturedAgentSystemPrompt.includes('<external_source_data>'));

  // openFDA returned 429, yet Europe PMC & arXiv still succeeded!
  const fdaStep = job.result.toolTrail.find((t) => t.server === 'openfda');
  assert.equal(fdaStep.ok, false);
  const epmcStep = job.result.toolTrail.find((t) => t.server === 'europepmc');
  assert.equal(epmcStep.ok, true);
  assert.equal(job.result.evidenceSources.some((s) => s.serverId === 'europepmc' && s.originalTitle.includes('Metformin')), true);
  assert.equal(job.result.evidenceSources.some((s) => s.serverId === 'arxiv'), true);

  // Strict citation verification: 1 verified (europepmc), 2 unverified (javascript: + unreturned openfda URL)
  assert.equal(job.result.verification.verifiedCount, 1);
  assert.equal(job.result.verification.unverifiedCount, 2);
  assert.equal(job.result.verification.allVerified, false);
});

test('unit check: verifyCitationsInText rejects spoofed, javascript, and cross-domain URLs', () => {
  const verified = new Set(['https://shamela.ws/book/1/2', 'https://arxiv.org/abs/2601.12345v1']);
  const allow = [/^https?:\/\/shamela\.ws\/book\/\d+\/\d+$/, /^https:\/\/arxiv\.org\/abs\/[A-Za-z0-9._-]+$/];
  const sample = 'A [ok1](https://shamela.ws/book/1/2) B [ok2](https://arxiv.org/abs/2601.12345v1) C [bad1](https://evil.example/book/1/2) D [bad2](javascript:alert(1)) E [bad3](https://arxiv.org/abs/9999.99999v1)';
  const res = verifyCitationsInText(sample, verified, allow);
  assert.equal(res.total, 5);
  assert.equal(res.verifiedCount, 2);
  assert.equal(res.unverifiedCount, 3);
  assert.equal(res.allVerified, false);
});

test('POST /api/open-source validates CSRF/token and opens Europe PMC (with JATS author/year), Quran MCP, and Met v1.1 records', async () => {
  const badOrigin = await request(appFullPort, '/api/open-source', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(badOrigin.status, 403);

  const noAuth = await request(appFullPort, '/api/open-source', {
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(noAuth.status, 401);

  const epmc = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'europepmc', id: 'PMC999999' },
  });
  assert.equal(epmc.status, 200);
  const epmcJson = JSON.parse(epmc.body);
  assert.match(epmcJson.originalText, /Randomized cohort n=120/);
  assert.equal(epmcJson.author, 'Ali Al-Harbi');
  assert.equal(epmcJson.year, '2026');

  const quran = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'quran_mcp', id: '2:153' },
  });
  assert.equal(quran.status, 200);
  assert.equal(quranLastTafsirArgs?.editions, 'ar');
  const quranJson = JSON.parse(quran.body);
  assert.match(quranJson.originalText, /فَٱصْبِرْ صَبْرًا جَمِيلًا/);
  assert.match(quranJson.footnotes, /\[ar-al-wasit\]/);
  assert.match(quranJson.footnotes, /تفسير الصبر الجميل من الوسيط/);

  const met = await request(appFullPort, '/api/open-source', {
    headers: accessHeaders,
    body: { serverId: 'met_museum', id: '383962' },
  });
  assert.equal(met.status, 200);
  assert.match(JSON.parse(met.body).originalText, /Islamic Art/);
});

test('POST /api/translate enforces CSRF/auth/missing-key, uses translation overrides, caches, and preserves invariants', async () => {
  const csrf = await request(appFullPort, '/api/translate', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { text: 'Test', targetLang: 'ar' },
  });
  assert.equal(csrf.status, 403);

  const noAuth = await request(appFullPort, '/api/translate', {
    body: { text: 'Test', targetLang: 'ar' },
  });
  assert.equal(noAuth.status, 401);

  const noKey = await request(appNoKeysPort, '/api/translate', {
    body: { text: 'Metformin reduced HOMA-IR by 24.5%.', targetLang: 'ar' },
  });
  assert.equal(noKey.status, 400);
  assert.equal(JSON.parse(noKey.body).error, 'LLM_NOT_CONFIGURED');

  const payload = {
    sourceId: 'europepmc:PMC999999',
    title: 'Metformin Effects on Insulin Resistance',
    text: 'Metformin reduced HOMA-IR by 24.5% (p=0.002, 95% CI 18.1-30.9).',
    sourceLang: 'en',
    targetLang: 'ar',
    domainId: 'hub-medicine-health',
  };
  const first = await request(appFullPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(first.status, 200);
  const fJson = JSON.parse(first.body);
  assert.equal(fJson.cached, false);
  assert.equal(fJson.model, 'gpt-6-luna');
  assert.equal(lastTranslateBody.reasoning_effort, 'none');
  assert.match(fJson.translatedText, /24\.5%/);
  assert.match(fJson.translatedText, /p=0\.002/);
  const hitsAfterFirst = translateUpstreamHits;

  const second = await request(appFullPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(second.status, 200);
  const sJson = JSON.parse(second.body);
  assert.equal(sJson.cached, true);
  assert.equal(translateUpstreamHits, hitsAfterFirst);
});

test('regressions: OpenAIRE %3A%3A URL, arXiv stopwords/filter/grouping, Europe PMC canonical URLs, USGS slice & default base URL', async () => {
  const prevOpenAire = process.env.OPENAIRE_API_URL;
  const prevArxiv = process.env.ARXIV_API_URL;
  const prevEpmc = process.env.EUROPEPMC_API_URL;
  const prevUsgs = process.env.USGS_API_URL;
  process.env.OPENAIRE_API_URL = `${mockUrl}/openaire`;
  process.env.ARXIV_API_URL = `${mockUrl}/arxiv`;
  process.env.EUROPEPMC_API_URL = `${mockUrl}/europepmc`;
  process.env.USGS_API_URL = `${mockUrl}/usgs`;

  try {
    // OpenAIRE :: ID encodes to %3A%3A and stays allowed
    const oaRes = await openaireConnector.search({ query: 'transformer', limit: 2 });
    assert.equal(oaRes.items.length, 1);
    assert.match(oaRes.items[0].citation.url || '', /pid=openaire____%3A%3A3bc409f10248abcd1234$/);

    // arXiv stopwords + filter prefix + multi-word grouping
    const mathSpec = getSpecializationById('hub-math-physics');
    assert.match(mathSpec.domainFilters.arxivCategory, /quant-ph/);
    assert.match(mathSpec.domainFilters.arxivCategory, /cond-mat\.\*/);
    const arxSearch = await arxivConnector.search({ query: 'role of quantum in gravity', limit: 2, filters: mathSpec.domainFilters });
    assert.equal(lastArxivSearchQuery, `(all:role AND all:quantum AND all:gravity) AND (${mathSpec.domainFilters.arxivCategory})`);
    assert.equal(arxSearch.items[0].recordId, 'math/0601001v1');
    assert.equal(arxSearch.items[0].citation.url, 'https://arxiv.org/abs/math/0601001v1');
    assert.equal(arxSearch.items[0].canOpenFull, true);
    assert.equal(arxSearch.items[0].contentDepth, 'abstract_only');
    assert.equal(arxivConnector.supportsOpen, true);

    // Europe PMC prefers canonical PMC URL and records MED URL & DOI in alternateUrls
    const epmcSearch = await europepmcConnector.search({ query: 'metformin', limit: 2 });
    assert.equal(epmcSearch.items[0].citation.url, 'https://europepmc.org/article/PMC/PMC999999');
    assert.ok(epmcSearch.items[0].alternateUrls.includes('https://europepmc.org/article/MED/12345678'));
    assert.ok(epmcSearch.items[0].alternateUrls.includes('https://doi.org/10.1000/test.epmc'));

    // USGS slices upstream rows to requested limit and default source URL uses pubs.usgs.gov
    const usgsRes = await usgsConnector.search({ query: 'earthquake', limit: 3 });
    assert.equal(usgsRes.items.length, 3);
    const stemSource = await readFile(new URL('../src/servers/stem-connectors.mjs', import.meta.url), 'utf8');
    assert.match(stemSource, /https:\/\/pubs\.usgs\.gov\/pubs-services\/publication\//);
  } finally {
    if (prevOpenAire === undefined) delete process.env.OPENAIRE_API_URL; else process.env.OPENAIRE_API_URL = prevOpenAire;
    if (prevArxiv === undefined) delete process.env.ARXIV_API_URL; else process.env.ARXIV_API_URL = prevArxiv;
    if (prevEpmc === undefined) delete process.env.EUROPEPMC_API_URL; else process.env.EUROPEPMC_API_URL = prevEpmc;
    if (prevUsgs === undefined) delete process.env.USGS_API_URL; else process.env.USGS_API_URL = prevUsgs;
  }
});

test('regressions: academic_open merges into existing evidence item without duplicating cards', async () => {
  llmMode = 'merge_open';
  try {
    const start = await request(appFullPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'تفاصيل تجربة الميتفورمين',
        options: { serverIds: ['europepmc'] },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    const epmcItems = job.result.evidenceSources.filter((s) => s.serverId === 'europepmc');
    assert.equal(epmcItems.length, 1);
    assert.match(epmcItems[0].originalText, /Randomized cohort n=120/);
    assert.match(epmcItems[0].footnotes || '', /PMCID: PMC999999/);
    assert.equal(job.result.verification.allVerified, true);
  } finally {
    llmMode = 'default';
  }
});

test('regressions: Shamela tools/list 502 degrades gracefully in multi-server research jobs', async () => {
  shamelaFailToolsList = true;
  llmMode = 'shamela_fail';
  try {
    const start = await request(appFullPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'الميتفورمين في المصادر المتاحة',
        options: { serverIds: ['shamela', 'europepmc'] },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appFullPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    const shamelaFailure = job.result.toolTrail.find((t) => t.server === 'shamela' && t.ok === false);
    assert.ok(shamelaFailure, 'expected failed Shamela tools/list entry in toolTrail');
    assert.ok(job.result.evidenceSources.some((s) => s.serverId === 'europepmc'));
    assert.equal(job.result.verification.allVerified, true);
  } finally {
    shamelaFailToolsList = false;
    llmMode = 'default';
  }
});

test('regressions: cached translations do not consume DAILY_TRANSLATE_LIMIT budget', async () => {
  const limitedPort = await startServer({
    APP_ACCESS_TOKEN: accessToken,
    DAILY_TRANSLATE_LIMIT: '1',
    TRANSLATION_PROVIDER: 'compatible',
    TRANSLATION_MODEL: 'gpt-6-luna',
    TRANSLATION_BASE_URL: `${mockUrl}/translate-llm`,
    TRANSLATION_API_KEY: 'offline-translate-key',
  });
  const payload = {
    sourceId: 'europepmc:budget1',
    text: 'Cache check sentence one.',
    sourceLang: 'en',
    targetLang: 'ar',
  };
  const first = await request(limitedPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(first.status, 200);
  assert.equal(JSON.parse(first.body).cached, false);

  const cachedRepeat = await request(limitedPort, '/api/translate', { headers: accessHeaders, body: payload });
  assert.equal(cachedRepeat.status, 200);
  assert.equal(JSON.parse(cachedRepeat.body).cached, true);

  const secondUncached = await request(limitedPort, '/api/translate', {
    headers: accessHeaders,
    body: { ...payload, sourceId: 'europepmc:budget2', text: 'Uncached sentence two.' },
  });
  assert.equal(secondUncached.status, 429);
  assert.equal(JSON.parse(secondUncached.body).error, 'DAILY_TRANSLATE_LIMIT');
});

test('regressions: sanitizeErrorText redacts Token headers and balanced parentheses URLs verify cleanly', () => {
  assert.equal(sanitizeErrorText('Authorization: Token abcdef1234567890 failed'), 'Authorization: Token [REDACTED] failed');

  const rawWiki = 'https://en.wikipedia.org/wiki/Attention_(machine_learning)';
  const encWiki = encodeUrlParens(rawWiki);
  const verified = new Set([encWiki]);
  const allow = [/^https:\/\/(?:ar|en)\.wikipedia\.org\/wiki\/[^\s<>"]+$/];
  const res = verifyCitationsInText(`See [Attention](${rawWiki}) and [Encoded](${encWiki}).`, verified, allow);
  assert.equal(res.total, 2);
  assert.equal(res.verifiedCount, 2);
  assert.equal(res.unverifiedCount, 0);
  assert.equal(res.allVerified, true);
});

test('phase1-2: DAILY_HYBRID_LIMIT parsing and provider-isolated API key resolution', () => {
  const savedCap = process.env.DAILY_HYBRID_LIMIT;
  const savedProv = process.env.LLM_PROVIDER;
  const savedLlmKey = process.env.LLM_API_KEY;
  const savedDsKey = process.env.DEEPSEEK_API_KEY;
  const savedOaKey = process.env.OPENAI_API_KEY;
  try {
    process.env.DAILY_HYBRID_LIMIT = '';
    assert.equal(getServerConfig().DAILY_HYBRID_LIMIT, 200);
    process.env.DAILY_HYBRID_LIMIT = 'abc';
    assert.equal(getServerConfig().DAILY_HYBRID_LIMIT, 200);
    process.env.DAILY_HYBRID_LIMIT = '0';
    assert.equal(getServerConfig().DAILY_HYBRID_LIMIT, 0);

    process.env.LLM_PROVIDER = 'openai';
    delete process.env.LLM_API_KEY;
    delete process.env.OPENAI_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'sk-ds-only';
    assert.equal(getLlmConfig().configured, false);
  } finally {
    if (savedCap === undefined) delete process.env.DAILY_HYBRID_LIMIT; else process.env.DAILY_HYBRID_LIMIT = savedCap;
    if (savedProv === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = savedProv;
    if (savedLlmKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = savedLlmKey;
    if (savedDsKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedDsKey;
    if (savedOaKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = savedOaKey;
  }
});

test('phase1-2: oversized POST returns clean HTTP 413 and static route enforces GET/HEAD', async () => {
  const huge = JSON.stringify({ question: 'أ'.repeat(30_000) });
  const tooLarge = await request(appNoKeysPort, '/api/research/jobs', {
    body: huge,
  });
  assert.equal(tooLarge.status, 413);
  assert.ok(JSON.parse(tooLarge.body).error);

  const postRoot = await request(appNoKeysPort, '/', { method: 'POST', body: '{}' });
  assert.equal(postRoot.status, 405);

  const headRoot = await request(appNoKeysPort, '/', { method: 'HEAD' });
  assert.equal(headRoot.status, 200);
  assert.equal(headRoot.body, '');
});

test('phase1-2: small-talk replies avoid bare سلام and recognize expanded greetings', () => {
  assert.equal(getSmallTalkReply('سلام'), null);
  assert.ok(getSmallTalkReply('أهلا وسهلا'));
  assert.ok(getSmallTalkReply('شكرا جزيلا'));
});

test('phase1-2: ar->ar translation short-circuits without key or quota, and 15k text chunks cleanly', async () => {
  const hitsBeforeNoop = translateUpstreamHits;
  const noopRes = await request(appNoKeysPort, '/api/translate', {
    body: { sourceId: 'shamela:1:1', text: 'نص عربي أصيل لا يحتاج ترجمة.', sourceLang: 'ar', targetLang: 'ar' },
  });
  assert.equal(noopRes.status, 200);
  const noopJson = JSON.parse(noopRes.body);
  assert.equal(noopJson.cached, true);
  assert.equal(noopJson.latencyMs, 0);
  assert.equal(noopJson.model, 'noop');
  assert.equal(translateUpstreamHits, hitsBeforeNoop);

  const longParagraphs = Array.from({ length: 16 }, (_, i) => `Paragraph ${i + 1}: ` + 'a'.repeat(980)).join('\n\n');
  assert.ok(longParagraphs.length >= 15_000);
  const hitsBeforeChunk = translateUpstreamHits;
  const chunkRes = await request(appFullPort, '/api/translate', {
    headers: accessHeaders,
    body: { sourceId: 'europepmc:long-chunk-1', title: 'Long Paper', text: longParagraphs, sourceLang: 'en', targetLang: 'ar' },
  });
  assert.equal(chunkRes.status, 200);
  assert.equal(translateUpstreamHits - hitsBeforeChunk, 2);
});

test('phase1-2: DOAJ DOI normalization, NVD CVSS v2 severity & newest-first sort, PubChem 404 empty list', async () => {
  const prevDoaj = process.env.DOAJ_API_URL;
  const prevNvd = process.env.NVD_API_URL;
  const prevPub = process.env.PUBCHEM_API_URL;
  process.env.DOAJ_API_URL = `${mockUrl}/doaj`;
  process.env.NVD_API_URL = `${mockUrl}/nvd`;
  process.env.PUBCHEM_API_URL = `${mockUrl}/pubchem`;
  try {
    const doajRes = await doajConnector.search({ query: 'doi norm', limit: 2 });
    assert.equal(doajRes.items.length, 1);
    assert.equal(doajRes.items[0].citation.url, 'https://doi.org/10.1234/abc');
    assert.doesNotMatch(doajRes.items[0].citation.url, /doi\.org\/https?:/);

    const nvdRes = await nvdConnector.search({ query: 'parser', limit: 5 });
    assert.equal(nvdRes.items.length, 2);
    assert.equal(nvdRes.items[0].recordId, 'CVE-2026-0001');
    assert.equal(nvdRes.items[1].recordId, 'CVE-2019-0002');
    assert.equal(nvdRes.items[1].identifiers.severity, 'HIGH');

    const pubRes = await pubchemConnector.search({ query: 'nonexistentcompoundxyz' });
    assert.deepEqual(pubRes.items, []);
    assert.equal(pubRes.totalHits, 0);
  } finally {
    if (prevDoaj === undefined) delete process.env.DOAJ_API_URL; else process.env.DOAJ_API_URL = prevDoaj;
    if (prevNvd === undefined) delete process.env.NVD_API_URL; else process.env.NVD_API_URL = prevNvd;
    if (prevPub === undefined) delete process.env.PUBCHEM_API_URL; else process.env.PUBCHEM_API_URL = prevPub;
  }
});

test('phase1-2: connector-kit singleflight deduplicates concurrent calls and circuit breaker opens after 3 failures', async () => {
  resetConnectorResilience();
  const cache = createLruCache(20);
  let calls = 0;
  const runSf = () => withConnectorResilience({
    id: 'sf_test',
    cache,
    cacheKey: 'sf_test:k1',
    fetcher: async () => {
      calls += 1;
      await delay(30);
      return { items: [{ id: 1 }], totalHits: 1 };
    },
  });
  const [a, b] = await Promise.all([runSf(), runSf()]);
  assert.equal(calls, 1);
  assert.equal(a.items.length, 1);
  assert.equal(b.items.length, 1);
  assert.equal(a.cached || b.cached, true);

  let failCalls = 0;
  const runFail = () => withConnectorResilience({
    id: 'cb_test',
    cache,
    cacheKey: `cb_test:${failCalls}`,
    fetcher: async () => {
      failCalls += 1;
      throw Object.assign(new Error('boom'), { status: 500 });
    },
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(runFail, (err) => err.status === 500);
  }
  await assert.rejects(runFail, (err) => err.code === 'CIRCUIT_OPEN' && err.status === 503);
  assert.equal(failCalls, 3);
  resetConnectorResilience();
});

test('phase1-2: normalizeFindResponse omits fullText from layers[].items[]', () => {
  const norm = normalizeFindResponse({
    layers: [{
      name: 'exact',
      label: 'مطابقة',
      items: [{ book_id: 1, page_id: 2, title: 'كتاب', author: 'مؤلف', preview: 'معاينة', text: 'نص كامل مطول لا يجب تكراره في الطبقات' }],
    }],
    evidence: { sources: [{ book_id: 1, page_id: 2, title: 'كتاب', text: 'نص كامل مطول' }] },
  });
  assert.equal('fullText' in norm.layers[0].items[0], false);
  assert.equal(norm.evidenceSources[0].text, 'نص كامل مطول');
});

test('phase1-2: shamela_find injects sanitized user filters and DeepSeek uses tiered reasoning_effort', async () => {
  llmMode = 'shamela_filters_and_tier';
  capturedReasoningEfforts = [];
  lastShamelaFindArgs = null;
  try {
    const start = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'مسألة فقهية في الحواشي',
        options: {
          serverIds: ['shamela'],
          difficulty: 'invalid_enum',
          field: 'footnotes',
          author_query: 'ابْنُ تَيْمِيَّةَ',
          book_query: 'مَجْمُوعُ الفَتَاوَى',
          category_ids: [1, 2, 99, -1, 'bad', 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appDeepSeekPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    assert.ok(lastShamelaFindArgs, 'expected shamela_find call');
    assert.equal(lastShamelaFindArgs.field, 'footnotes');
    assert.deepEqual(lastShamelaFindArgs.author_queries, ['ابن تيمية']);
    assert.deepEqual(lastShamelaFindArgs.book_queries, ['مجموع الفتاوى']);
    assert.deepEqual(lastShamelaFindArgs.category_ids, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual(capturedReasoningEfforts, ['low', 'high']);
  } finally {
    llmMode = 'default';
  }
});

test('meta: config isolates keys, resolves MODEL_API_KEY and META_API_KEY precedence, and supports DeepSeek+Meta split', () => {
  const keys = [
    'LLM_PROVIDER', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_BASE_URL',
    'DEEPSEEK_API_KEY', 'META_API_KEY', 'MODEL_API_KEY',
    'TRANSLATION_PROVIDER', 'TRANSLATION_API_KEY', 'TRANSLATION_MODEL', 'TRANSLATION_BASE_URL',
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];

    // No bleed from DEEPSEEK_API_KEY into meta
    process.env.LLM_PROVIDER = 'meta';
    process.env.DEEPSEEK_API_KEY = 'sk-ds-only';
    assert.equal(getLlmConfig().configured, false);

    // MODEL_API_KEY fallback works with Meta defaults
    process.env.MODEL_API_KEY = 'meta-model-key';
    const fromModelKey = getLlmConfig();
    assert.equal(fromModelKey.configured, true);
    assert.equal(fromModelKey.apiKey, 'meta-model-key');
    assert.equal(fromModelKey.model, 'muse-ember-1.1');
    assert.equal(fromModelKey.baseUrl, 'https://api.meta.ai/v1');

    // META_API_KEY takes precedence over MODEL_API_KEY
    process.env.META_API_KEY = 'meta-primary-key';
    assert.equal(getLlmConfig().apiKey, 'meta-primary-key');

    // Hybrid split: DeepSeek research + Meta translation
    process.env.LLM_PROVIDER = 'deepseek';
    process.env.TRANSLATION_PROVIDER = 'meta';
    const researchCfg = getLlmConfig();
    const trCfg = getTranslationConfig();
    assert.equal(researchCfg.provider, 'deepseek');
    assert.equal(researchCfg.apiKey, 'sk-ds-only');
    assert.equal(researchCfg.model, 'deepseek-flash');
    assert.equal(trCfg.provider, 'meta');
    assert.equal(trCfg.apiKey, 'meta-primary-key');
    assert.equal(trCfg.model, 'muse-ember-1.1');
    assert.equal(trCfg.baseUrl, 'https://api.meta.ai/v1');
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('meta: health, 5-step tool loop, and translation obey Meta Chat Completions compatibility rules', async () => {
  const unauthHealthRes = await request(appMetaPort, '/api/health');
  assert.equal(unauthHealthRes.status, 200);
  assert.doesNotMatch(unauthHealthRes.body, /offline-meta-key/);
  const unauthHealth = JSON.parse(unauthHealthRes.body);
  assert.equal(unauthHealth.ok, true);
  assert.equal(unauthHealth.authRequired, true);
  assert.equal('llm' in unauthHealth, false, 'unauthenticated /api/health must redact llm');
  assert.equal('translation' in unauthHealth, false, 'unauthenticated /api/health must redact translation');
  assert.equal('cacheEntries' in unauthHealth, false, 'unauthenticated /api/health must redact cacheEntries');
  assert.equal(unauthHealth.shamela, undefined, 'unauthenticated /api/health must redact shamela.url');
  assert.equal(unauthHealth.ocrSidecar?.engines, undefined, 'unauthenticated /api/health must redact ocrSidecar.engines');

  const healthRes = await request(appMetaPort, '/api/health', { headers: accessHeaders });
  assert.equal(healthRes.status, 200);
  assert.doesNotMatch(healthRes.body, /offline-meta-key/);
  const health = JSON.parse(healthRes.body);
  assert.deepEqual(health.llm, { configured: true, provider: 'meta', model: 'muse-ember-1.1' });
  assert.deepEqual(health.translation, { configured: true, provider: 'meta', model: 'muse-ember-1.1' });

  llmMode = 'meta_full_loop';
  capturedMetaPayloads = [];
  try {
    const start = await request(appMetaPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'دراسة الميتفورمين كاملة عبر ميتا',
        options: { serverIds: ['europepmc'] },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appMetaPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.result.provider, 'meta');
    assert.equal(job.result.model, 'muse-ember-1.1');
    assert.equal(job.result.verification.allVerified, true);

    assert.equal(capturedMetaPayloads.length, 6);
    for (let i = 0; i < capturedMetaPayloads.length; i++) {
      const p = capturedMetaPayloads[i];
      assert.equal('temperature' in p, false, `step ${i} must omit temperature`);
      assert.notEqual(p.tool_choice, 'none', `step ${i} must never send tool_choice: none`);
      assert.notEqual(p.reasoning_effort, 'none', `step ${i} must never send reasoning_effort: none`);
      if (i === 0) {
        assert.equal(p.reasoning_effort, 'low');
        assert.equal(p.max_completion_tokens, 4096);
        assert.equal(p.tool_choice, 'auto');
        assert.equal(Array.isArray(p.tools), true);
      } else if (i < 5) {
        assert.equal(p.reasoning_effort, 'high');
        assert.equal(p.max_completion_tokens, 12288);
        assert.equal(p.tool_choice, 'auto');
        assert.equal(Array.isArray(p.tools), true);
      } else {
        assert.equal(p.reasoning_effort, 'high');
        assert.equal(p.max_completion_tokens, 12288);
        assert.equal('tools' in p, false, 'final step must omit tools');
        assert.equal('tool_choice' in p, false, 'final step must omit tool_choice');
      }
    }
  } finally {
    llmMode = 'default';
  }

  const trRes = await request(appMetaPort, '/api/translate', {
    headers: accessHeaders,
    body: {
      sourceId: 'europepmc:meta-tr-1',
      title: 'Metformin Effects',
      text: 'Metformin reduced HOMA-IR by 24.5% (p=0.002).',
      sourceLang: 'en',
      targetLang: 'ar',
    },
  });
  assert.equal(trRes.status, 200);
  assert.equal(lastTranslateBody.reasoning_effort, 'minimal');
  assert.equal('temperature' in lastTranslateBody, false);
  assert.equal(lastTranslateBody.max_completion_tokens, 8192);
});

test('public/ strictly obeys Illuminated Shamsa theme, strict CSP/no-inline-style, non-Shamela-centric copy, and bumped asset version rules', async () => {
  const [html, css, js] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/styles.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  ]);

  for (const [name, content] of [['index.html', html], ['styles.css', css], ['app.js', js]]) {
    assert.doesNotMatch(content, /<img\b/i, `${name} must contain zero <img>`);
    assert.doesNotMatch(content, /rel=["']icon["']/i, `${name} must contain zero favicons`);
    assert.doesNotMatch(content, /\bstyle\s*=/i, `${name} must contain zero inline style=`);
    assert.doesNotMatch(content, /[✓●▾↗]/, `${name} must contain zero forbidden Unicode icon glyphs`);
  }
  assert.doesNotMatch(css, /<svg\b/i, 'styles.css must contain zero <svg>');
  assert.doesNotMatch(js, /<svg\b/i, 'app.js must contain zero <svg>');
  const htmlSvgs = html.match(/<svg\b[^>]*>/gi) || [];
  assert.equal(htmlSvgs.length, 2, `index.html should contain only the 2 decorative Shamsa SVGs (medallion + divider), found ${htmlSvgs.length}`);
  for (const tag of htmlSvgs) {
    assert.match(tag, /aria-hidden="true"/, 'every decorative Shamsa SVG must declare aria-hidden="true"');
  }
  assert.doesNotMatch(html, /orn-frieze/, 'horizontal frieze strips must remain removed');

  const expectedHex = [
    '#12141E', '#18171C', '#191C2B', '#1F3D73', '#494754', '#82ADE8',
    '#875F16', '#BFB8C9', '#DFB45A', '#EFE8D5', '#F2ECDC', '#F7F2E4',
  ];
  const hexColors = [...new Set((css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((c) => c.toUpperCase()))];
  assert.deepEqual(hexColors.sort(), expectedHex, `styles.css must use strictly the curated Illuminated Shamsa palette, found: ${hexColors.join(', ')}`);

  assert.match(html, /<html lang="ar" dir="rtl" data-theme="dark">/);
  assert.match(html, /\/styles\.css\?v=20270124/);
  assert.match(html, /\/app\.js\?v=20270124/);
  assert.match(css, /\.ev-depth-badge\b/);
  assert.match(js, /function getContentDepthLabel\(/);
  assert.doesNotMatch(js, /المكتبة الشاملة فقط/, 'standalone Shamela-only dropdown option must remain removed');
  assert.doesNotMatch(getSmallTalkReply('من أنت؟') || '', /الشاملة/, 'self-introduction reply must not center Al-Maktaba Al-Shamela');

  // UI generalization, footnote labels, capability-driven filters, and --ui-scale invariants
  assert.match(html, /حاشية المحقق/);
  assert.match(html, /حواشي المحققين/);
  const shariaCards = html.match(/data-specialization="hub-sharia"/g) || [];
  assert.ok(shariaCards.length <= 1, `at most 1 suggestion card should use hub-sharia, found ${shariaCards.length}`);
  assert.match(html, /<option value="hub-education-general">/);
  assert.match(html, /id="btnFieldToggle"[^>]*\bhidden\b/);
  assert.match(html, /id="categoryField"[^>]*\bhidden\b/);
  assert.match(html, /id="scopeFields"/);
  assert.match(js, /const DEFAULT_SPECIALIZATION = 'hub-education-general';/);
  assert.match(js, /supportedFilters/);
  assert.match(js, /setProperty\('--ui-scale'/);
  assert.match(js, /els\.composerDisclaimer\.hidden = Boolean\(els\.welcomeView\?\.hidden\);/);
  assert.match(css, /--ui-scale:\s*[\d.]+;/);
  assert.match(css, /--topbar-h:\s*clamp\([^;]*var\(--ui-scale\)/);
  assert.match(css, /\.composer-dock\s*\{[^}]*var\(--ui-scale\)/);
});

test('capabilities: /api/servers exposes accurate supportedFilters and non-Shamela scopeNote strips Shamela-only filters', async () => {
  const srvRes = await request(appFullPort, '/api/servers');
  assert.equal(srvRes.status, 200);
  const { servers } = JSON.parse(srvRes.body);
  assert.equal(servers.length, 28);

  const byId = new Map(servers.map((s) => [s.id, s.supportedFilters]));
  assert.deepEqual([...byId.get('shamela')].sort(), ['author', 'difficulty', 'footnotes', 'shamelaCategories', 'work']);

  for (const id of servers.map((s) => s.id)) {
    if (id !== 'shamela') {
      assert.equal(byId.get(id).includes('shamelaCategories'), false, `${id} must not expose shamelaCategories`);
      assert.equal(byId.get(id).includes('footnotes'), false, `${id} must not expose footnotes`);
    }
  }
  for (const id of ['arxiv', 'core', 'europepmc', 'openaire', 'openalex', 'doaj', 'eric', 'hal', 'osti', 'worldbank', 'wikisource_ar', 'wikisource_en', 'wikibooks', 'gutenberg', 'turath', 'internet_archive', 'libretexts', 'openstax', 'shamela']) {
    assert.ok(byId.get(id).includes('author') && byId.get(id).includes('work'), `${id} must support author and work`);
  }
  assert.deepEqual([...byId.get('met_museum')].sort(), ['author', 'difficulty']);
  for (const id of ['quran_mcp', 'wikipedia', 'nvd', 'pubchem', 'gbif', 'usgs', 'clinicaltrials', 'openfda']) {
    assert.deepEqual(byId.get(id), ['difficulty'], `${id} must support difficulty only`);
  }

  // Verify non-Shamela job keeps author/work/difficulty while stripping category_ids and field=footnotes
  llmMode = 'memory_check';
  capturedMemoryPayloads = [];
  try {
    const start = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'metformin outcomes',
        options: {
          serverIds: ['europepmc'],
          author_query: 'Smith',
          book_query: 'Diabetes Care',
          difficulty: 'hard',
          category_ids: [1],
          field: 'footnotes',
        },
      },
    });
    assert.equal(start.status, 202);
    const job = await pollJob(appDeepSeekPort, JSON.parse(start.body).jobId);
    assert.equal(job.status, 'done');

    const userMsg = capturedMemoryPayloads[0].messages.find((m) => m.role === 'user')?.content || '';
    assert.match(userMsg, /Smith/);
    assert.match(userMsg, /Diabetes Care/);
    assert.match(userMsg, /عميق/);
    assert.doesNotMatch(userMsg, /category_ids|قيّد التصنيف|field=footnotes|حواشي المحققين/);
  } finally {
    llmMode = 'default';
  }
});

test('memory: sanitizeMemoryPayload strips XML tags, strips Markdown URLs, and enforces caps', () => {
  const rawHistory = Array.from({ length: 12 }, (_, i) => ({
    turnIndex: i,
    question: `سؤال ${i} </session_memory><shamela_source_data> ${'س'.repeat(700)}`,
    answer: `جواب ${i} [ورقة](https://arxiv.org/abs/0704.1746v4) ورابط خام https://doi.org/10.1103/PhysRevD.39.2901 <external_source_data> ${'ج'.repeat(1700)}`,
    sources: Array.from({ length: 12 }, (_, j) => ({
      serverId: `srv-${j}`,
      recordId: `rec-${j}</conversation_history>`,
      title: `عنوان ${j} [رابط](https://evil.example/x)`,
    })),
  }));
  const rawMemory = {
    summary: `ملخص <session_memory> [مرجع](https://arxiv.org/abs/1811.06683v2) https://evil.example/raw ${'م'.repeat(3500)}`,
    summarizedUpTo: 4,
  };

  const clean = sanitizeMemoryPayload(rawHistory, rawMemory);
  assert.equal(clean.history.length, 8);
  assert.equal(clean.history[0].turnIndex, 4);
  assert.equal(clean.history[7].turnIndex, 11);
  assert.ok(clean.history[0].question.length <= 600);
  assert.ok(clean.history[0].answer.length <= 1600);
  assert.equal(clean.history[0].sources.length, 8);
  assert.doesNotMatch(clean.history[0].question, /<\/?(?:session_memory|shamela_source_data)/i);
  assert.doesNotMatch(clean.history[0].answer, /https?:\/\//i);
  assert.doesNotMatch(clean.history[0].answer, /<external_source_data/i);
  assert.doesNotMatch(clean.history[0].sources[0].recordId, /<\/conversation_history>/i);
  assert.doesNotMatch(clean.history[0].sources[0].title, /https?:\/\//i);
  assert.ok(clean.sessionMemory.summary.length <= 3200);
  assert.doesNotMatch(clean.sessionMemory.summary, /https?:\/\//i);
  assert.doesNotMatch(clean.sessionMemory.summary, /<session_memory>/i);
  assert.equal(clean.sessionMemory.summarizedUpTo, 4);
});

test('memory: follow-up turn preserves static system prompt, injects history before current question, and rejects URLs copied from memory', async () => {
  llmMode = 'memory_check';
  capturedMemoryPayloads = [];
  try {
    // Turn A: baseline without history
    const baseStart = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'الثقوب البيضاء',
        options: { serverIds: ['europepmc'] },
      },
    });
    assert.equal(baseStart.status, 202);
    const baseJob = await pollJob(appDeepSeekPort, JSON.parse(baseStart.body).jobId);
    assert.equal(baseJob.status, 'done');
    const baseSystem = capturedMemoryPayloads[0].messages[0];
    assert.equal(baseSystem.role, 'system');

    // Turn B: follow-up with prior turn containing a URL that must be stripped and never trusted
    capturedMemoryPayloads = [];
    const followStart = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'قم بتفصيل المعادلات الرياضية وراء هذه النظرية',
        options: { serverIds: ['europepmc'] },
        history: [{
          turnIndex: 0,
          question: 'الثقوب البيضاء',
          answer: 'ملخص سابق [Tunnelling](https://arxiv.org/abs/0704.1746v4).',
          sources: [{ serverId: 'arxiv', recordId: '0704.1746v4', title: 'Tunnelling into white holes' }],
        }],
      },
    });
    assert.equal(followStart.status, 202);
    const followJob = await pollJob(appDeepSeekPort, JSON.parse(followStart.body).jobId);
    assert.equal(followJob.status, 'done');

    const msgs = capturedMemoryPayloads[0].messages;
    assert.equal(msgs[0].role, 'system');
    assert.equal(msgs[0].content, baseSystem.content, 'system prompt must remain byte-identical for KV cache reuse');
    assert.equal(msgs[1].role, 'user');
    assert.equal(msgs[1].content, 'الثقوب البيضاء');
    assert.equal(msgs[2].role, 'assistant');
    assert.doesNotMatch(msgs[2].content, /https?:\/\//i);
    assert.match(msgs[2].content, /arxiv:0704\.1746v4/);
    assert.equal(msgs[3].role, 'user');
    assert.equal(msgs[3].content, 'قم بتفصيل المعادلات الرياضية وراء هذه النظرية');

    // Client-memory URL not returned by current turn tools must be flagged unverified
    assert.equal(followJob.result.verification.unverifiedCount, 1);
    assert.equal(followJob.result.verification.verifiedCount, 1);
  } finally {
    llmMode = 'default';
  }
});

test('memory: rolling compaction triggers at 5 turns (hysteresis), uses minimal for meta and none for deepseek, merges prior summary, and degrades gracefully', async () => {
  // Regression guard: 4 full-size (~1680-char) turns (~6720 chars) must stay inside hysteresis buffer
  const fourLongTurns = Array.from({ length: 4 }, (_, i) => ({
    turnIndex: i,
    question: `سؤال مطوّل ${i} ${'س'.repeat(70)}`,
    answer: 'إ'.repeat(1600),
    sources: [{ serverId: 'arxiv', recordId: `1811.0668${i}v1`, title: `Long Note ${i}` }],
  }));
  assert.equal(shouldCompactMemory(fourLongTurns), false, '4 full-size turns (~6720 chars) must not trigger per-turn compaction');

  const fiveTurns = Array.from({ length: 5 }, (_, i) => ({
    turnIndex: i,
    question: `سؤال سابق رقم ${i}`,
    answer: `إجابة موجزة رقم ${i} عن الثقوب البيضاء.`,
    sources: [{ serverId: 'arxiv', recordId: `1811.0668${i}v1`, title: `White Hole Note ${i}` }],
  }));
  assert.equal(shouldCompactMemory(fiveTurns), true);

  // 1) Meta: < 5 turns stays below trigger (hysteresis); 5 turns triggers compaction with minimal effort
  llmMode = 'memory_compaction';
  capturedCompactionPayloads = [];
  capturedMemoryPayloads = [];
  try {
    const belowStart = await request(appMetaPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: { question: 'متابعة مبكرة', options: { serverIds: ['europepmc'] }, history: fourLongTurns },
    });
    assert.equal(belowStart.status, 202);
    const belowJob = await pollJob(appMetaPort, JSON.parse(belowStart.body).jobId);
    assert.equal(belowJob.status, 'done');
    assert.equal(capturedCompactionPayloads.length, 0);
    assert.equal(belowJob.result.sessionMemory, undefined);

    const metaStart = await request(appMetaPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'لخّص جميع النقاط',
        options: { serverIds: ['europepmc'] },
        history: fiveTurns,
        sessionMemory: { summary: 'ملخص سابق حول النسبية العامة.', summarizedUpTo: 0 },
      },
    });
    assert.equal(metaStart.status, 202);
    const metaJob = await pollJob(appMetaPort, JSON.parse(metaStart.body).jobId);
    assert.equal(metaJob.status, 'done');
    assert.equal(capturedCompactionPayloads.length, 1);
    assert.equal(capturedCompactionPayloads[0].reasoning_effort, 'minimal');
    assert.equal('temperature' in capturedCompactionPayloads[0], false);
    assert.equal(capturedCompactionPayloads[0].max_completion_tokens, 1400);
    assert.match(capturedCompactionPayloads[0].messages[1].content, /<session_memory>/);
    assert.ok(metaJob.result.sessionMemory?.summary);
    assert.equal(metaJob.result.sessionMemory.summarizedUpTo, 2);

    // 2) DeepSeek: uses reasoning_effort: 'none'
    capturedCompactionPayloads = [];
    const dsStart = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: { question: 'لخّص جميع النقاط', options: { serverIds: ['europepmc'] }, history: fiveTurns },
    });
    assert.equal(dsStart.status, 202);
    const dsJob = await pollJob(appDeepSeekPort, JSON.parse(dsStart.body).jobId);
    assert.equal(dsJob.status, 'done');
    assert.equal(capturedCompactionPayloads.length, 1);
    assert.equal(capturedCompactionPayloads[0].reasoning_effort, 'none');
    assert.equal(dsJob.result.sessionMemory.summarizedUpTo, 2);

    // 3) Graceful degradation when summarizer returns HTTP 500
    llmMode = 'memory_compaction_fail';
    capturedCompactionPayloads = [];
    const failStart = await request(appDeepSeekPort, '/api/research/jobs', {
      headers: accessHeaders,
      body: {
        question: 'واصل البحث رغم فشل الضغط',
        options: { serverIds: ['europepmc'] },
        history: fiveTurns,
        sessionMemory: { summary: 'ملخص سابق محفوظ.', summarizedUpTo: 1 },
      },
    });
    assert.equal(failStart.status, 202);
    const failJob = await pollJob(appDeepSeekPort, JSON.parse(failStart.body).jobId);
    assert.equal(failJob.status, 'done');
    assert.equal(capturedCompactionPayloads.length, 1);
    assert.equal(failJob.result.verification.allVerified, true);
    assert.equal(failJob.result.sessionMemory, undefined);
  } finally {
    llmMode = 'default';
  }
});

test('memory: trimSummarySafely preserves all 5 sections cleanly without cutting mid-arXiv ID or losing user constraints', () => {
  const bloatedEntities = Array.from(
    { length: 45 },
    (_, i) => `مصطلح علمي مطوّل رقم ${i} (Detailed Scientific Term ${i} with context)`,
  ).join('؛ ');
  const summary = [
    '١. الموضوع الرئيس ومسار البحث',
    'دراسة الثقوب البيضاء بوصفها حلولًا معكوسة زمنيًا للثقوب السوداء في النسبية العامة مع تتبّع فرضية الانتقال الكمومي.',
    '٢. قيود المستخدم وتفضيلات الأسلوب',
    'التمييز الصريح بين البنية الرياضية النظرية المحضة والأثر الرصدي الفلكي المحتمل والمحاكاة التناظرية المختبرية.',
    '٣. أبرز الكيانات والمصطلحات والمعادلات',
    bloatedEntities,
    '٤. مقابض المصادر المحورية',
    'arXiv:0704.1746v4؛ arXiv:1811.06683v2؛ arXiv:2205.13556v1؛ arXiv:2603.22516v1؛ arXiv:2308.10746v2',
    '٥. النقاط المغطّاة والأسئلة المفتوحة',
    'تم تحديد موضع تضخّم الكتلة عند الأفق الداخلي؛ ويبقى الرصد الفلكي مفتوحًا.',
  ].join('\n');

  assert.ok(summary.length > 3500);
  const trimmed = trimSummarySafely(summary, 3200);
  assert.ok(trimmed.length <= 3200);
  for (const h of ['١.', '٢.', '٣.', '٤.', '٥.']) {
    assert.ok(trimmed.includes(h), `heading ${h} must be preserved`);
  }
  assert.ok(trimmed.includes('التمييز الصريح بين البنية الرياضية النظرية المحضة والأثر الرصدي الفلكي المحتمل والمحاكاة التناظرية المختبرية.'));
  for (const id of ['arXiv:0704.1746v4', 'arXiv:1811.06683v2', 'arXiv:2205.13556v1', 'arXiv:2603.22516v1', 'arXiv:2308.10746v2']) {
    assert.ok(trimmed.includes(id), `source handle ${id} must remain intact`);
  }
  assert.doesNotMatch(trimmed, /arXiv:\d{1,3}$/);
});

test('math: formatLatexMathToSafeHtml and renderSafeMarkdown render formulas safely, keep currency untouched, and render blockquotes', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const startIdx = js.indexOf('function encodeUrlParensClient(url)');
  const endIdx = js.indexOf('let toastTimer = null;');
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const snippet = js.slice(startIdx, endIdx);

  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const isUrlAllowedByServer = (u) => /^https:\/\/arxiv\.org\//.test(u);
  const ctx = runInNewContext(
    `${snippet}\n({ formatLatexMathToSafeHtml, renderSafeMarkdown })`,
    { escapeHtml, isUrlAllowedByServer },
  );

  const sample = [
    'المفردة $r = 0$ والدالة \\(f(x) = x^2 + \\alpha\\) والتكلفة $0.35 أو $1,200 للرمز.',
    '$$r_s = \\frac{2GM}{c^2}$$',
    '> اقتباس موثّق [Paper](https://arxiv.org/abs/0704.1746v4)',
    'محاولة حقن $<script>alert(1)</script>$ لا تُنفَّذ.',
  ].join('\n');

  const verified = new Set(['https://arxiv.org/abs/0704.1746v4']);
  const out = ctx.renderSafeMarkdown(sample, verified, new Map());

  assert.match(out, /<span class="math-inline" dir="ltr">r = 0<\/span>/);
  assert.match(out, /<span class="math-inline" dir="ltr">f\(x\) = x<sup>2<\/sup> \+ α<\/span>/);
  assert.match(out, /\$0\.35/);
  assert.match(out, /\$1,200/);
  assert.match(out, /<div class="math-block" dir="ltr">r<sub>s<\/sub> = <span class="math-frac"><span class="math-num">2GM<\/span><span class="math-den">c<sup>2<\/sup><\/span><\/span><\/div>/);
  assert.match(out, /<blockquote>اقتباس موثّق <a href="https:\/\/arxiv\.org\/abs\/0704\.1746v4"/);
  assert.doesNotMatch(out, /<script>/i);
  assert.doesNotMatch(out, /\bstyle\s*=/i);
});

test('markdown & memory handles: renderSafeMarkdown renders pipe tables (including inline |math| and citations) and H4-H6, and selectTurnMemorySources filters to cited handles', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const startIdx = js.indexOf('function encodeUrlParensClient(url)');
  const endIdx = js.indexOf('let toastTimer = null;');
  const selStart = js.indexOf('function matchEvidenceCitedUrls(turn');
  const selEnd = js.indexOf('function buildConversationMemoryPayload()');
  assert.ok(startIdx > 0 && endIdx > startIdx && selStart > 0 && selEnd > selStart);

  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const isUrlAllowedByServer = (u) => /^https:\/\/arxiv\.org\//.test(u);
  const ctx = runInNewContext(
    `${js.slice(startIdx, endIdx)}\n${js.slice(selStart, selEnd)}\n({ renderSafeMarkdown, selectTurnMemorySources })`,
    { escapeHtml, isUrlAllowedByServer },
  );

  const sample = [
    '#### عنوان رابع',
    '##### عنوان خامس',
    '###### عنوان سادس',
    '| المحور | المعادلة | المصدر |',
    '|---|---|---|',
    '| الأفق الداخلي | $\\kappa_{-} = |f\'(r_{-})|$ | [Paper](https://arxiv.org/abs/0704.1746v4) |',
    '| نموذج باردين | $r = 0$ | [Bardeen](https://arxiv.org/abs/1811.06683v2) |',
  ].join('\n');
  const verified = new Set(['https://arxiv.org/abs/0704.1746v4', 'https://arxiv.org/abs/1811.06683v2']);
  const out = ctx.renderSafeMarkdown(sample, verified, new Map());

  assert.match(out, /<p><strong>عنوان رابع<\/strong><\/p>/);
  assert.match(out, /<p><strong>عنوان خامس<\/strong><\/p>/);
  assert.match(out, /<p><strong>عنوان سادس<\/strong><\/p>/);
  assert.doesNotMatch(out, /#{4,6}\s/);
  assert.match(out, /<div class="md-table-wrap"><table class="md-table"><thead><tr><th>المحور<\/th><th>المعادلة<\/th><th>المصدر<\/th><\/tr><\/thead><tbody>/);
  assert.match(out, /<td><span class="math-inline" dir="ltr">κ<sub>-<\/sub> = \|f&#39;\(r<sub>-<\/sub>\)\|<\/span><\/td>/);
  assert.match(out, /<td><a href="https:\/\/arxiv\.org\/abs\/0704\.1746v4" class="cite-link"/);
  assert.doesNotMatch(out, /\bstyle\s*=/i);

  const evidenceSources = [
    { serverId: 'arxiv', recordId: '0903.4424v1', title: 'Noise 1', citation: { url: 'https://arxiv.org/abs/0903.4424v1' } },
    { serverId: 'arxiv', recordId: '0704.1746v4', title: 'Tunnelling', citation: { url: 'https://arxiv.org/abs/0704.1746v4' } },
    { serverId: 'arxiv', recordId: '1412.1173v1', title: 'Noise 2', citation: { url: 'https://arxiv.org/abs/1412.1173v1' } },
    { serverId: 'arxiv', recordId: '1811.06683v2', title: 'Bardeen', citation: { url: 'https://arxiv.org/abs/1811.06683v2' } },
    { serverId: 'arxiv', recordId: '1902.06612v1', title: 'Noise 3', citation: { url: 'https://arxiv.org/abs/1902.06612v1' } },
  ];
  const citedSelected = ctx.selectTurnMemorySources({
    answer: 'انظر [Tunnelling](https://arxiv.org/abs/0704.1746v4) ودراسة arXiv:1811.06683v2.',
    evidenceSources,
  }, 6);
  assert.deepEqual(Array.from(citedSelected, (s) => s.recordId), ['0704.1746v4', '1811.06683v2']);

  const fallbackSelected = ctx.selectTurnMemorySources({
    answer: 'ملخص عام بدون روابط.',
    evidenceSources,
  }, 6);
  assert.equal(fallbackSelected.length, 4);
});

async function withTempEnv(overrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined || v === null) delete process.env[k];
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

test('fulltext-kit: parsers handle JATS, arXiv HTML (deduped abstract), both GROBID TEI shapes, World Bank txt, and selectRelevantExcerpt', () => {
  // 1. JATS skips <ref-list>
  const jats = extractJatsFullText('<article><front><article-meta><title-group><article-title>Sample JATS</article-title></title-group><contrib-group><contrib><name><surname>Zayd</surname><given-names>Ali</given-names></name></contrib></contrib-group><pub-date><year>2026</year></pub-date><abstract><p>Short JATS abstract sentence.</p></abstract></article-meta><journal-meta><journal-title>JATS Journal</journal-title></journal-meta></front><body><sec><title>Methods</title><p>We measured insulin sensitivity using standardized hyperinsulinemic clamp procedures.</p></sec><ref-list><title>Refs</title><ref><p>Reference entry that must be dropped.</p></ref></ref-list></body></article>');
  assert.equal(jats.title, 'Sample JATS');
  assert.equal(jats.author, 'Ali Zayd');
  assert.equal(jats.year, '2026');
  assert.equal(jats.venue, 'JATS Journal');
  assert.match(jats.text, /We measured insulin sensitivity/);
  assert.doesNotMatch(jats.text, /Reference entry that must be dropped/);

  // 2. arXiv HTML strips <script>, <nav>, .ltx_bibliography and does not duplicate abstract
  const html = '<html><head><script>alert(1)</script></head><body><nav>Menu links</nav><article class="ltx_document"><div class="ltx_abstract"><h6>Abstract</h6><p class="ltx_p">Distinct abstract paragraph once only.</p></div><section class="ltx_section"><h2 class="ltx_title">1 Setup</h2><p class="ltx_p">Experimental setup description with enough characters to keep.</p></section><section class="ltx_bibliography"><h2 class="ltx_title">References</h2><p class="ltx_p">Cited ref must be stripped.</p></section></article></body></html>';
  const arxivText = extractArxivHtmlFullText(html);
  assert.equal(arxivText.split('Distinct abstract paragraph once only.').length - 1, 1);
  assert.match(arxivText, /Experimental setup description/);
  assert.doesNotMatch(arxivText, /alert\(1\)|Menu links|Cited ref must be stripped/);

  // 3. GROBID TEI XML — both standard <TEI><text><body><div> and legacy <html><body><tei><text><div>
  const teiStd = '<TEI><teiHeader><profileDesc><abstract><p>Standard TEI abstract.</p></abstract></profileDesc></teiHeader><text><body><div><head>Introduction</head><p>Standard TEI body paragraph explaining the scholarly methodology thoroughly.</p></div></body><back><listBibl><biblStruct>Drop std ref</biblStruct></listBibl></back></text></TEI>';
  const teiLegacy = '<html><body><tei><teiHeader><profileDesc><abstract><p>Legacy TEI abstract.</p></abstract></profileDesc></teiHeader><text><div><head>Results</head><p>Legacy TEI body paragraph describing measured accuracy improvements clearly.</p></div><back><listBibl><biblStruct>Drop legacy ref</biblStruct></listBibl></back></text></tei></body></html>';
  const parsedStd = extractGrobidTeiFullText(teiStd);
  const parsedLegacy = extractGrobidTeiFullText(teiLegacy);
  assert.match(parsedStd, /Standard TEI abstract[\s\S]*Standard TEI body paragraph/);
  assert.doesNotMatch(parsedStd, /Drop std ref/);
  assert.match(parsedLegacy, /Legacy TEI abstract[\s\S]*Legacy TEI body paragraph/);
  assert.doesNotMatch(parsedLegacy, /Drop legacy ref/);

  // 4. World Bank plain text cleaner
  const cleanedWb = cleanWorldBankPlainText('\uFEFF====\nPage 1 of 12\n\nFirst line\ncontinues smoothly.\f2\n----\nSecond paragraph content.');
  assert.doesNotMatch(cleanedWb, /\uFEFF|Page 1 of 12|====|----|\f/);
  assert.match(cleanedWb, /First line continues smoothly\.\n\nSecond paragraph content\./);

  // 5. selectRelevantExcerpt keeps opening abstract and chooses query-matching/high-signal sections within maxChars
  const filler = 'Background narrative sentence without target keywords. '.repeat(25);
  const longDoc = [
    '## Abstract\nOpening abstract sentence that must always survive truncation.',
    `## Background\n${filler}`,
    `## Appendix Notes\n${filler}`,
    '## Results\nQuantum tunneling rate increased by 42.7% under low temperature conditions (p=0.004).',
  ].join('\n\n');
  const excerpt = selectRelevantExcerpt(longDoc, 'quantum tunneling rate', 1400);
  assert.ok(excerpt.length <= 1400);
  assert.match(excerpt, /Opening abstract sentence/);
  assert.match(excerpt, /Quantum tunneling rate increased by 42\.7%/);
});

test('fulltext Step 1: arXiv HTML open + 404 fallback, Europe PMC NCBI fallback, World Bank txt + SSRF checks, openFDA label', async () => {
  resetConnectorResilience();
  await withTempEnv({
    ARXIV_API_URL: `${mockUrl}/arxiv`,
    ARXIV_HTML_URL: `${mockUrl}/arxiv-html`,
    EUROPEPMC_API_URL: `${mockUrl}/europepmc`,
    NCBI_EUTILS_API_URL: `${mockUrl}/ncbi`,
    WORLDBANK_API_URL: `${mockUrl}/worldbank`,
    WORLDBANK_TXT_URL: `${mockUrl}/wb-txt`,
    OPENFDA_API_URL: `${mockUrl}/openfda`,
  }, async () => {
    // arXiv full HTML
    const { record: arxFull } = await arxivConnector.open({ id: '2407.20595v1' });
    assert.equal(arxFull.contentDepth, 'full_text');
    assert.equal(arxFull.fullTextSource, 'arxiv_html');
    assert.equal(arxFull.originalText.split('Unique abstract sentence for deduplication check.').length - 1, 1);
    assert.doesNotMatch(arxFull.originalText, /Bibliography entry must be omitted|evilScript/);

    // arXiv 404 HTML -> fallback to Atom summary
    const { record: arxAbs } = await arxivConnector.open({ id: 'math/0601001v1' });
    assert.equal(arxAbs.contentDepth, 'abstract_only');
    assert.equal(arxAbs.fullTextSource, undefined);
    assert.match(arxAbs.originalText, /Self-attention scales quadratically/);

    // Europe PMC primary EBI JATS
    const { record: epmcPrimary } = await europepmcConnector.open({ id: 'PMC999999' });
    assert.equal(epmcPrimary.contentDepth, 'full_text');
    assert.equal(epmcPrimary.fullTextSource, 'europepmc_jats');

    // Europe PMC EBI 502 -> automatic NCBI PMC efetch fallback
    const { record: epmcFallback } = await europepmcConnector.open({ id: 'PMC777777' });
    assert.equal(epmcFallback.contentDepth, 'full_text');
    assert.equal(epmcFallback.fullTextSource, 'pmc_jats');
    assert.match(epmcFallback.originalText, /Primary outcome improved significantly by 31\.2%/);
    assert.doesNotMatch(epmcFallback.originalText, /Should be stripped citation/);

    // World Bank txturl full text
    const { record: wbFull } = await worldbankConnector.open({ id: '32426766' });
    assert.equal(wbFull.contentDepth, 'full_text');
    assert.equal(wbFull.fullTextSource, 'worldbank_txt');
    assert.match(wbFull.originalText, /Islamic finance mechanisms including sukuk/);
    assert.doesNotMatch(wbFull.originalText, /Page 1 of 40|----|====|\f/);

    // World Bank SSRF redirect rejection
    await assert.rejects(
      () => worldbankConnector.open({ id: '99990001' }),
      (err) => err.code === 'DISALLOWED_REDIRECT' && err.status === 403
    );

    // World Bank disallowed initial txturl skipped safely without off-host fetch
    const { record: wbBlocked } = await worldbankConnector.open({ id: '99990002' });
    assert.equal(wbBlocked.contentDepth, 'abstract_only');
    assert.match(wbBlocked.originalText, /Safe abstract fallback when host blocked/);

    // Direct SSRF helper check rejecting non-matching initial host
    await assert.rejects(
      () => fetchTextWithAllowedHosts('https://evil.example/data.txt', /^https:\/\/documents\.worldbank\.org\//, {}, { label: 'WB' }),
      (err) => err.code === 'DISALLOWED_HOST' && err.status === 403
    );

    // openFDA full drug label by set_id
    const { record: fdaLabel } = await openfdaConnector.open({ id: '0098dec4-f0e5-45d5-8aa4-5d0faf9ab142' });
    assert.equal(fdaLabel.contentDepth, 'full_text');
    assert.equal(fdaLabel.fullTextSource, 'openfda_label');
    assert.match(fdaLabel.originalText, /## Boxed Warning[\s\S]*Lactic acidosis/);
    assert.match(fdaLabel.originalText, /## Dosage and Administration[\s\S]*500 mg orally twice daily/);

    // openFDA regression: missing brand/generic must NOT slice a 36-char UUID mid-string
    const origFetchFda = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('006ae9ef-10b2-4887-a989-93267740d582')) {
        return new Response(JSON.stringify({
          results: [{
            set_id: '006ae9ef-10b2-4887-a989-93267740d582',
            effective_time: '20260115',
            openfda: {},
            boxed_warning: ['Metformin lactic acidosis warning.'],
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetchFda(url, init);
    };
    try {
      const { record: unnamedFda } = await openfdaConnector.open({ id: '006ae9ef-10b2-4887-a989-93267740d582' });
      assert.equal(unnamedFda.citation.label, 'FDA: Drug Label 006ae9ef');
      assert.equal(unnamedFda.citation.url, 'https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=006ae9ef-10b2-4887-a989-93267740d582');
      assert.doesNotMatch(unnamedFda.citation.label, /006ae9ef-10b2-4887-a989-93267740d58$/);
    } finally {
      globalThis.fetch = origFetchFda;
    }

    // arXiv HTML 404 -> DataCite DOI 10.48550/arXiv.<baseId> fallback via OpenAlex TEI
    await withTempEnv({
      OPENALEX_API_URL: `${mockUrl}/openalex`,
      OPENALEX_CONTENT_URL: `${mockUrl}/oa-content`,
      OPENALEX_API_KEY: 'offline-oa-test-key',
    }, async () => {
      const origFetchArx = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.startsWith(`${mockUrl}/arxiv?`)) {
          return new Response('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T00:00:00Z</published><title>Attention Is All You Need</title><summary>Short fallback summary.</summary><author><name>Ashish Vaswani</name></author></entry></feed>', { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
        }
        if (u.includes('10.48550') && u.includes('1706.03762')) {
          return new Response(JSON.stringify({
            id: 'https://openalex.org/W123456',
            doi: 'https://doi.org/10.48550/arXiv.1706.03762',
            has_content: { grobid_xml: true },
            content_urls: { grobid_xml: `${mockUrl}/oa-content/W123456.xml` },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return origFetchArx(url, init);
      };
      try {
        const { record: arxViaOa } = await arxivConnector.open({ id: '1706.03762v7' });
        assert.equal(arxViaOa.contentDepth, 'full_text');
        assert.equal(arxViaOa.fullTextSource, 'openalex_tei');
        assert.match(arxViaOa.originalText, /Full-text recovery reached 74%/);
      } finally {
        globalThis.fetch = origFetchArx;
      }
    });
  });
});

test('fulltext Step 1+2: DOI cascade (PMC, OpenAlex TEI, CORE, miss) & 5 connector open() methods incl. bare DOI', async () => {
  resetConnectorResilience();
  await withTempEnv({
    PMC_IDCONV_API_URL: `${mockUrl}/idconv`,
    NCBI_EUTILS_API_URL: `${mockUrl}/ncbi`,
    OPENALEX_API_URL: `${mockUrl}/openalex`,
    OPENALEX_CONTENT_URL: `${mockUrl}/oa-content`,
    OPENALEX_API_KEY: 'offline-oa-test-key',
    CORE_API_URL: `${mockUrl}/core`,
    CORE_API_KEY: 'offline-core-test-key',
    DOAJ_API_URL: `${mockUrl}/doaj`,
    OPENAIRE_API_URL: `${mockUrl}/openaire`,
    HAL_API_URL: `${mockUrl}/hal`,
    OSTI_API_URL: `${mockUrl}/osti`,
    USGS_API_URL: `${mockUrl}/usgs`,
  }, async () => {
    const cache = createLruCache(40);
    // 1. Keyless PMC JATS path
    const pmcHit = await resolveFullTextByDoi('10.1371/journal.pone.0213507', { cache });
    assert.equal(pmcHit.found, true);
    assert.equal(pmcHit.fullTextSource, 'pmc_jats');

    // 2. OpenAlex GROBID TEI (legacy shape) path
    const oaHit = await resolveFullTextByDoi('10.9999/oa-only', { cache });
    assert.equal(oaHit.found, true);
    assert.equal(oaHit.fullTextSource, 'openalex_tei');
    assert.match(oaHit.text, /Full-text recovery reached 74%/);

    // 3. CORE fullText path
    const coreHit = await resolveFullTextByDoi('10.9999/core-only', { cache });
    assert.equal(coreHit.found, true);
    assert.equal(coreHit.fullTextSource, 'core_fulltext');
    assert.match(coreHit.text, /renewable grid integration/);

    // 4. CORE restricted placeholder must NOT be accepted as full text
    const coreRestricted = await resolveFullTextByDoi('10.9999/core-restricted', { cache });
    assert.equal(coreRestricted.found, false);

    // 5. Complete miss returns found: false
    const miss = await resolveFullTextByDoi('10.9999/none', { cache });
    assert.equal(miss.found, false);

    // 6. All 5 DOI-cascade connectors open native IDs, doi: prefix, and bare DOIs
    const [doajRec, openaireRec, halRec, ostiRec, usgsRec] = await Promise.all([
      doajConnector.open({ id: 'doaj-rec-1', cache }).then((r) => r.record),
      openaireConnector.open({ id: 'oa-rec-doi', cache }).then((r) => r.record),
      halConnector.open({ id: 'hal-01234567', cache }).then((r) => r.record),
      ostiConnector.open({ id: '12345', cache }).then((r) => r.record),
      usgsConnector.open({ id: 'usgs-1', cache }).then((r) => r.record),
    ]);
    for (const rec of [doajRec, openaireRec, halRec, ostiRec, usgsRec]) {
      assert.equal(rec.contentDepth, 'full_text', `${rec.serverId} should resolve full text via DOI`);
      assert.equal(rec.fullTextSource, 'pmc_jats');
    }

    const { record: bareDoaj } = await doajConnector.open({ id: '10.1371/journal.pone.0213507', cache });
    assert.equal(bareDoaj.contentDepth, 'full_text');
    const { record: prefixOsti } = await ostiConnector.open({ id: 'doi:10.1371/journal.pone.0213507', cache });
    assert.equal(prefixOsti.contentDepth, 'full_text');
  });
});

test('fulltext Step 2: openalex & core are gated when keys unset, work with keys set, guard CORE placeholder, and redact secrets', async () => {
  resetConnectorResilience();
  // HTTP-level gating when keys are unset on appNoKeysPort
  for (const id of ['openalex', 'core']) {
    const res = await request(appNoKeysPort, '/api/research/jobs', {
      body: { question: 'اختبار', options: { serverIds: [id] } },
    });
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error, 'SERVER_UNAVAILABLE');
  }

  await withTempEnv({
    OPENALEX_API_URL: `${mockUrl}/openalex`,
    OPENALEX_CONTENT_URL: `${mockUrl}/oa-content`,
    OPENALEX_API_KEY: 'oa-super-secret-xyz',
    CORE_API_URL: `${mockUrl}/core`,
    CORE_API_KEY: 'core-super-secret-xyz',
  }, async () => {
    const cache = createLruCache(40);
    const oaRequests = [];
    const origAuthFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith(`${mockUrl}/openalex/`) || u.startsWith(`${mockUrl}/oa-content/`)) {
        oaRequests.push({ url: u, auth: init?.headers?.Authorization || init?.headers?.authorization || '' });
      }
      return origAuthFetch(url, init);
    };
    let oaSearch;
    let oaOpen;
    try {
      oaSearch = await openalexConnector.search({ query: 'repositories', limit: 2, cache });
      oaOpen = (await openalexConnector.open({ id: 'W123456', cache })).record;
    } finally {
      globalThis.fetch = origAuthFetch;
    }
    assert.ok(oaRequests.length >= 3, 'expected search, work lookup, and TEI content requests');
    for (const r of oaRequests) {
      assert.equal(r.auth, 'Bearer oa-super-secret-xyz');
      assert.doesNotMatch(r.url, /api_key=/i);
    }
    assert.match(oaRequests[0].url, /filter=has_content\.grobid_xml%3Atrue/);
    assert.equal(oaSearch.items.length, 1);
    assert.equal(oaSearch.items[0].contentDepth, 'abstract_only');
    assert.equal(oaSearch.items[0].canOpenFull, true);
    assert.match(oaSearch.items[0].originalText, /OpenAlex abstract text/);
    assert.equal(oaOpen.contentDepth, 'full_text');
    assert.equal(oaOpen.fullTextSource, 'openalex_tei');

    const coreSearch = await coreConnector.search({ query: 'microgrid', limit: 2, cache });
    assert.equal(coreSearch.items.length, 2);
    assert.equal(coreSearch.items[0].identifiers.hasCachedFullText, true);
    assert.equal(coreSearch.items[1].identifiers.hasCachedFullText, false);

    const { record: coreOpenOk } = await coreConnector.open({ id: '98765', cache });
    assert.equal(coreOpenOk.contentDepth, 'full_text');
    assert.equal(coreOpenOk.fullTextSource, 'core_fulltext');

    const { record: coreOpenRestricted } = await coreConnector.open({ id: '98766', cache });
    assert.equal(coreOpenRestricted.contentDepth, 'abstract_only');
    assert.doesNotMatch(coreOpenRestricted.originalText, /Not available for public API users/i);

    // Verify API key redaction in errors
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith(`${mockUrl}/openalex/`)) {
        return new Response('Upstream failed with oa-super-secret-xyz', { status: 500 });
      }
      if (String(url).startsWith(`${mockUrl}/core/`)) {
        return new Response('Bearer core-super-secret-xyz rejected', { status: 401 });
      }
      return origFetch(url, init);
    };
    try {
      await assert.rejects(
        () => openalexConnector.search({ query: 'leak-check', limit: 1 }),
        (err) => !String(err.message).includes('oa-super-secret-xyz') && !String(err.detail || '').includes('oa-super-secret-xyz')
      );
      await assert.rejects(
        () => coreConnector.search({ query: 'leak-check', limit: 1 }),
        (err) => !String(err.message).includes('core-super-secret-xyz') && !String(err.detail || '').includes('core-super-secret-xyz')
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('single-round Gemini auto-open opens up to 3 top openable hits (max 1 per server) and promotes contentDepth', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  let capturedGeminiPrompt = '';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://generativelanguage.googleapis.com/')) {
      const payload = JSON.parse(init?.body || '{}');
      capturedGeminiPrompt = payload?.contents?.[0]?.parts?.[0]?.text || '';
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ text: 'تقرير موحّد يستند إلى النصوص الكاملة [Metformin](https://europepmc.org/article/PMC/PMC999999).' }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${mockUrl}/arxiv-html/math/0601001v1`) {
      const para = 'Full arXiv HTML body text inside single-round auto-open verifying section extraction and context promotion across research providers. '.repeat(5);
      return new Response(`<html><body><article class="ltx_document"><div class="ltx_abstract"><p class="ltx_p">Auto-open arXiv abstract.</p></div><section class="ltx_section"><h2 class="ltx_title">1 Method</h2><p class="ltx_p">${para}</p></section></article></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return origFetch(url, init);
  };

  try {
    await withTempEnv({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'offline-gemini-test-key',
      LLM_MODEL: 'gemini-2.5-flash',
      ARXIV_API_URL: `${mockUrl}/arxiv`,
      ARXIV_HTML_URL: `${mockUrl}/arxiv-html`,
      WORLDBANK_API_URL: `${mockUrl}/worldbank`,
      WORLDBANK_TXT_URL: `${mockUrl}/wb-txt`,
      EUROPEPMC_API_URL: `${mockUrl}/europepmc`,
      NVD_API_URL: `${mockUrl}/nvd`,
    }, async () => {
      const result = await runHybridAgent({
        question: 'metformin finance attention',
        options: { serverIds: ['arxiv', 'worldbank', 'europepmc', 'nvd'] },
      });
      const openEntries = result.toolTrail.filter((t) => t.name === 'academic_open');
      assert.equal(openEntries.length, 3);
      assert.deepEqual(openEntries.map((t) => t.server).sort(), ['arxiv', 'europepmc', 'worldbank']);
      assert.ok(openEntries.every((t) => t.ok === true));

      for (const srv of ['arxiv', 'europepmc', 'worldbank']) {
        const ev = result.evidenceSources.find((e) => e.serverId === srv);
        assert.equal(ev?.contentDepth, 'full_text', `${srv} should be promoted to full_text`);
      }
      const nvdEv = result.evidenceSources.find((e) => e.serverId === 'nvd');
      assert.equal(nvdEv?.contentDepth, 'structured_record');

      assert.match(capturedGeminiPrompt, /Full arXiv HTML body text/);
      assert.match(capturedGeminiPrompt, /Randomized cohort n=120/);
      assert.match(capturedGeminiPrompt, /Islamic finance mechanisms including sukuk/);
      assert.equal(result.verification.allVerified, true);
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('UI helper: getContentDepthLabel maps all depths and returns empty string for legacy sessions', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const startIdx = js.indexOf('function getContentDepthLabel(depth)');
  const endIdx = js.indexOf('function createEvidenceCard(');
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const { getContentDepthLabel } = runInNewContext(`${js.slice(startIdx, endIdx)}\n({ getContentDepthLabel })`, {});
  assert.equal(getContentDepthLabel('full_text'), 'نص كامل');
  assert.equal(getContentDepthLabel('abstract_only'), 'ملخص فقط');
  assert.equal(getContentDepthLabel('structured_record'), 'سجل موثّق');
  assert.equal(getContentDepthLabel('metadata_only'), 'بيانات وصفية');
  assert.equal(getContentDepthLabel(undefined), '');
  assert.equal(getContentDepthLabel(''), '');
});

test('book text parsers clean Gutenberg, Wikimedia parse, LibreTexts nested HTML, OpenStax SSR, and IA OCR', () => {
  // 1. Gutenberg boilerplate strip + chapter-aware excerpt selection
  const gutRaw = [
    'Header license notice to strip completely.',
    '*** START OF THE PROJECT GUTENBERG EBOOK ETHICS ***',
    '',
    'BOOK I',
    '',
    'Every art and every inquiry aims at some good.',
    '',
    'CHAPTER 2',
    'Unrelated filler paragraph '.repeat(180),
    '',
    'CHAPTER 3',
    'Justice in political community depends on fair distribution and friendship among citizens. '.repeat(8),
    '',
    '*** END OF THE PROJECT GUTENBERG EBOOK ETHICS ***',
    'Footer license notice to strip completely.',
  ].join('\n');
  const gutClean = cleanGutenbergPlainText(gutRaw, { query: 'justice friendship', maxChars: 1_500 });
  assert.doesNotMatch(gutClean, /Header license notice|Footer license notice/);
  assert.match(gutClean, /Every art and every inquiry/);
  assert.match(gutClean, /Justice in political community/);

  // 2. Wikimedia parsed HTML strips navbox/editsection/style and keeps body
  const wmHtml = '<style>.mw-parser-output{color:red}</style><div class="wst-header">Header chrome</div><span class="mw-editsection">[edit]</span><table class="navbox"><tr><td>Nav noise</td></tr></table><h2>Chapter I</h2><p>Variation under domestication begins with careful observation of breeds.</p>';
  const wmText = extractWikimediaParsedHtmlText(wmHtml);
  assert.doesNotMatch(wmText, /color:red|Header chrome|Nav noise|\[edit\]/);
  assert.match(wmText, /## Chapter I/);
  assert.match(wmText, /Variation under domestication/);

  // 3. LibreTexts balanced nested <section class="mt-content-container"> + MathJax macro stripping
  const ltHtml = `<html><head><style>.mt-content-container p{color:black}</style></head><body>
    <section class="mt-content-container">
      <p>\\( \\newcommand{\\vecs}[1]{\\mathbf{#1}} \\)</p>
      <section><h2>1.1 Chemistry as a Science</h2><p>Chemistry studies matter and the transformations it undergoes in nature.</p></section>
      <p>Observation and hypothesis testing anchor the scientific method.</p>
    </section>
    <footer>Site footer excluded</footer>
  </body></html>`;
  const ltText = extractLibreTextsHtmlFullText(ltHtml);
  assert.doesNotMatch(ltText, /newcommand|Site footer excluded/);
  assert.match(ltText, /Chemistry studies matter/);
  assert.match(ltText, /Observation and hypothesis testing/);

  // 4. OpenStax __PRELOADED_STATE__ tree + MathML annotation deduplication
  const preload = JSON.stringify({
    content: {
      book: {
        title: 'Calculus Volume 1',
        tree: {
          title: 'Calculus Volume 1',
          slug: 'calculus',
          contents: [
            { title: '<span class="os-number">1.1</span> <span class="os-text">Review of Functions</span>', slug: '1-1-review-of-functions' },
          ],
        },
      },
    },
  });
  const osHtml = `<html><head><script>window.__PRELOADED_STATE__ = ${preload};</script></head><body><main><h1>1.1 Review of Functions</h1><p>A function assigns each input <math><mi>x</mi><annotation encoding="TeX">x</annotation></math> to exactly one output in the domain.</p></main></body></html>`;
  const osParsed = extractOpenStaxPageData(osHtml);
  assert.equal(osParsed.bookTitle, 'Calculus Volume 1');
  assert.deepEqual(osParsed.sections, [{ title: '1.1 Review of Functions', slug: '1-1-review-of-functions' }]);
  assert.match(osParsed.text, /A function assigns each input x to exactly one output/);
  assert.doesNotMatch(osParsed.text, /x x/);

  // 5. IA OCR noise filtering
  const ocrRaw = '12\n!@# $%^ &*()\n---===\nIbn Khaldun wrote about social cohesion and the rise of dynasties in his Muqaddimah.\n\n45\nHistory reveals patterns of civilization and urban growth over centuries.';
  const ocrClean = cleanInternetArchiveOcrText(ocrRaw, { query: 'cohesion', maxChars: 1_000 });
  assert.doesNotMatch(ocrClean, /!@#|\n12\n/);
  assert.match(ocrClean, /Ibn Khaldun wrote about social cohesion/);
  assert.match(ocrClean, /patterns of civilization/);
});

test('book and textbook connectors: Gutenberg, Wikimedia parse fallback, Wikibooks, Turath, LibreTexts, OpenStax, IA SSRF, and OpenAlex book filter', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const cache = createLruCache(100);
  const localBase = 'https://local.test';
  const capturedUrls = [];

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    capturedUrls.push(u);

    // Gutenberg OPDS + TXT
    if (u.startsWith(`${localBase}/gutenberg/ebooks/search.opds/`)) {
      return new Response(`<?xml version="1.0"?><feed>
        <entry><id>https://www.gutenberg.org/ebooks/authors/search.opds/?query=aristotle</id><title>Authors</title><content>2 authors</content></entry>
        <entry><id>https://www.gutenberg.org/ebooks/8438.opds</id><title>The Nicomachean ethics of Aristotle</title><content>Aristotle</content></entry>
      </feed>`, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
    }
    if (u === `${localBase}/gutenberg-txt/cache/epub/8438/pg8438.txt`) {
      return new Response(`*** START OF THE PROJECT GUTENBERG EBOOK ETHICS ***\n\nBOOK I\n\nEvery art and every inquiry aims at some good. ${'Happiness is an activity of soul in accordance with complete virtue. '.repeat(4)}\n\n*** END OF THE PROJECT GUTENBERG EBOOK ETHICS ***`, { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }

    // Wikisource EN & AR parse fallback + Wikibooks
    if (u.startsWith(`${localBase}/ws-en`) && u.includes('prop=extracts')) {
      return new Response(JSON.stringify({ query: { pages: { 351692: { pageid: 351692, title: 'On the Origin of Species/Chapter I', extract: '', fullurl: 'https://en.wikisource.org/wiki/On_the_Origin_of_Species/Chapter_I' } } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/ws-en`) && u.includes('action=parse')) {
      return new Response(JSON.stringify({ parse: { displaytitle: 'On the Origin of Species/Chapter I', text: { '*': '<div class="wst-header">Skip</div><p>When we look to the individuals of the same variety or sub-variety of our older cultivated plants and animals.</p>' } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/ws-ar`) && u.includes('prop=extracts')) {
      return new Response(JSON.stringify({ query: { pages: { 10: { pageid: 10, title: 'المقدمة', extract: '' } } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/ws-ar`) && u.includes('action=parse')) {
      return new Response(JSON.stringify({ parse: { text: { '*': '<p>اعلم أن فن التاريخ فن عزيز المذهب جم الفوائد شريف الغاية إذ يوقفنا على أحوال الماضين.</p>' } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/wb`) && u.includes('list=search')) {
      return new Response(JSON.stringify({ query: { searchinfo: { totalhits: 1 }, search: [{ pageid: 55, title: 'Linear Algebra', snippet: 'Vectors and matrices' }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Turath search + page
    if (u.startsWith(`${localBase}/turath/search`)) {
      return new Response(JSON.stringify({
        count: 1,
        data: [{
          book_id: 7310,
          meta: JSON.stringify({ page_id: 1, page: 7, vol: '1', book_name: 'علم المقاصد الشرعية', author_name: 'نور الدين الخادمي', headings: ['مقدمة'] }),
          snip: 'بيان <em>مقاصد الشريعة</em> الكلية',
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/turath/page`)) {
      return new Response(JSON.stringify({
        meta: JSON.stringify({ page_id: 1, page: 7, vol: '1', book_name: 'علم المقاصد الشرعية', author_name: 'نور الدين الخادمي', headings: ['مقدمة'] }),
        text: 'بسم الله الرحمن الرحيم. علم المقاصد الشرعية يُعنى ببيان الحكم والغايات التي أُنيطت بها الأحكام.',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // LibreTexts books-v2 search + TOC + chapter HTML
    if (u.startsWith(`${localBase}/lt/api/v1/search/books-v2`)) {
      assert.match(u, /searchQuery=/);
      return new Response(JSON.stringify({
        err: false,
        numResults: 1,
        results: [{ bookID: 'chem-177334', title: 'Introductory Chemistry', author: 'Libre Author', library: 'chem', course: 'Chem 101' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/lt/api/v1/commons/book/chem-177334/toc`) {
      return new Response(JSON.stringify({
        toc: {
          title: 'Introductory Chemistry',
          children: [
            { title: 'Table of Contents', url: `${localBase}/lt-page/Table_of_Contents` },
            { title: '1.1 Thermodynamics', url: `${localBase}/lt-page/1.1_Thermodynamics` },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/lt-page/1.1_Thermodynamics`) {
      return new Response(`<section class="mt-content-container"><p>\\(\\newcommand{\\x}{y}\\)</p><section><h2>Thermodynamics</h2><p>${'Energy conservation governs all thermodynamic processes in closed and open systems. '.repeat(3)}</p></section></section>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    // OpenStax catalog + SSR page
    if (u.startsWith(`${localBase}/os/apps/cms/api/v2/pages/`)) {
      return new Response(JSON.stringify({
        items: [{ meta: { slug: 'calculus-volume-1' }, title: 'Calculus Volume 1', subjects: ['Math'], webview_rex_link: `${localBase}/os/books/calculus-volume-1/pages/1-introduction` }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/os/books/calculus-volume-1/pages/1-introduction`) {
      const preload = JSON.stringify({ content: { book: { title: 'Calculus Volume 1', tree: { title: 'Calc', slug: 'calc', contents: [{ title: '1.1 Review of Functions', slug: '1-1-review-of-functions' }] } } } });
      return new Response(`<html><script>window.__PRELOADED_STATE__ = ${preload};</script><main><p>Introductory overview paragraph for Calculus Volume 1.</p></main></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    if (u === `${localBase}/os/books/calculus-volume-1/pages/1-1-review-of-functions`) {
      const preload = JSON.stringify({ content: { book: { title: 'Calculus Volume 1', tree: { title: 'Calc', slug: 'calc', contents: [{ title: '1.1 Review of Functions', slug: '1-1-review-of-functions' }] } } } });
      return new Response(`<html><script>window.__PRELOADED_STATE__ = ${preload};</script><main><h1>1.1 Review of Functions</h1><p>${'A function relates each input element in the domain to exactly one output element in the range. '.repeat(3)}</p></main></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    // Internet Archive search + metadata + inside.php + djvu.txt + SSRF redirect test
    if (u.startsWith(`${localBase}/ia/advancedsearch.php`)) {
      return new Response(JSON.stringify({
        response: {
          numFound: 1,
          docs: [{ identifier: 'muqaddimah-test', title: 'Muqaddimah', creator: 'Ibn Khaldun', year: '1377', language: 'Arabic' }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/ia/metadata/muqaddimah-test`) {
      return new Response(JSON.stringify({
        d1: 'ia600803.us.archive.org',
        dir: '/0/items/muqaddimah-test',
        metadata: { title: 'Muqaddimah', creator: 'Ibn Khaldun', language: 'ara', year: '1377' },
        files: [{ name: 'muqaddimah_hocr.html' }, { name: 'muqaddimah_djvu.txt' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/ia-inside/fulltext/inside.php`)) {
      return new Response(JSON.stringify({
        matches: [{ par: [{ page: 12 }], text: 'Social {{{cohesion}}} sustains the rise of dynasties and cities across generations in historical analysis.' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/ia/metadata/ia-evil-redirect`) {
      return new Response(JSON.stringify({
        metadata: { title: 'Evil Redirect Book', language: 'eng' },
        files: [{ name: 'evil_djvu.txt' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/ia/download/ia-evil-redirect/evil_djvu.txt`) {
      return new Response('', { status: 302, headers: { Location: 'https://evil.example.com/secret' } });
    }

    // OpenAlex book filter + fallback
    if (u.startsWith(`${localBase}/oa-books/works`)) {
      if (u.includes('type%3Abook')) {
        return new Response(JSON.stringify({
          meta: { count: 1 },
          results: [{
            id: 'https://openalex.org/W111',
            type: 'book',
            title: 'Open Access Book Example',
            publication_year: 2025,
            language: 'en',
            authorships: [{ author: { display_name: 'Dr. Test' } }],
            open_access: { is_oa: true },
            has_content: { grobid_xml: true },
            content_urls: { grobid_xml: 'https://content.openalex.org/works/W111.grobid-xml' },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ meta: { count: 0 }, results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return origFetch(url, init);
  };

  try {
    await withTempEnv({
      GUTENBERG_OPDS_URL: `${localBase}/gutenberg`,
      GUTENBERG_TXT_URL: `${localBase}/gutenberg-txt`,
      WIKISOURCE_EN_API_URL: `${localBase}/ws-en`,
      WIKISOURCE_AR_API_URL: `${localBase}/ws-ar`,
      WIKIBOOKS_API_URL: `${localBase}/wb`,
      TURATH_API_URL: `${localBase}/turath`,
      LIBRETEXTS_COMMONS_URL: `${localBase}/lt`,
      LIBRETEXTS_PAGE_URL: `${localBase}/lt-page`,
      OPENSTAX_API_URL: `${localBase}/os`,
      INTERNET_ARCHIVE_API_URL: `${localBase}/ia`,
      INTERNET_ARCHIVE_INSIDE_URL: `${localBase}/ia-inside`,
      OPENALEX_API_URL: `${localBase}/oa-books`,
      OPENALEX_API_KEY: 'oa-book-filter-test-key',
    }, async () => {
      // Gutenberg: OPDS facet skipped, ebook 8438 opened to full_text
      const gutSearch = await gutenbergConnector.search({ query: 'aristotle', limit: 5, cache });
      assert.equal(gutSearch.items.length, 1);
      assert.equal(gutSearch.items[0].recordId, '8438');
      assert.equal(gutSearch.items[0].citation.url, 'https://www.gutenberg.org/ebooks/8438');
      const gutOpen = await gutenbergConnector.open({ id: '8438', query: 'happiness virtue', cache });
      assert.equal(gutOpen.record.contentDepth, 'full_text');
      assert.equal(gutOpen.record.fullTextSource, 'gutenberg_txt');
      assert.match(gutOpen.record.text, /Happiness is an activity/);

      // Wikisource EN & AR parse fallback + Wikibooks
      const wsEnOpen = await wikisourceEnConnector.open({ id: 'en:351692', cache });
      assert.equal(wsEnOpen.record.contentDepth, 'full_text');
      assert.equal(wsEnOpen.record.fullTextSource, 'wikimedia_parse');
      assert.match(wsEnOpen.record.text, /cultivated plants/);
      const wsArOpen = await wikisourceArConnector.open({ id: 'ar:10', cache });
      assert.equal(wsArOpen.record.fullTextSource, 'wikimedia_parse');
      assert.match(wsArOpen.record.text, /فن التاريخ/);
      const wbSearch = await wikibooksConnector.search({ query: 'linear algebra', lang: 'en', cache });
      assert.equal(wbSearch.items[0].citation.url, 'https://en.wikibooks.org/wiki/Linear_Algebra');

      // Turath search + open
      const trSearch = await turathConnector.search({ query: 'مقاصد الشريعة', cache });
      assert.equal(trSearch.items[0].recordId, '7310:1');
      assert.equal(trSearch.items[0].citation.url, 'https://app.turath.io/book/7310?page=1');
      const trOpen = await turathConnector.open({ id: '7310:1', cache });
      assert.equal(trOpen.record.contentDepth, 'full_text');
      assert.equal(trOpen.record.fullTextSource, 'turath_page');
      assert.match(trOpen.record.text, /علم المقاصد الشرعية/);

      // LibreTexts search + open
      const ltSearch = await libretextsConnector.search({ query: 'thermodynamics', cache });
      assert.equal(ltSearch.items[0].recordId, 'chem-177334');
      const ltOpen = await libretextsConnector.open({ id: 'chem-177334', query: 'thermodynamics', cache });
      assert.equal(ltOpen.record.contentDepth, 'full_text');
      assert.equal(ltOpen.record.fullTextSource, 'libretexts_html');
      assert.match(ltOpen.record.text, /Energy conservation governs/);

      // OpenStax search (surfaces section slug) + open
      const osSearch = await openstaxConnector.search({ query: 'calculus functions', cache });
      assert.equal(osSearch.items[0].recordId, 'calculus-volume-1/1-1-review-of-functions');
      const osOpen = await openstaxConnector.open({ id: 'calculus-volume-1/1-1-review-of-functions', cache });
      assert.equal(osOpen.record.contentDepth, 'full_text');
      assert.equal(osOpen.record.fullTextSource, 'openstax_html');
      assert.match(osOpen.record.text, /domain to exactly one output/);

      // Internet Archive search + inside.php hit + SSRF redirect rejection
      const iaSearch = await internetArchiveConnector.search({ query: 'muqaddimah', cache });
      assert.equal(iaSearch.items[0].recordId, 'muqaddimah-test');
      const iaOpen = await internetArchiveConnector.open({ id: 'muqaddimah-test', query: 'cohesion', cache });
      assert.equal(iaOpen.record.contentDepth, 'full_text');
      assert.equal(iaOpen.record.fullTextSource, 'ia_search_inside');
      assert.match(iaOpen.record.text, /\[ص 12\].*cohesion/);
      await assert.rejects(
        () => internetArchiveConnector.open({ id: 'ia-evil-redirect', cache }),
        (err) => err?.code === 'DISALLOWED_REDIRECT'
      );

      // OpenAlex book type filter
      const oaBooks = await openalexConnector.search({ query: 'ethics', filters: { openalexTypes: 'book|book-chapter' }, cache });
      assert.equal(oaBooks.items[0].identifiers.workType, 'book');
      assert.ok(capturedUrls.some((x) => x.includes('type%3Abook')));
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('config: applyEnvLines lets later .env lines override earlier ones without clobbering pre-existing env', () => {
  const target = { LLM_BASE_URL: 'https://override.example/v1' };
  const sample = [
    '# default',
    'LLM_PROVIDER=deepseek',
    'LLM_MODEL=deepseek-flash',
    'LLM_BASE_URL=https://api.deepseek.com',
    'LLM_PROVIDER=meta',
    'LLM_MODEL=muse-ember-1.1',
    'LLM_BASE_URL=https://api.meta.ai/v1',
  ].join('\n');
  applyEnvLines(sample, target);
  assert.equal(target.LLM_PROVIDER, 'meta');
  assert.equal(target.LLM_MODEL, 'muse-ember-1.1');
  assert.equal(target.LLM_BASE_URL, 'https://override.example/v1');
});

test('IA OCR quality: scoreOcrReadability, reversed Arabic fix, engine ranking, pageScanUrl, and POST /api/clean-ocr', async () => {
  // 1. Readability scoring
  const cleanScore = scoreOcrReadability('قال ابن خلدون في مقدمته إن علم التاريخ من العلوم المهمة في دراسة المجتمعات والعمران البشري.');
  assert.equal(cleanScore.level, 'high');
  assert.equal(cleanScore.isReversedArabic, false);

  const noisyScore = scoreOcrReadability('ا ١ ع ظ . !@# ال1زة ص 2 ب م ق ة 3 ت س 998877 &&&');
  assert.equal(noisyScore.level, 'low');

  const reversedRaw = 'يذلا باتكلا يف ىلع نم ذه يتلا نأ ىلإ خيراتلا ملع';
  const reversedScore = scoreOcrReadability(reversedRaw);
  assert.equal(reversedScore.isReversedArabic, true);
  assert.equal(reversedScore.level, 'low');
  const unreversed = cleanInternetArchiveOcrText(reversedRaw);
  assert.match(unreversed, /علم التاريخ|في|من|على|الذي/);

  // 2. IA search ranking (Tesseract 5 over ABBYY 8) + language clause + pageScanUrl
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const seenIaUrls = [];
  const localBase = 'https://local.test';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith(`${localBase}/ia2/advancedsearch.php`)) {
      seenIaUrls.push(u);
      return new Response(JSON.stringify({
        response: {
          numFound: 2,
          docs: [
            { identifier: 'old-abbyy', title: 'Old Scan', language: 'Arabic', ocr: 'ABBYY FineReader 8.0' },
            { identifier: 'new-tess5', title: 'المقدمة', language: 'Arabic', ocr: 'tesseract 5.3.0-6-g76ae' },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u === `${localBase}/ia2/metadata/new-tess5`) {
      return new Response(JSON.stringify({
        d1: 'ia600803.us.archive.org',
        dir: '/0/items/new-tess5',
        metadata: { title: 'المقدمة', language: 'ara', ocr: 'tesseract 5.3.0-6-g76ae' },
        files: [{ name: 'new_hocr.html' }, { name: 'new_djvu.txt' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith(`${localBase}/ia2-inside/fulltext/inside.php`)) {
      return new Response(JSON.stringify({
        matches: [{ par: [{ page: 42 }], text: 'علم التاريخ فن عزيز المذهب {{{المقدمة}}} في أحوال الأمم والاجتماع الإنساني عبر العصور.' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url, init);
  };
  try {
    await withTempEnv({
      INTERNET_ARCHIVE_API_URL: `${localBase}/ia2`,
      INTERNET_ARCHIVE_INSIDE_URL: `${localBase}/ia2-inside`,
    }, async () => {
      const cache = createLruCache(20);
      const s = await internetArchiveConnector.search({ query: 'المقدمة ابن خلدون', limit: 2, cache });
      assert.equal(s.items[0].recordId, 'new-tess5');
      assert.equal(s.items[0].identifiers.ocrEngine, 'tesseract 5.3.0-6-g76ae');
      assert.ok(seenIaUrls.some((x) => x.includes('Arabic')));
      const o = await internetArchiveConnector.open({ id: 'new-tess5', query: 'المقدمة', cache });
      assert.equal(o.record.metadata.pageScanUrl, 'https://archive.org/details/new-tess5/page/n42/mode/1up');
      assert.equal(o.record.metadata.ocrQuality, 'high');
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  // 3. POST /api/clean-ocr security, validation, and cache hit
  const csrf = await request(appFullPort, '/api/clean-ocr', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { text: 'noisy ocr', lang: 'ar' },
  });
  assert.equal(csrf.status, 403);

  const noAuth = await request(appFullPort, '/api/clean-ocr', {
    body: { text: 'noisy ocr', lang: 'ar' },
  });
  assert.equal(noAuth.status, 401);

  const noKey = await request(appNoKeysPort, '/api/clean-ocr', {
    body: { text: 'noisy ocr', lang: 'ar' },
  });
  assert.equal(noKey.status, 400);
  assert.equal(JSON.parse(noKey.body).error, 'LLM_NOT_CONFIGURED');

  const hitsBefore = translateUpstreamHits;
  const ocrPayload = { sourceId: 'internet_archive:new-tess5', text: 'علم التار يخ فن عزيز', lang: 'ar' };
  const first = await request(appFullPort, '/api/clean-ocr', { headers: accessHeaders, body: ocrPayload });
  assert.equal(first.status, 200);
  const firstData = JSON.parse(first.body);
  assert.ok(firstData.cleanedText);
  assert.equal(firstData.cached, false);
  assert.equal(translateUpstreamHits, hitsBefore + 1);

  const second = await request(appFullPort, '/api/clean-ocr', { headers: accessHeaders, body: ocrPayload });
  assert.equal(second.status, 200);
  assert.equal(JSON.parse(second.body).cached, true);
  assert.equal(translateUpstreamHits, hitsBefore + 1);
});

test('multilingual routing: IA lang filtering (ar/en/all/auto), Gemini bilingual dual-search, and academic_search lang enum', async () => {
  // 1. Internet Archive lang clause behavior
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const iaQueries = [];
  const localBase = 'https://local.test';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith(`${localBase}/ia-ml/advancedsearch.php`)) {
      iaQueries.push(new URL(u).searchParams.get('q') || '');
      return new Response(JSON.stringify({
        response: {
          numFound: 1,
          docs: [{ identifier: 'canon-lat', title: 'Canon Medicinae', language: 'Latin', ocr: 'tesseract 5.3.0' }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://generativelanguage.googleapis.com/')) {
      const payload = JSON.parse(init?.body || '{}');
      const sys = payload?.systemInstruction?.parts?.[0]?.text || '';
      if (sys.includes('English search keywords') || sys.includes('English search sub-queries')) {
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Avicenna Canon Medicine Europe' }] } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'نتيجة بحث ثنائي اللغة [Canon Medicinae](https://archive.org/details/canon-lat).' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url, init);
  };

  try {
    await withTempEnv({
      INTERNET_ARCHIVE_API_URL: `${localBase}/ia-ml`,
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'offline-gemini-ml-key',
      LLM_MODEL: 'gemini-2.5-flash',
    }, async () => {
      const cache = createLruCache(20);
      await internetArchiveConnector.search({ query: 'ابن سينا', lang: 'ar', cache });
      await internetArchiveConnector.search({ query: 'Avicenna', lang: 'en', cache });
      await internetArchiveConnector.search({ query: 'Avicenne', lang: 'all', cache });
      await internetArchiveConnector.search({ query: 'Avicenna Canon', cache });

      assert.match(iaQueries[0], /language:\(Arabic OR ara\)/);
      assert.match(iaQueries[1], /language:\(English OR eng\)/);
      assert.doesNotMatch(iaQueries[2], /language:\(/);
      assert.doesNotMatch(iaQueries[3], /language:\(/);

      // Single-round Gemini issues BOTH Arabic (lang: ar) and global/English (lang: all) searches on internet_archive
      iaQueries.length = 0;
      const res = await runHybridAgent({
        question: 'ما أثر كتاب القانون في الطب لابن سينا في أوروبا؟',
        options: { serverIds: ['internet_archive'] },
      });
      const iaCalls = res.toolTrail.filter((t) => t.name === 'academic_search' && t.server === 'internet_archive');
      assert.equal(iaCalls.length, 2);
      assert.deepEqual(iaCalls.map((c) => c.args.lang).sort(), ['all', 'ar']);
      assert.ok(iaCalls.some((c) => /Avicenna Canon Medicine Europe/.test(c.args.query)));
      assert.ok(iaCalls.some((c) => /ابن سينا/.test(c.args.query)));
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  // 2. Verify tool-calling prompt & schema expose 3 tiers and lang: ['ar', 'en', 'all']
  const agentSrc = await readFile(new URL('../src/agent/research-agent.mjs', import.meta.url), 'utf8');
  assert.match(agentSrc, /enum:\s*\['ar',\s*'en',\s*'all'\]/);
  assert.match(agentSrc, /خوادم عالمية متعددة اللغات/);
});

test('local OCR sidecar: POST /api/ocr-page enforces CSRF/auth/config, blocks SSRF redirects, and caches results', async () => {
  const csrf = await request(appFullPort, '/api/ocr-page', {
    headers: { ...accessHeaders, Origin: 'https://evil.example' },
    body: { identifier: 'test-book', page: 0 },
  });
  assert.equal(csrf.status, 403);

  const noAuth = await request(appFullPort, '/api/ocr-page', {
    body: { identifier: 'test-book', page: 0 },
  });
  assert.equal(noAuth.status, 401);

  const notConfigured = await request(appNoKeysPort, '/api/ocr-page', {
    body: { identifier: 'test-book', page: 0 },
  });
  assert.equal(notConfigured.status, 400);
  assert.equal(JSON.parse(notConfigured.body).error, 'OCR_SIDECAR_NOT_CONFIGURED');

  // Local mock IA page image + local mock OCR sidecar
  let sidecarHits = 0;
  const mockSidecar = createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://${host}`);
    if (u.pathname === '/health') {
      return sendJson(res, { ok: true, device: 'cpu', engines: { kraken: true, rapidocr: true }, models: ['arabic_best.mlmodel'] });
    }
    if (u.pathname === '/ocr') {
      sidecarHits += 1;
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      let parsedBody = {};
      try {
        parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return sendJson(res, { error: 'Invalid JSON body' }, 400);
      }
      const b64 = String(parsedBody?.imageBase64 || '').trim();
      const expectedBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const decoded = Buffer.from(b64, 'base64');
      if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || !decoded.equals(expectedBytes)) {
        return sendJson(res, { error: 'Invalid base64 image' }, 400);
      }
      return sendJson(res, {
        text: 'قال ابن خلدون في المقدمة',
        rawText: 'قال ابن خلدون في المقدمة',
        engine: 'kraken',
        modelName: 'arabic_best.mlmodel',
        script: 'arabic',
        avgConfidence: 0.97,
        correctionsCount: 1,
        usedKenlm: false,
        deskewDeg: -0.5,
        timings: { preprocessMs: 120, ocrMs: 850, postprocessMs: 4 },
      });
    }
    return sendJson(res, { error: 'not found' }, 404);
  });
  mockSidecar.listen(0, host);
  await once(mockSidecar, 'listening');
  const sidecarUrl = `http://${host}:${mockSidecar.address().port}`;

  const mockIa = createServer((req, res) => {
    const u = new URL(req.url || '/', `http://${host}`);
    if (u.pathname === '/download/evil-scan/page/n0.jpg') {
      res.writeHead(302, { Location: 'https://evil.example.com/secret.jpg' });
      return res.end();
    }
    if (u.pathname === '/download/good-scan/page/n5.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    }
    res.writeHead(404);
    return res.end();
  });
  mockIa.listen(0, host);
  await once(mockIa, 'listening');
  const mockIaUrl = `http://${host}:${mockIa.address().port}`;

  try {
    const ocrPort = await startServer({
      APP_ACCESS_TOKEN: accessToken,
      OCR_SIDECAR_URL: sidecarUrl,
      INTERNET_ARCHIVE_API_URL: mockIaUrl,
    });

    const unauthHealth = JSON.parse((await request(ocrPort, '/api/health')).body);
    assert.equal(unauthHealth.authRequired, true);
    assert.equal(unauthHealth.ocrSidecar.ok, true);
    assert.equal(unauthHealth.ocrSidecar.engines, undefined);
    assert.equal(unauthHealth.llm, undefined);
    assert.equal(unauthHealth.translation, undefined);
    assert.equal(unauthHealth.shamela, undefined);
    assert.equal(unauthHealth.cacheEntries, undefined);

    const health = JSON.parse((await request(ocrPort, '/api/health', { headers: accessHeaders })).body);
    assert.equal(health.ocrSidecar.ok, true);
    assert.equal(health.ocrSidecar.engines.kraken, true);

    const ssrf = await request(ocrPort, '/api/ocr-page', {
      headers: accessHeaders,
      body: { identifier: 'evil-scan', page: 0, lang: 'ar' },
    });
    assert.equal(ssrf.status, 403);
    assert.equal(JSON.parse(ssrf.body).error, 'DISALLOWED_REDIRECT');

    const ok1 = await request(ocrPort, '/api/ocr-page', {
      headers: accessHeaders,
      body: { identifier: 'good-scan', page: 5, lang: 'ar' },
    });
    assert.equal(ok1.status, 200);
    const j1 = JSON.parse(ok1.body);
    assert.equal(j1.engine, 'kraken');
    assert.equal(j1.modelName, 'arabic_best.mlmodel');
    assert.equal(j1.avgConfidence, 0.97);
    assert.equal(j1.cached, false);
    assert.equal(j1.pageScanUrl, 'https://archive.org/details/good-scan/page/n5/mode/1up');
    assert.equal(sidecarHits, 1);

    const ok2 = await request(ocrPort, '/api/ocr-page', {
      headers: accessHeaders,
      body: { identifier: 'good-scan', page: 5, lang: 'ar' },
    });
    assert.equal(ok2.status, 200);
    assert.equal(JSON.parse(ok2.body).cached, true);
    assert.equal(sidecarHits, 1);
  } finally {
    mockSidecar.close();
    mockSidecar.closeAllConnections();
    mockIa.close();
    mockIa.closeAllConnections();
  }
});

test('routes: GET /api/categories returns 40 Shamela categories and POST /api/open-page separates body/footnotes', async () => {
  const catRes = await request(appFullPort, '/api/categories');
  assert.equal(catRes.status, 200);
  const { categories } = JSON.parse(catRes.body);
  assert.equal(Array.isArray(categories), true);
  assert.equal(categories.length, 40);
  assert.equal(typeof categories[0].id, 'number');
  assert.equal(typeof categories[0].name, 'string');

  const unauth = await request(appFullPort, '/api/open-page', { body: { book_id: 1, page_id: 2 } });
  assert.equal(unauth.status, 401);

  const badIds = await request(appFullPort, '/api/open-page', {
    headers: accessHeaders,
    body: { book_id: '1.5', page_id: 2 },
  });
  assert.equal(badIds.status, 400);

  const badBody = await request(appFullPort, '/api/open-page', {
    headers: accessHeaders,
    body: [1, 2],
  });
  assert.equal(badBody.status, 400);

  const okRes = await request(appFullPort, '/api/open-page', {
    headers: accessHeaders,
    body: { book_id: 12, page_id: 34, includeFootnotes: true },
  });
  assert.equal(okRes.status, 200);
  const page = JSON.parse(okRes.body);
  assert.equal(page.book_id, 12);
  assert.equal(page.page_id, 34);
  assert.equal(page.canonical_uri, 'shamela:12:34');
  assert.equal(typeof page.body, 'string');
  assert.equal(typeof page.footnotes, 'string');
});

test('llm: anthropic adapter sends x-api-key and anthropic-version and works in runHybridAgent', async () => {
  const origFetch = globalThis.fetch;
  const savedKeys = ['LLM_PROVIDER', 'LLM_MODEL', 'LLM_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'META_API_KEY', 'MODEL_API_KEY', 'OPENALEX_API_KEY', 'CORE_API_KEY', 'EUROPEPMC_API_URL'];
  const saved = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));
  const calls = [];
  try {
    process.env.LLM_PROVIDER = 'anthropic';
    process.env.LLM_MODEL = 'claude-sonnet-4-test';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-offline-test-key';
    delete process.env.LLM_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.META_API_KEY;
    delete process.env.MODEL_API_KEY;
    process.env.EUROPEPMC_API_URL = `${mockUrl}/europepmc`;

    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s === 'https://api.anthropic.com/v1/messages') {
        const hdrs = init.headers || {};
        calls.push({ url: s, apiKey: hdrs['x-api-key'], version: hdrs['anthropic-version'], body: JSON.parse(init.body || '{}') });
        if (calls.length === 1) {
          return new Response(JSON.stringify({ content: [{ type: 'text', text: 'direct reply' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const body = JSON.parse(init.body || '{}');
        const text = /query|keywords|English/i.test(body.system || '')
          ? 'metformin insulin resistance'
          : 'أظهر المصدر [Metformin Study](https://europepmc.org/article/MED/12345678) أثرًا واضحًا.';
        return new Response(JSON.stringify({ content: [{ type: 'text', text }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(url, init);
    };

    const direct = await callAnthropicText({
      apiKey: 'sk-ant-offline-test-key',
      model: 'claude-sonnet-4-test',
      systemPrompt: 'sys',
      userPrompt: 'usr',
    });
    assert.equal(direct, 'direct reply');
    assert.equal(calls[0].apiKey, 'sk-ant-offline-test-key');
    assert.equal(calls[0].version, '2023-06-01');
    assert.equal(calls[0].body.model, 'claude-sonnet-4-test');

    const agentRes = await runHybridAgent({
      question: 'ما أثر الميتفورمين؟',
      options: { serverIds: ['europepmc'] },
    });
    assert.equal(agentRes.provider, 'anthropic');
    assert.equal(agentRes.model, 'claude-sonnet-4-test');
    assert.ok(calls.length >= 2);
    assert.ok(calls.every((c) => c.apiKey === 'sk-ant-offline-test-key' && c.version === '2023-06-01'));
  } finally {
    globalThis.fetch = origFetch;
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('security: isAllowedLocalSidecarUrl rejects credentials, paths, query, hash, and non-loopback hosts', () => {
  assert.equal(isAllowedLocalSidecarUrl('http://127.0.0.1:8787'), true);
  assert.equal(isAllowedLocalSidecarUrl('http://localhost:8787/'), true);
  assert.equal(isAllowedLocalSidecarUrl('https://127.0.0.1:8787'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://user:pass@127.0.0.1:8787'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://user@127.0.0.1:8787'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://127.0.0.1:8787/api'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://127.0.0.1:8787/?x=1'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://127.0.0.1:8787/#frag'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://169.254.169.254:80'), false);
  assert.equal(isAllowedLocalSidecarUrl('http://example.com:8787'), false);
  assert.equal(isAllowedLocalSidecarUrl('not-a-url'), false);
});

test('security: ALLOWED_QURAN_MCP_TOOLS strictly blocks write tools', async () => {
  assert.deepEqual([...ALLOWED_QURAN_MCP_TOOLS].sort(), ['fetch_quran', 'fetch_tafsir', 'search_quran', 'search_tafsir']);
  for (const writeTool of ['create_note', 'delete_bookmark', 'update_settings', 'execute_sql']) {
    await assert.rejects(
      () => callQuranMcpTool(writeTool, {}),
      (err) => err?.status === 403
    );
  }
});

test('cache: createRateLimiter bounds maxKeys and triggers 429 on /api/health flood', async () => {
  const rl = createRateLimiter({ maxKeys: 3 });
  assert.equal(rl.check('k1', 1), true);
  assert.equal(rl.check('k1', 1), false);
  assert.equal(rl.check('k2', 1), true);
  assert.equal(rl.check('k3', 1), true);
  // Adding k4 evicts oldest entry (k1) so maxKeys stays bounded at 3
  assert.equal(rl.check('k4', 1), true);
  assert.equal(rl.check('k1', 1), true, 'oldest key should have been evicted once maxKeys exceeded');

  const statuses = [];
  for (let i = 0; i < 125; i++) {
    const r = await request(appNoKeysPort, '/api/health');
    statuses.push(r.status);
    if (r.status === 429) break;
  }
  assert.ok(statuses.includes(429), `expected HTTP 429 after exceeding /api/health limit, got ${statuses.length} responses`);
});

test('security: TRUST_PROXY + TRUST_PROXY_HOPS uses right-most untrusted X-Forwarded-For IP', async () => {
  const proxyPort = await startServer({
    TRUST_PROXY: 'true',
    TRUST_PROXY_HOPS: '2',
  });
  // Exhaust ocr-page rate limit (15/min) for 203.0.113.10 via right-most untrusted hop (hops=2)
  let saw429 = false;
  for (let i = 0; i < 17; i++) {
    const r = await request(proxyPort, '/api/ocr-page', {
      headers: { 'X-Forwarded-For': `198.51.100.${i}, 203.0.113.10, 10.0.0.1` },
      body: { identifier: 'bad id!', page: 0 },
    });
    if (r.status === 429) {
      saw429 = true;
      break;
    }
  }
  assert.equal(saw429, true, 'same right-most untrusted hop IP must share the rate-limit bucket despite spoofed left-most IP');

  // A different untrusted hop IP (203.0.113.20) must NOT be blocked
  const otherClient = await request(proxyPort, '/api/ocr-page', {
    headers: { 'X-Forwarded-For': '198.51.100.1, 203.0.113.20, 10.0.0.1' },
    body: { identifier: 'bad id!', page: 0 },
  });
  assert.equal(otherClient.status, 400);
});

test('security: ALLOWED_ORIGINS CORS preflight and DNS-rebinding Host rejection', async () => {
  const allowedOrigin = 'https://app.hikamh.example';
  const corsPort = await startServer({
    ALLOWED_ORIGINS: allowedOrigin,
    TRUST_PROXY: 'false',
  });

  const preflight = await request(corsPort, '/api/servers', {
    method: 'OPTIONS',
    headers: { Origin: allowedOrigin },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], allowedOrigin);
  assert.match(preflight.headers['access-control-allow-methods'] || '', /OPTIONS/);

  const disallowedCors = await request(corsPort, '/api/servers', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(disallowedCors.status, 403);

  const allowedReq = await request(corsPort, '/api/servers', {
    headers: { Origin: allowedOrigin },
  });
  assert.equal(allowedReq.status, 200);
  assert.equal(allowedReq.headers['access-control-allow-origin'], allowedOrigin);

  const rebindPost = await request(corsPort, '/api/mcp', {
    headers: { Host: 'evil-rebind.attacker.example' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(rebindPost.status, 403);
});

test('http-utils: fetchTextWithAllowedHosts truncates maxBytes, strips cross-origin secrets, and returns 304', async () => {
  const origFetch = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, init = {}) => {
      seen.push({ url: String(url), headers: init.headers || {} });
      const u = new URL(String(url));
      if (u.pathname === '/big') {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('0123456789'));
            controller.enqueue(encoder.encode('ABCDEFGHIJ'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (u.pathname === '/redir') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://b.allowed.example/final?api_key=secret-qp&keep=1' },
        });
      }
      if (u.pathname === '/final') {
        return new Response('final-ok', { status: 200 });
      }
      if (u.pathname === '/not-mod') {
        return new Response(null, { status: 304 });
      }
      return new Response('nope', { status: 404 });
    };

    const allowed = (u) => {
      const parsed = new URL(u);
      return parsed.hostname === 'a.allowed.example' || parsed.hostname === 'b.allowed.example';
    };

    const truncated = await fetchTextWithAllowedHosts('https://a.allowed.example/big', allowed, {}, { maxBytes: 12 });
    assert.equal(truncated.truncated, true);
    assert.equal(truncated.text, '0123456789AB');

    const redir = await fetchTextWithAllowedHosts(
      'https://a.allowed.example/redir',
      allowed,
      { headers: { Authorization: 'Bearer topsecret', 'X-Api-Key': 'k1', Cookie: 'sid=1', 'X-Safe': 'ok' } },
      {}
    );
    assert.equal(redir.text, 'final-ok');
    const finalCall = seen.find((c) => c.url.includes('b.allowed.example/final'));
    assert.ok(finalCall);
    assert.equal(finalCall.url.includes('api_key='), false, 'cross-origin redirect must strip api_key query param');
    assert.equal(finalCall.url.includes('keep=1'), true);
    const lowerKeys = Object.keys(finalCall.headers).map((k) => k.toLowerCase());
    assert.equal(lowerKeys.includes('authorization'), false);
    assert.equal(lowerKeys.includes('x-api-key'), false);
    assert.equal(lowerKeys.includes('cookie'), false);
    assert.equal(finalCall.headers['X-Safe'], 'ok');

    const notMod = await fetchTextWithAllowedHosts('https://a.allowed.example/not-mod', allowed, {}, {});
    assert.equal(notMod.status, 304);
    assert.equal(notMod.text, '');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('http-utils: stripHtmlAndXml, decodeHtmlEntities, extractXmlTagText/Blocks, detectTextLanguage, sanitizeErrorText', () => {
  const html = '<style>.x{color:red}</style><script>alert(1)</script><p>Result: p < 0.05 and HR > 1.8 &le; 2.0 &plusmn; 0.1 &hellip; &ldquo;ok&rdquo;</p>';
  const stripped = stripHtmlAndXml(html);
  assert.doesNotMatch(stripped, /alert|color:red/);
  assert.match(stripped, /p < 0\.05 and HR > 1\.8/);
  assert.match(stripped, /≤ 2\.0 ± 0\.1 … “ok”/);

  assert.equal(decodeHtmlEntities('&le; &ge; &plusmn; &hellip; &ldquo;A&rdquo;'), '≤ ≥ ± … “A”');

  const xml = '<root><item id="self"/><item><name>First</name></item><item><name>Second</name></item></root>';
  assert.equal(extractXmlTagText('<a/><title>Real Title</title>', 'title'), 'Real Title');
  const blocks = extractXmlBlocks(xml, 'item');
  assert.equal(blocks.length, 2);
  assert.equal(extractXmlTagText(blocks[0], 'name'), 'First');
  assert.equal(extractXmlTagText(blocks[1], 'name'), 'Second');

  assert.equal(detectTextLanguage('این یک متن فارسی درباره پزشکی است'), 'fa');
  assert.equal(detectTextLanguage('هذا نص عربي في أصول الفقه'), 'ar');
  assert.equal(detectTextLanguage('English scholarly abstract'), 'en');

  const rawSecret = 's3cr3t/val+with=chars';
  assert.doesNotMatch(sanitizeErrorText('https://x.example/?key=mySuperSecret123&a=1'), /mySuperSecret123/);
  assert.doesNotMatch(sanitizeErrorText('bad AIzaSyA1234567890abcdefghijklmno key'), /AIzaSyA/);
  assert.doesNotMatch(sanitizeErrorText('x-api-key: topSecretHeader999'), /topSecretHeader999/);
  assert.doesNotMatch(sanitizeErrorText(`failed url=${encodeURIComponent(rawSecret)}`, rawSecret), /s3cr3t%2Fval/i);
});

test('ocr: vocalized Arabic scoreOcrReadability scores high instead of 0.0', () => {
  const vocalized = 'إِنَّ الْحَمْدَ لِلَّهِ نَحْمَدُهُ وَنَسْتَعِينُهُ وَنَسْتَغْفِرُهُ وَنَعُوذُ بِاللَّهِ مِنْ شُرُورِ أَنْفُسِنَا وَمِنْ سَيِّئَاتِ أَعْمَالِنَا فِي كُلِّ كِتَابٍ وَمَصْدَرٍ عَرَبِيٍّ أَصِيلٍ.';
  const res = scoreOcrReadability(vocalized);
  assert.equal(res.level, 'high');
  assert.ok(res.score >= 0.7, `expected vocalized Arabic OCR score >= 0.7, got ${res.score}`);
});

test('internet_archive: search escapes Lucene metacharacters and standalone boolean operators', async () => {
  const origFetch = globalThis.fetch;
  let capturedQ = '';
  try {
    globalThis.fetch = async (url) => {
      const u = new URL(String(url));
      capturedQ = u.searchParams.get('q') || '';
      return new Response(JSON.stringify({ response: { numFound: 0, docs: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    await internetArchiveConnector.search({
      query: 'history (OR secret:field) AND NOT "bad"* [2020] +foo -bar ~2 ^3',
      lang: 'all',
    });
    const innerMatch = capturedQ.match(/^\(\(title:\(([^)]*)\)\s+OR\s+subject:\(([^)]*)\)\)\s+OR\s+\(([^)]*)\)\)\s+AND\s+mediatype:texts/);
    assert.ok(innerMatch, `unexpected IA query: ${capturedQ}`);
    const sanitized = innerMatch[1];
    assert.equal(innerMatch[2], sanitized);
    assert.equal(innerMatch[3], sanitized);
    assert.doesNotMatch(sanitized, /[()[\]{}'^~*?:\\/+!&]/);
    assert.doesNotMatch(sanitized, /\b(?:AND|OR|NOT)\b/);
    assert.match(sanitized, /"bad"/);
    assert.match(sanitized, /history/);
    assert.match(sanitized, /secret field/);
    assert.match(capturedQ, /AND NOT collection:cia-readingroom AND NOT collection:foia$/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('citations: verifier catches bare URLs, autolinks, reference definitions, and titled inline links', () => {
  const allowed = new Set(['https://shamela.ws/book/1/2']);
  const samples = [
    ['bare url', 'انظر https://evil.example/fake للتفاصيل.'],
    ['autolink', 'راجع <https://evil.example/auto> الآن.'],
    ['reference def', 'المصدر [1]\n[1]: https://evil.example/ref'],
    ['titled inline', 'انظر [مصدر](https://evil.example/titled "Title") هنا.'],
  ];
  for (const [label, text] of samples) {
    const v = verifyCitationsInText(text, allowed);
    assert.equal(v.allVerified, false, `${label} must fail verification`);
    assert.ok(v.unverified.some((u) => u.url.startsWith('https://evil.example/')), `${label} must flag evil.example`);
  }
  const okTitled = verifyCitationsInText('[كتاب](https://shamela.ws/book/1/2 "عنوان")', allowed);
  assert.equal(okTitled.allVerified, true);
  assert.equal(okTitled.verifiedCount, 1);
});

test('local OCR sidecar: /api/ocr-page rejects invalid page, non-image/SVG MIME, and maps sidecar 500 cleanly', async () => {
  const mockSidecar = createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://${host}`);
    if (u.pathname === '/health') {
      return sendJson(res, { ok: true, pipeline_version: '2', engines: { kraken: true } });
    }
    if (u.pathname === '/ocr') {
      for await (const _ of req) {}
      return sendJson(res, { error: 'internal stack trace sk-secret123456' }, 500);
    }
    return sendJson(res, { error: 'not found' }, 404);
  });
  mockSidecar.listen(0, host);
  await once(mockSidecar, 'listening');
  const sidecarUrl = `http://${host}:${mockSidecar.address().port}`;

  const mockIa = createServer((req, res) => {
    const u = new URL(req.url || '/', `http://${host}`);
    if (u.pathname === '/download/svg-scan/page/n0.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
    }
    if (u.pathname === '/download/html-scan/page/n0.jpg') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<html>not an image</html>');
    }
    if (u.pathname === '/download/boom-scan/page/n0.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    }
    res.writeHead(404);
    return res.end();
  });
  mockIa.listen(0, host);
  await once(mockIa, 'listening');
  const mockIaUrl = `http://${host}:${mockIa.address().port}`;

  try {
    const ocrPort = await startServer({
      APP_ACCESS_TOKEN: accessToken,
      OCR_SIDECAR_URL: sidecarUrl,
      INTERNET_ARCHIVE_API_URL: mockIaUrl,
    });

    for (const badPage of [null, '', false, 1.5, -1]) {
      const r = await request(ocrPort, '/api/ocr-page', {
        headers: accessHeaders,
        body: { identifier: 'boom-scan', page: badPage, lang: 'ar' },
      });
      assert.equal(r.status, 400, `invalid page ${JSON.stringify(badPage)} must return 400`);
    }

    for (const id of ['svg-scan', 'html-scan']) {
      const r = await request(ocrPort, '/api/ocr-page', {
        headers: accessHeaders,
        body: { identifier: id, page: 0, lang: 'ar' },
      });
      assert.equal(r.status, 502, `non-raster MIME for ${id} must be rejected`);
      assert.match(JSON.parse(r.body).error, /ليست صورة نقطية/);
    }

    const fail = await request(ocrPort, '/api/ocr-page', {
      headers: accessHeaders,
      body: { identifier: 'boom-scan', page: 0, lang: 'ar' },
    });
    assert.equal(fail.status, 500);
    assert.match(JSON.parse(fail.body).error, /تعذّرت معالجة OCR محليًا/);
    assert.doesNotMatch(fail.body, /stack trace|sk-secret/i);
  } finally {
    mockSidecar.close();
    mockSidecar.closeAllConnections();
    mockIa.close();
    mockIa.closeAllConnections();
  }
});

test('config: applyEnvLines handles BOM, export, quotes, inline comments, prototype keys, empty duplicate, and PORT NaN guard', () => {
  const target = {};
  const raw = [
    '\uFEFFexport FOO="hello world" # trailing comment',
    "BAR='single # preserved'",
    'INLINE=value # inline comment stripped',
    'KEEP=nonempty',
    'KEEP=',
    '__proto__=polluted',
    'constructor=polluted',
    'prototype=polluted',
  ].join('\n');
  applyEnvLines(raw, target);
  assert.equal(target.FOO, 'hello world');
  assert.equal(target.BAR, 'single # preserved');
  assert.equal(target.INLINE, 'value');
  assert.equal(target.KEEP, 'nonempty');
  assert.equal(Object.prototype.hasOwnProperty.call(target, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(target, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(target, 'prototype'), false);

  const prevPort = process.env.PORT;
  try {
    process.env.PORT = 'not-a-number';
    assert.equal(getServerConfig().PORT, 3080);
    process.env.PORT = '99999';
    assert.equal(getServerConfig().PORT, 3080);
    process.env.PORT = '0';
    assert.equal(getServerConfig().PORT, 0);
  } finally {
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
  }
});

test('IA Layer 1: gibberish cover lines are filtered, \\f leaf pages are tracked, and mixed query filters by book language', async () => {
  const coverNoise1 = '=. eee iat ee Tem Fos iss >. oe S ; Le';
  const coverNoise2 = "fc x \\X a aa A ‘S Wi, a";
  assert.equal(scoreOcrReadability(coverNoise1).level, 'low');
  assert.equal(scoreOcrReadability(coverNoise2).level, 'low');
  assert.equal(
    scoreOcrReadability('The human skeletal system provides structural support and protects vital internal organs in vertebrates.').level,
    'high'
  );
  assert.equal(
    scoreOcrReadability('بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ الرَّحْمَٰنِ الرَّحِيمِ').level,
    'high'
  );

  // DjVuTXT with form-feed leaf breaks: cover on leaf 0, TOC on leaf 1, real body match on leaf 2
  const rawDjvu = [
    `HUMAN ANATOMY\n${coverNoise1}\n${coverNoise2}`,
    'Copyright 1982\nAll rights reserved by the publisher.',
    'The human skeletal system provides structural support and works closely with skeletal muscles and joints to produce coordinated movement across the entire body.',
  ].join('\f');

  const extracted = extractInternetArchiveOcrWithPage(rawDjvu, { query: 'skeletal muscles movement', maxChars: 1200 });
  assert.equal(extracted.matchedPage, 2);
  assert.doesNotMatch(extracted.text, /Tem Fos iss|Wi, a/);
  assert.match(extracted.text, /skeletal system/);

  // Language-aware filtering on inside.php + metadata.firstMatchedPage on _djvu.txt fallback
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const seenInsideQueries = [];
  const base = 'https://local.test/ia-l1';
  const prevIa = process.env.INTERNET_ARCHIVE_API_URL;
  const prevInside = process.env.INTERNET_ARCHIVE_INSIDE_URL;
  const prevDl = process.env.INTERNET_ARCHIVE_DOWNLOAD_URL;
  try {
    process.env.INTERNET_ARCHIVE_API_URL = base;
    process.env.INTERNET_ARCHIVE_INSIDE_URL = base;
    process.env.INTERNET_ARCHIVE_DOWNLOAD_URL = base;

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/metadata/eng-anatomy-book')) {
        return new Response(JSON.stringify({
          d1: 'ia600100.us.archive.org',
          dir: '/1/items/eng-anatomy-book',
          metadata: { title: 'Human Anatomy', language: 'eng', ocr: 'Tesseract 5' },
          files: [{ name: 'eng-anatomy-book_hocr.html' }, { name: 'eng-anatomy-book_djvu.txt' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('/fulltext/inside.php')) {
        const u = new URL(s);
        seenInsideQueries.push(u.searchParams.get('q') || '');
        if (u.searchParams.get('item_id') === 'eng-anatomy-book') {
          return new Response('jsonp({"matches":[]})', { status: 200 });
        }
      }
      if (s.includes('/download/eng-anatomy-book/eng-anatomy-book_djvu.txt')) {
        return new Response(rawDjvu, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      return new Response('not found', { status: 404 });
    };

    const opened = await internetArchiveConnector.open({
      id: 'eng-anatomy-book',
      query: 'الهيكل العظمي skeletal muscles',
      cache: createLruCache(10),
    });
    assert.equal(seenInsideQueries.length, 1);
    assert.equal(seenInsideQueries[0], 'skeletal muscles');
    assert.equal(opened.record.metadata.firstMatchedPage, 2);
    assert.equal(opened.record.metadata.pageScanUrl, 'https://archive.org/details/eng-anatomy-book/page/n2/mode/1up');
    assert.doesNotMatch(opened.record.text, /Tem Fos iss|Wi, a/);
    assert.match(opened.record.text, /skeletal system/);
  } finally {
    globalThis.fetch = origFetch;
    if (prevIa === undefined) delete process.env.INTERNET_ARCHIVE_API_URL; else process.env.INTERNET_ARCHIVE_API_URL = prevIa;
    if (prevInside === undefined) delete process.env.INTERNET_ARCHIVE_INSIDE_URL; else process.env.INTERNET_ARCHIVE_INSIDE_URL = prevInside;
    if (prevDl === undefined) delete process.env.INTERNET_ARCHIVE_DOWNLOAD_URL; else process.env.INTERNET_ARCHIVE_DOWNLOAD_URL = prevDl;
  }
});

test('IA Layer 2: runHybridAgent performs bounded selective Auto-OCR, skips page 0, and degrades gracefully on failure', async () => {
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const savedKeys = [
    'LLM_PROVIDER', 'LLM_MODEL', 'LLM_BASE_URL', 'LLM_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'META_API_KEY', 'MODEL_API_KEY',
    'OCR_SIDECAR_URL', 'AUTO_OCR_MAX_PAGES', 'INTERNET_ARCHIVE_API_URL', 'INTERNET_ARCHIVE_INSIDE_URL', 'INTERNET_ARCHIVE_DOWNLOAD_URL',
  ];
  const saved = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));

  let sidecarOcrCalls = [];
  let sidecarShouldFail = false;
  let llmStep = 0;
  let capturedToolPayload = '';
  const mockSidecar = createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://${host}`);
    if (u.pathname === '/health') {
      return sendJson(res, { ok: true, pipeline_version: '2', device: 'cpu', engines: { kraken: true, rapidocr: true }, models: ['arabic_best.mlmodel'] });
    }
    if (u.pathname === '/ocr') {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      sidecarOcrCalls.push(u.pathname);
      if (sidecarShouldFail) return sendJson(res, { error: 'boom' }, 500);
      return sendJson(res, {
        text: 'The axial skeleton consists of the skull, vertebral column, and thoracic cage protecting vital organs.',
        rawText: 'The axial skeleton consists of the skull, vertebral column, and thoracic cage protecting vital organs.',
        engine: 'rapidocr_onnx',
        modelName: 'ppocr_onnx',
        script: 'latin',
        avgConfidence: 0.94,
        correctionsCount: 0,
        usedKenlm: false,
      });
    }
    return sendJson(res, { error: 'not found' }, 404);
  });
  mockSidecar.listen(0, host);
  await once(mockSidecar, 'listening');
  const sidecarUrl = `http://${host}:${mockSidecar.address().port}`;
  const iaBase = 'https://local.test/ia-l2';

  try {
    process.env.LLM_PROVIDER = 'openai';
    process.env.LLM_MODEL = 'gpt-test';
    delete process.env.LLM_BASE_URL;
    process.env.OPENAI_API_KEY = 'sk-offline-auto-ocr-test';
    delete process.env.LLM_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.META_API_KEY;
    delete process.env.MODEL_API_KEY;
    process.env.OCR_SIDECAR_URL = sidecarUrl;
    process.env.AUTO_OCR_MAX_PAGES = '1';
    process.env.INTERNET_ARCHIVE_API_URL = iaBase;
    process.env.INTERNET_ARCHIVE_INSIDE_URL = iaBase;
    process.env.INTERNET_ARCHIVE_DOWNLOAD_URL = iaBase;

    const makeMockFetch = (failId = '') => async (url, init = {}) => {
      const s = String(url);
      if (s === 'https://api.openai.com/v1/chat/completions') {
        const body = JSON.parse(init.body || '{}');
        llmStep += 1;
        if (llmStep === 1) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'tc1', type: 'function', function: { name: 'academic_open', arguments: JSON.stringify({ server: 'internet_archive', id: failId || 'ia-low-p14' }) } },
                  { id: 'tc2', type: 'function', function: { name: 'academic_open', arguments: JSON.stringify({ server: 'internet_archive', id: 'ia-low-p0' }) } },
                  { id: 'tc3', type: 'function', function: { name: 'academic_open', arguments: JSON.stringify({ server: 'internet_archive', id: 'ia-low-p22' }) } },
                ],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        const toolMsgs = (body.messages || []).filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
        capturedToolPayload = toolMsgs;
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: `يوضح المصدر [Axial Skeleton](https://archive.org/details/${failId || 'ia-low-p14'}) تركيب الهيكل المحوري.`,
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('/metadata/ia-low-p14') || s.includes('/metadata/ia-low-p22') || s.includes('/metadata/ia-low-fail')) {
        const id = s.split('/metadata/')[1];
        return new Response(JSON.stringify({
          d1: 'ia600100.us.archive.org',
          dir: `/1/items/${id}`,
          metadata: { title: 'Axial Skeleton', language: 'eng' },
          files: [{ name: `${id}_hocr.html` }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('/metadata/ia-low-p0')) {
        return new Response(JSON.stringify({
          metadata: { title: 'Cover Only', language: 'eng' },
          files: [{ name: 'ia-low-p0_djvu.txt' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.includes('/fulltext/inside.php')) {
        const u = new URL(s);
        const pg = u.searchParams.get('item_id') === 'ia-low-p22' ? 22 : 14;
        const noisy = '=. eee iat ee Tem Fos iss >. oe S ; Le fc x \\X a aa A S Wi, a x # % @ ! ^ 9x8 7y6 5z4 3w2 1q0 a b c d e f g h i j k l m n o p q r';
        return new Response(JSON.stringify({ matches: [{ page: pg, text: noisy }] }), { status: 200 });
      }
      if (s.includes('/download/ia-low-p0/ia-low-p0_djvu.txt')) {
        return new Response('=. eee iat ee Tem Fos iss >. oe S ; Le fc x \\X a aa A S Wi, a x # % @ ! ^ 9x8 7y6 5z4 3w2 1q0 a b c d e f g h i j k l m n', { status: 200 });
      }
      if (s.includes('/download/ia-low-p14/page/n14.jpg') || s.includes('/download/ia-low-p22/page/n22.jpg') || s.includes('/download/ia-low-fail/page/n14.jpg')) {
        return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      return origFetch(url, init);
    };

    // Case 1: upgrades ia-low-p14 (page 14), skips blind page 0, stops at AUTO_OCR_MAX_PAGES=1
    globalThis.fetch = makeMockFetch();
    const res1 = await runHybridAgent({
      question: 'axial skeleton structure',
      options: { serverIds: ['internet_archive'] },
    });
    assert.equal(sidecarOcrCalls.length, 1);
    assert.match(capturedToolPayload, /axial skeleton consists of the skull/i);
    const upgraded = (res1.evidenceSources || []).find((e) => e.recordId === 'ia-low-p14');
    assert.ok(upgraded);
    assert.equal(upgraded.fullTextSource, 'ia_local_ocr');
    assert.equal(upgraded.contentDepth, 'full_text');
    assert.equal(upgraded.metadata.localOcrApplied, true);
    assert.equal(upgraded.metadata.localOcrPage, 14);
    assert.match(upgraded.text, /axial skeleton consists of the skull/i);

    // Case 2: sidecar 500 degrades gracefully without failing the research job
    sidecarShouldFail = true;
    sidecarOcrCalls = [];
    llmStep = 0;
    globalThis.fetch = makeMockFetch('ia-low-fail');
    const res2 = await runHybridAgent({
      question: 'axial skeleton structure',
      options: { serverIds: ['internet_archive'] },
    });
    assert.ok((res2.answer || res2.answerMarkdown || '').includes('Axial Skeleton'));
    const failedRec = (res2.evidenceSources || []).find((e) => e.recordId === 'ia-low-fail');
    assert.ok(failedRec);
    assert.notEqual(failedRec.fullTextSource, 'ia_local_ocr');
  } finally {
    globalThis.fetch = origFetch;
    mockSidecar.close();
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test('Phase A (T-02/T-05/T-06/T-12/T-10): CJK bleed guard, word-boundary citation labels, boilerplate filter, Shamela/Quran fidelity, OpenStax empty search', async () => {
  // T-02: CJK bleed sanitization preserves Markdown links, English terms, and quoted non-Arabic titles
  const bleedRes = detectAndSanitizeScriptBleed(
    'وصف المصدر هذا الاستبدال بأنه مرفوض أخلاقيًا مهما كان ممكنًا技术يًا. راجع [Science (1987)](https://archive.org/details/技术-ref) و(Artificial Intelligence) و«人工智能导论».',
    { targetLang: 'ar' }
  );
  assert.equal(bleedRes.hadBleed, true);
  assert.ok(bleedRes.scripts.includes('cjk'));
  assert.doesNotMatch(bleedRes.text, /ممكنًا技术يًا/);
  assert.match(bleedRes.text, /https:\/\/archive\.org\/details\/技术-ref/);
  assert.match(bleedRes.text, /\(Artificial Intelligence\)/);
  assert.match(bleedRes.text, /«人工智能导论»/);

  // T-05: Word-boundary citation label trimming never splits Arabic words or combining marks
  const longAr1 = 'الذكاء الاصطناعي واستخداماته في البحث والنشر الاكاديمي العربي المعاصر في الجامعات';
  const trimmed1 = trimLabelAtBoundary(longAr1, 56);
  assert.ok(trimmed1.endsWith('…'));
  assert.ok(trimmed1.length <= 56);
  assert.doesNotMatch(trimmed1, /\s[اأإآلو]…$/);
  assert.equal(trimLabelAtBoundary('عنوان قصير', 56), 'عنوان قصير');
  const vocalized = 'تَفْسِيرُ القُرْآنِ العَظِيمِ لِابْنِ كَثِيرٍ الدِّمَشْقِيِّ المُتَوَفَّى سَنَةَ سَبْعِمِائَةٍ';
  const trimmedVoc = trimLabelAtBoundary(vocalized, 40);
  assert.ok(trimmedVoc.endsWith('…'));
  assert.doesNotMatch(trimmedVoc.slice(0, -1), /^[\u064B-\u065F]/);

  // T-06: Order forms & garbled TOC stripped while preserving legitimate economics prose
  const noisyBlock = [
    'Programs of this type may outperform humans in certain tasks.',
    'Radical Statistics Health Group\n\nORDER FORM\n\nAlternative Press Center Baltimore, MD 21218\nSubscription rates: I enclose £10 postal order.',
    '2 ما هي المخاوف الأخلاقية المرتبطة ب 87 053]6؟\n3 كيف نستخدم الذكاء الاصطناعي......23',
    'In macroeconomics, an order of magnitude shift in labor productivity changes equilibrium wages.',
  ].join('\n\n');
  const cleanedBoiler = stripBoilerplateAndOrderForms(noisyBlock);
  assert.match(cleanedBoiler, /outperform humans/);
  assert.match(cleanedBoiler, /order of magnitude shift/);
  assert.doesNotMatch(cleanedBoiler, /ORDER FORM|Alternative Press Center|87 053\]6|\.\.\.\.\.\.23/);

  // T-12 (Shamela): "التاريخ الحديث" is NOT classified as hadith verification; mid-query words preserved; title/author kept
  const histPlan = classifyAndPlanQuery('التاريخ الحديث في الأندلس بالتفصيل');
  assert.notEqual(histPlan.intent, 'تخريج حديث');
  assert.ok(histPlan.keywords.some((k) => k.includes('التاريخ الحديث')));
  const hadithPlan = classifyAndPlanQuery('تخريج حديث إنما الأعمال بالنيات');
  assert.equal(hadithPlan.intent, 'تخريج حديث');
  const midWordPlan = classifyAndPlanQuery('أثر الوقف بين الفقهاء في الاقتصاد');
  assert.ok(midWordPlan.keywords.some((k) => k.includes('بين')), 'mid-query "بين" must not be stripped by LEADING_STOP_WORDS');
  const compactShamela = compactToolResultForLlm('shamela_open', {
    book_id: 1,
    page_id: 2,
    title: 'المغني',
    author: 'ابن قدامة',
    text: 'نص فقهي.',
    citation: { markdown: '[المغني](https://shamela.ws/book/1/2)' },
  });
  assert.match(compactShamela, /المغني/);
  assert.match(compactShamela, /ابن قدامة/);

  // T-12 (Quran MCP): tafsir must NEVER populate bodyText when fetch_quran fails; classical tafsirs prioritized
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const prevQuranUrl = process.env.QURAN_MCP_URL;
  const prevOpenStaxUrl = process.env.OPENSTAX_API_URL;
  try {
    process.env.QURAN_MCP_URL = 'https://local.test/quran-phase-a';
    process.env.OPENSTAX_API_URL = 'https://local.test/openstax-phase-a';
    globalThis.fetch = async (url, init = {}) => {
      const s = String(url);
      if (s === 'https://local.test/quran-phase-a') {
        const body = JSON.parse(init.body || '{}');
        const tool = body.params?.name;
        if (tool === 'fetch_quran') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { message: 'ayah unavailable' } }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          });
        }
        if (tool === 'fetch_tafsir') {
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  results: [
                    { edition: 'تفسير عام', text: 'شرح عام.' },
                    { edition: 'تفسير ابن كثير', text: 'قال ابن كثير في تفسير الآية.' },
                  ],
                }),
              }],
            },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      if (s.startsWith('https://local.test/openstax-phase-a/apps/cms/api/v2/pages/')) {
        return new Response(JSON.stringify({
          items: [{ slug: 'calculus-volume-1', title: 'Calculus Volume 1', rex_link: 'https://local.test/openstax-phase-a/books/calculus-volume-1/pages/1-introduction' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s === 'https://local.test/openstax-phase-a/books/calculus-volume-1/pages/1-introduction') {
        const html = '<script>window.__PRELOADED_STATE__ = {"content":{"book":{"title":"Calculus Volume 1","tree":{"contents":[{"slug":"1-1-limits","title":"Limits"}]}}}};</script><main><p>Intro to limits and derivatives in calculus.</p></main>';
        return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return origFetch(url, init);
    };

    const qOpen = await quranMcpConnector.open({ id: '2:153', cache: createLruCache(10) });
    assert.equal(qOpen.record.contentDepth, 'abstract_only');
    assert.equal(qOpen.record.metadata.ayahMissing, true);
    assert.doesNotMatch(qOpen.record.text, /قال ابن كثير/);
    assert.match(qOpen.record.footnotes, /^\[تفسير ابن كثير\]/);

    // T-10 (OpenStax): 0-match search returns [] (no random catalog.slice(0,2)); 0-match open returns metadata_only
    const osEmpty = await openstaxConnector.search({ query: 'medieval ottoman jurisprudence', cache: createLruCache(10) });
    assert.equal(osEmpty.items.length, 0);
    assert.equal(osEmpty.totalHits, 0);
    const osNoChap = await openstaxConnector.open({ id: 'calculus-volume-1', query: 'ottoman poetry', cache: createLruCache(10) });
    assert.equal(osNoChap.record.contentDepth, 'metadata_only');
    assert.equal(osNoChap.record.metadata.noMatchingChapter, true);
  } finally {
    globalThis.fetch = origFetch;
    if (prevQuranUrl === undefined) delete process.env.QURAN_MCP_URL; else process.env.QURAN_MCP_URL = prevQuranUrl;
    if (prevOpenStaxUrl === undefined) delete process.env.OPENSTAX_API_URL; else process.env.OPENSTAX_API_URL = prevOpenStaxUrl;
  }
});

test('Phase B+C (T-01/T-03/T-04/T-07/T-08/T-09/T-10/T-11): IA authority ranking & CIA exclusion, openFDA boxed warnings, JATS tables, arXiv OR fallback & C++, evidence hierarchy, ISCED hubs, cited-vs-uncited split', async () => {
  // T-01: makeEvidenceItem defaults to search_hit + sourceTier; verifyCitationsInText flags unopened_search_hit
  const rawHit = { id: 'x:1', citation: { url: 'https://arxiv.org/abs/2401.00001' } };
  const ver = verifyCitationsInText(
    '[Paper](https://arxiv.org/abs/2401.00001)',
    new Set(['https://arxiv.org/abs/2401.00001']),
    [/^https:\/\/arxiv\.org\/abs\//],
    { openedUrlsSet: new Set() }
  );
  assert.equal(ver.allVerified, true);
  assert.equal(ver.warnings?.[0]?.reason, 'unopened_search_hit');
  assert.ok(rawHit.id);

  // T-07: JATS table-wrap and disp-formula preserved
  const jatsWithTable = `
    <article><front><article-meta><title-group><article-title>Clinical Trial</article-title></title-group></article-meta></front>
    <body><sec><title>Results</title><p>Primary outcome improved significantly (p &lt; 0.01).</p>
    <table-wrap><label>Table 1</label><caption>Endpoint Comparison</caption><table><tr><th>Arm</th><th>Rate</th></tr><tr><td>Drug</td><td>42%</td></tr></table></table-wrap>
    <disp-formula><label>(1)</label><tex-math>E = mc^2</tex-math></disp-formula>
    </sec></body></article>
  `;
  const parsedJats = extractJatsFullText(jatsWithTable);
  assert.match(parsedJats.text, /Table 1: Endpoint Comparison/);
  assert.match(parsedJats.text, /\| Arm \| Rate \|/);
  assert.match(parsedJats.text, /\| Drug \| 42% \|/);
  assert.match(parsedJats.text, /Formula \(1\): E = mc\^2/);

  // T-11: ISCED hubs taxonomy coverage & defaults
  assert.ok(!getSpecializationById('hub-sharia').defaultServerIds.includes('internet_archive'));
  assert.ok(getSpecializationById('hub-chemistry-bio-earth').defaultServerIds.includes('usgs'));
  assert.match(getSpecializationById('hub-computing').domainFilters.arxivCategory, /stat\.ML/);
  assert.match(getSpecializationById('hub-engineering-energy').domainFilters.arxivCategory, /eess\.\*/);

  // T-03/T-04 (IA), T-07 (openFDA), T-08 (arXiv C++ / OR fallback / totalResults), T-09 (INN->USAN), T-10 (Europe PMC hierarchy)
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const prevIa = process.env.INTERNET_ARCHIVE_API_URL;
  const prevFda = process.env.OPENFDA_API_URL;
  const prevArxiv = process.env.ARXIV_API_URL;
  const prevEpmc = process.env.EUROPEPMC_API_URL;
  const seenIaQueries = [];
  const seenArxivQueries = [];
  const seenFdaUrls = [];
  try {
    process.env.INTERNET_ARCHIVE_API_URL = 'https://local.test/ia-bc';
    process.env.OPENFDA_API_URL = 'https://local.test/fda-bc';
    process.env.ARXIV_API_URL = 'https://local.test/arxiv-bc';
    process.env.EUROPEPMC_API_URL = 'https://local.test/epmc-bc';

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.startsWith('https://local.test/ia-bc/advancedsearch.php')) {
        const u = new URL(s);
        seenIaQueries.push(u.searchParams.get('q') || '');
        return new Response(JSON.stringify({
          response: {
            numFound: 2,
            docs: [
              { identifier: 'ai-slop-2026', title: 'Wearier Canon AI Essay', year: '2026', addeddate: new Date().toISOString(), downloads: 3, ocr: '', description: 'artificial intelligence random upload' },
              { identifier: 'classic-ai-book', title: 'Artificial Intelligence Foundations', year: '1995', publisher: 'MIT Press', collection: ['university_press'], downloads: 4500, ocr: 'ABBYY FineReader 8.0', subject: 'artificial intelligence' },
            ],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.startsWith('https://local.test/fda-bc/drug/label.json')) {
        seenFdaUrls.push(s);
        if (s.includes('paracetamol')) return new Response('{}', { status: 404 });
        return new Response(JSON.stringify({
          meta: { results: { total: 1 } },
          results: [{
            set_id: 'abc12345-1234-1234-1234-1234567890ab',
            openfda: { brand_name: ['Tylenol'], generic_name: ['Acetaminophen'] },
            boxed_warning: ['SEVERE LIVER INJURY WARNING'],
            contraindications: ['Hepatic failure'],
            dosage_and_administration: ['500 mg every 6 hours'],
            indications_and_usage: ['Pain relief and fever'],
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (s.startsWith('https://local.test/arxiv-bc')) {
        const u = new URL(s);
        const sq = u.searchParams.get('search_query') || '';
        seenArxivQueries.push(sq);
        if (sq.includes(' AND ')) {
          return new Response('<feed><opensearch:totalResults>0</opensearch:totalResults></feed>', { status: 200 });
        }
        return new Response('<feed><opensearch:totalResults>42</opensearch:totalResults><entry><id>http://arxiv.org/abs/2401.12345v1</id><title>C++ A* Pathfinding</title><summary>Fast search.</summary><published>2024-01-01</published></entry></feed>', { status: 200 });
      }
      if (s.startsWith('https://local.test/epmc-bc/search')) {
        return new Response(JSON.stringify({
          hitCount: 2,
          resultList: {
            result: [
              { id: '1', source: 'PPR', title: 'Draft Preprint', citedByCount: 500, pubYear: '2025', pubTypeList: { pubType: ['preprint'] } },
              { id: '2', source: 'MED', title: 'Systematic Review Trial', citedByCount: 40, pubYear: '2024', pubTypeList: { pubType: ['Systematic Review'] } },
            ],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(url);
    };

    const iaRes = await internetArchiveConnector.search({ query: 'artificial intelligence', lang: 'en', cache: createLruCache(10) });
    assert.match(seenIaQueries[0], /NOT collection:cia-readingroom/);
    assert.match(seenIaQueries[0], /title:/);
    assert.equal(iaRes.items[0].recordId, 'classic-ai-book');
    assert.equal(iaRes.items[0].sourceTier, 'archival');
    assert.equal(iaRes.items[0].sourceType, 'search_hit');
    assert.equal(iaRes.items[1].sourceTier, 'unvetted_upload');

    const fdaRes = await openfdaConnector.search({ query: 'paracetamol', cache: createLruCache(10) });
    assert.equal(fdaRes.items.length, 1);
    assert.ok(seenFdaUrls.some((u) => u.includes('acetaminophen')));
    assert.match(fdaRes.items[0].text, /BOXED WARNING: SEVERE LIVER INJURY/);
    assert.match(fdaRes.items[0].text, /Contraindications:/);
    assert.match(fdaRes.items[0].text, /Dosage:/);

    const arxRes = await arxivConnector.search({ query: 'C++ A* pathfinding', cache: createLruCache(10) });
    assert.match(seenArxivQueries[0], /all:"C\+\+"/);
    assert.match(seenArxivQueries[0], /all:"A\*"/);
    assert.ok(seenArxivQueries.some((q) => q.includes(' OR ')));
    assert.equal(arxRes.totalHits, 42);
    assert.equal(arxRes.items.length, 1);

    const epmcRes = await europepmcConnector.search({ query: 'metformin', cache: createLruCache(10) });
    assert.equal(epmcRes.items[0].recordId, 'MED:2');
    assert.equal(epmcRes.items[0].identifiers.evidenceLevel, 'systematic_review');
    assert.equal(epmcRes.items[1].sourceTier, 'preprint');
  } finally {
    globalThis.fetch = origFetch;
    if (prevIa === undefined) delete process.env.INTERNET_ARCHIVE_API_URL; else process.env.INTERNET_ARCHIVE_API_URL = prevIa;
    if (prevFda === undefined) delete process.env.OPENFDA_API_URL; else process.env.OPENFDA_API_URL = prevFda;
    if (prevArxiv === undefined) delete process.env.ARXIV_API_URL; else process.env.ARXIV_API_URL = prevArxiv;
    if (prevEpmc === undefined) delete process.env.EUROPEPMC_API_URL; else process.env.EUROPEPMC_API_URL = prevEpmc;
  }
});

test('trailing-slash canonicalization: verifyCitationsInText matches single non-root trailing slash and preserves strict guards', () => {
  assert.equal(normalizeUrlForMatch('https://example.org/foo/'), 'https://example.org/foo');
  assert.equal(normalizeUrlForMatch('https://example.org/foo/?a=1#h'), 'https://example.org/foo?a=1#h');
  assert.equal(normalizeUrlForMatch('https://example.org/'), 'https://example.org/');
  assert.equal(normalizeUrlForMatch('https://example.org/foo//'), 'https://example.org/foo/');

  const allow = [/^https:\/\/example\.org\/[A-Za-z0-9/_-]+$/];
  // Tool returned without trailing slash; answer includes one
  const v1 = verifyCitationsInText(
    'انظر [مقالة](https://example.org/item/123/) وهنا [مرفوض](https://evil.example/item/123/) ومزدوج [خطأ](https://example.org/item/123//).',
    new Set(['https://example.org/item/123']),
    allow,
    { openedUrlsSet: new Set(['https://example.org/item/123']) },
  );
  assert.equal(v1.verifiedCount, 1);
  assert.equal(v1.unverifiedCount, 2);
  assert.equal(v1.warnings, undefined);

  // Tool returned with trailing slash; answer omits it
  const v2 = verifyCitationsInText(
    'انظر [مقالة](https://example.org/item/456).',
    new Set(['https://example.org/item/456/']),
    allow,
    { openedUrlsSet: new Set(['https://example.org/item/456/']) },
  );
  assert.equal(v2.allVerified, true);
  assert.equal(v2.verifiedCount, 1);
  assert.equal(v2.warnings, undefined);
});

test('client helpers: trailing-slash matching and shouldShowAnswerOriginalLangToggle', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const startIdx = js.indexOf('function encodeUrlParensClient(url)');
  const endIdx = js.indexOf('let toastTimer = null;');
  const selStart = js.indexOf('function matchEvidenceCitedUrls(turn');
  const selEnd = js.indexOf('function buildConversationMemoryPayload()');
  assert.ok(startIdx > 0 && endIdx > startIdx && selStart > 0 && selEnd > selStart);

  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const isUrlAllowedByServer = (u) => /^https:\/\/europepmc\.org\/article\/MED\/\d+$/.test(u);
  const ctx = runInNewContext(
    `${js.slice(startIdx, endIdx)}\n${js.slice(selStart, selEnd)}\n({ renderSafeMarkdown, matchEvidenceCitedUrls, isEvidenceItemCited, shouldShowAnswerOriginalLangToggle })`,
    { escapeHtml, isUrlAllowedByServer },
  );

  const evUrl = 'https://europepmc.org/article/MED/12345';
  const ev = { serverId: 'europepmc', recordId: 'MED:12345', citation: { url: evUrl } };
  const htmlOut = ctx.renderSafeMarkdown(
    'راجع [الدراسة](https://europepmc.org/article/MED/12345/).',
    new Set([evUrl]),
    new Map([[evUrl, ev]]),
  );
  assert.match(htmlOut, /class="cite-link"/);
  assert.doesNotMatch(htmlOut, /unverified/);
  assert.match(htmlOut, /data-ext-url="https:\/\/europepmc\.org\/article\/MED\/12345"/);

  const matchCtx = ctx.matchEvidenceCitedUrls({ answer: 'راجع [الدراسة](https://europepmc.org/article/MED/12345/).' });
  assert.equal(ctx.isEvidenceItemCited(ev, matchCtx), true);

  assert.equal(
    ctx.shouldShowAnswerOriginalLangToggle({ primarySourceLang: 'ar', evidenceSources: [{ lang: 'ar' }, { lang: 'en' }] }),
    false,
  );
  assert.equal(
    ctx.shouldShowAnswerOriginalLangToggle({ primarySourceLang: 'en', evidenceSources: [{ lang: 'en' }] }),
    true,
  );
  assert.equal(
    ctx.shouldShowAnswerOriginalLangToggle({ primarySourceLang: 'ar', originalLangAnswer: 'Cached', evidenceSources: [{ lang: 'ar' }] }),
    true,
  );
  assert.equal(
    ctx.shouldShowAnswerOriginalLangToggle({ evidenceSources: [{ lang: 'en' }] }),
    true,
  );
});

test('arXiv pacing: enforces 3000ms interval across search and open without hanging CI', async () => {
  assert.equal(ARXIV_MIN_INTERVAL_MS, 3_000);
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const prevArxiv = process.env.ARXIV_API_URL;
  const prevArxivHtml = process.env.ARXIV_HTML_URL;
  try {
    process.env.ARXIV_API_URL = 'https://arxiv-pace.example/api';
    process.env.ARXIV_HTML_URL = 'https://arxiv-pace.example/html';
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/html/')) return new Response('', { status: 404 });
      return new Response('<feed><opensearch:totalResults>1</opensearch:totalResults><entry><id>http://arxiv.org/abs/2401.00001v1</id><title>Pace Test</title><summary>Summary.</summary><published>2024-01-01</published></entry></feed>', { status: 200 });
    };

    const cache = createLruCache(10);
    await arxivConnector.search({ query: 'quantum first', cache });
    const t0 = Date.now();
    await assert.rejects(
      () => arxivConnector.search({ query: 'quantum second', cache, signal: AbortSignal.timeout(250) }),
      (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.status === 504,
    );
    assert.ok(Date.now() - t0 < 1_500);

    await assert.rejects(
      () => arxivConnector.open({ id: '2401.00001v1', cache, signal: AbortSignal.timeout(250) }),
      (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError' || err?.status === 504,
    );
  } finally {
    globalThis.fetch = origFetch;
    if (prevArxiv === undefined) delete process.env.ARXIV_API_URL; else process.env.ARXIV_API_URL = prevArxiv;
    if (prevArxivHtml === undefined) delete process.env.ARXIV_HTML_URL; else process.env.ARXIV_HTML_URL = prevArxivHtml;
    resetConnectorResilience();
  }
});

test('SSRF DNS guard: blocks private/loopback/IPv6-mapped DNS answers on initial request and redirects', async () => {
  const privateIps = [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
  ];
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    globalThis.fetch = async (url) => {
      fetchCalls += 1;
      const s = String(url);
      if (s === 'https://pub.example/redir') {
        return new Response('', { status: 302, headers: { Location: 'https://rebind.example/secret' } });
      }
      return new Response('public ok', { status: 200 });
    };

    for (const ip of privateIps) {
      fetchCalls = 0;
      const resolver = async () => [{ address: ip, family: ip.includes(':') ? 6 : 4 }];
      await assert.rejects(
        () => fetchTextSafe('https://evil-dns.example/a', {}, { dnsLookup: resolver }),
        (err) => err.status === 403 && err.code === 'DISALLOWED_HOST',
      );
      await assert.rejects(
        () => fetchTextWithAllowedHosts('https://evil-dns.example/a', /^https:\/\/evil-dns\.example\//, {}, { dnsLookup: resolver }),
        (err) => err.status === 403 && err.code === 'DISALLOWED_HOST',
      );
      assert.equal(fetchCalls, 0, `fetch must not run when DNS resolves to ${ip}`);
    }

    // Redirect rebinding: initial host public, redirect target resolves to private IP
    fetchCalls = 0;
    const redirResolver = async (host) => (
      host === 'rebind.example' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]
    );
    await assert.rejects(
      () => fetchTextSafe('https://pub.example/redir', {}, { dnsLookup: redirResolver }),
      (err) => err.status === 403 && err.code === 'DISALLOWED_REDIRECT',
    );
    assert.equal(fetchCalls, 1);

    fetchCalls = 0;
    await assert.rejects(
      () => fetchTextWithAllowedHosts(
        'https://pub.example/redir',
        /^https:\/\/(?:pub|rebind)\.example\//,
        {},
        { dnsLookup: redirResolver },
      ),
      (err) => err.status === 403 && err.code === 'DISALLOWED_REDIRECT',
    );
    assert.equal(fetchCalls, 1);

    // Public DNS resolution succeeds
    const pubRes = await fetchTextSafe('https://pub.example/ok', {}, {
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.equal(pubRes.text, 'public ok');

    // Explicit loopback caller continues working
    const localRes = await fetchTextWithAllowedHosts(
      'http://127.0.0.1:8787/health',
      /^http:\/\/127\.0\.0\.1:8787\//,
      {},
      { dnsLookup: async () => { throw new Error('should not be called for literal loopback'); } },
    );
    assert.equal(localRes.text, 'public ok');

    // Direct helper check for literal hex-mapped IPv6
    await assert.rejects(
      () => assertResolvedHostIsPublic('::ffff:7f00:1'),
      (err) => err.status === 403 && err.code === 'DISALLOWED_HOST',
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('full-text & connector reliability fixes: export.arxiv.org default, arXiv HTML via DOI/OpenAIRE/HAL, Wikimedia full extract/redirects/Arabic poetry, and USGS BITS XML', async () => {
  // 1. arXiv API default must use export.arxiv.org over HTTPS (arxiv.org/api/query redirects to http://)
  assert.equal(ARXIV_API_DEFAULT_URL, 'https://export.arxiv.org/api/query');

  // 2. Arabic Wikisource .abyat-wrapper poetry and .poem blocks extract full verses
  const poemHtml = `
    <div class="wst-header">Header chrome</div>
    <p><b>تنبأ المتنبي فيكم عصرا</b></p>
    <div class="abyat-wrapper">
      <div class="abyat-sdr">تنبّأَ المتنبي فيكمُ عصرا</div>
      <div class="abyat-ajz">ولو رأى رأيكم في شعرِه كفَرا</div>
      <div class="abyat-sdr">مهْلاً فلا المتنبّي بالنبيّ ولا</div>
      <div class="abyat-ajz">أعدّوا أمثالهُ في شعرهِ السورا</div>
    </div>
    <div class="poem"><p>سطر أول من القصيدة<br />سطر ثانٍ من القصيدة</p></div>
  `;
  const extractedPoem = extractWikimediaParsedHtmlText(poemHtml);
  assert.match(extractedPoem, /تنبّأَ المتنبي فيكمُ عصرا — ولو رأى رأيكم في شعرِه كفَرا/);
  assert.match(extractedPoem, /مهْلاً فلا المتنبّي بالنبيّ ولا — أعدّوا أمثالهُ في شعرهِ السورا/);
  assert.match(extractedPoem, /سطر أول من القصيدة\n\nسطر ثانٍ من القصيدة/);
  assert.doesNotMatch(extractedPoem, /Header chrome/);

  // 3. NISO BITS book XML extraction (used by USGS Publication XML)
  const bitsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <book>
      <book-meta>
        <book-title-group><book-title>San Andreas Fault Data Report</book-title></book-title-group>
        <publisher><publisher-name>U.S. Geological Survey</publisher-name></publisher>
        <pub-date><year>2025</year></pub-date>
      </book-meta>
      <book-body>
        <book-part>
          <body>
            <sec>
              <title>Introduction</title>
              <p>${'This USGS report maps sheared melange and intact rock along the San Andreas fault system in northern California. '.repeat(4)}</p>
            </sec>
          </body>
        </book-part>
      </book-body>
    </book>`;
  const bitsParsed = extractJatsFullText(bitsXml);
  assert.equal(bitsParsed.title, 'San Andreas Fault Data Report');
  assert.equal(bitsParsed.year, '2025');
  assert.equal(bitsParsed.venue, 'U.S. Geological Survey');
  assert.match(bitsParsed.text, /## Introduction/);
  assert.match(bitsParsed.text, /San Andreas fault system/);

  // 4. End-to-end mocked connector checks: Wikimedia (no exchars, redirects=1), HAL/OpenAIRE arXiv HTML, USGS BITS XML
  resetConnectorResilience();
  const origFetch = globalThis.fetch;
  const localBase = 'https://local.test';
  const cache = createLruCache(100);
  const envBackup = {};
  const setEnv = (k, v) => { envBackup[k] = process.env[k]; process.env[k] = v; };
  setEnv('ARXIV_HTML_URL', `${localBase}/arxiv-html`);
  setEnv('OPENAIRE_API_URL', `${localBase}/openaire`);
  setEnv('HAL_API_URL', `${localBase}/hal`);
  setEnv('WIKIPEDIA_EN_API_URL', `${localBase}/enwiki`);
  setEnv('USGS_API_URL', `${localBase}/usgs/publication/`);
  setEnv('USGS_XML_URL', `${localBase}/usgs-xml`);

  const longArxivHtml = `<html><body><article><div class="ltx_abstract">Abstract: Scaled dot-product attention.</div>
    <h2 class="ltx_title">1 Introduction</h2>
    <p class="ltx_p">${'Self-attention computes pairwise token compatibility using query, key, and value projections across sequence positions. '.repeat(8)}</p>
  </article></body></html>`;
  const longWikiExtract = `Transformer architecture overview.\n\n## Architecture\n\n${'Multi-head self-attention allows the model to jointly attend to information from different representation subspaces. '.repeat(130)}`;
  const seenUrls = [];

  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      seenUrls.push(u);
      if (u === `${localBase}/arxiv-html/2410.08243`) {
        return new Response(longArxivHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      if (u.startsWith(`${localBase}/hal/search/`)) {
        return new Response(JSON.stringify({
          response: {
            numFound: 1,
            docs: [{
              docid: '999',
              halId_s: 'hal-04584517',
              title_s: ['Self-Attention Mechanism in Multimodal Context'],
              authFullName_s: ['Cyrile Delestre'],
              abstract_s: ['Short HAL abstract.'],
              uri_s: 'https://hal.science/hal-04584517v2',
              producedDateY_i: 2024,
              arxivId_s: '2410.08243',
            }],
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.startsWith(`${localBase}/openaire/graph/v2/researchProducts`)) {
        return new Response(JSON.stringify({
          header: { numFound: 1 },
          results: [{
            id: 'doi_dedup___::test-arxiv-1',
            mainTitle: 'Multimodal Self-Attention Study',
            descriptions: ['Short OpenAIRE abstract.'],
            publicationDate: '2024-10-10',
            pids: [
              { scheme: 'doi', value: '10.48550/arxiv.2410.08243' },
              { scheme: 'arXiv', value: '2410.08243' },
            ],
            authors: [{ fullName: 'Cyrile Delestre' }],
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.startsWith(`${localBase}/enwiki`)) {
        assert.doesNotMatch(u, /exchars=/, 'MediaWiki open() must not send exchars=10000 which clamps to 1200 chars');
        assert.match(u, /redirects=1/, 'MediaWiki open() must follow page redirects');
        return new Response(JSON.stringify({
          query: {
            pages: {
              61603971: {
                pageid: 61603971,
                title: 'Transformer (deep learning)',
                fullurl: 'https://en.wikipedia.org/wiki/Transformer_(deep_learning)',
                extract: longWikiExtract,
              },
            },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u === `${localBase}/usgs/publication/dr1233`) {
        return new Response(JSON.stringify({
          indexId: 'dr1233',
          title: 'San Andreas Fault Data Report',
          publicationYear: '2025',
          docAbstract: 'Short USGS abstract.',
          links: [
            { type: { text: 'Publication XML' }, url: `${localBase}/usgs-xml/dr1233.XML` },
            { type: { text: 'Publication XML' }, url: 'https://evil.example/payload.xml' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u === `${localBase}/usgs-xml/dr1233.XML`) {
        return new Response(bitsXml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
      }
      return new Response('Not found', { status: 404 });
    };

    // 4a. resolveFullTextByDoi resolves 10.48550/arXiv.* via arXiv HTML
    const doiResolved = await resolveFullTextByDoi('10.48550/arXiv.2410.08243', { cache });
    assert.equal(doiResolved.found, true);
    assert.equal(doiResolved.fullTextSource, 'arxiv_html');
    assert.match(doiResolved.text, /Self-attention computes pairwise token compatibility/);

    // 4b. HAL exposes arxivId_s (canOpenFull: true even without DOI) and opens full arXiv HTML
    const halSearch = await halConnector.search({ query: 'self-attention', limit: 2, cache });
    assert.equal(halSearch.items[0].canOpenFull, true);
    assert.equal(halSearch.items[0].identifiers.arxivId, '2410.08243');
    const halOpen = await halConnector.open({ id: 'hal-04584517', cache });
    assert.equal(halOpen.record.contentDepth, 'full_text');
    assert.equal(halOpen.record.fullTextSource, 'arxiv_html');

    // 4c. OpenAIRE extracts arXiv PID and opens full arXiv HTML
    const oaOpen = await openaireConnector.open({ id: 'doi_dedup___::test-arxiv-1', cache });
    assert.equal(oaOpen.record.contentDepth, 'full_text');
    assert.equal(oaOpen.record.fullTextSource, 'arxiv_html');

    // 4d. Wikipedia returns > 1200 chars (no exchars clamp) and follows redirected pageid
    const wikiOpen = await wikipediaConnector.open({ id: 'en:999999', query: 'multi-head self-attention', cache });
    assert.equal(wikiOpen.record.contentDepth, 'full_text');
    assert.ok(wikiOpen.record.text.length > 5_000, `expected >5000 chars from full extract, got ${wikiOpen.record.text.length}`);
    assert.ok(wikiOpen.record.text.length <= 12_005);
    assert.equal(wikiOpen.record.metadata.pageid, 61603971);

    // 4e. USGS opens Publication XML (BITS) full text while ignoring untrusted XML hosts
    const usgsOpen = await usgsConnector.open({ id: 'dr1233', cache });
    assert.equal(usgsOpen.record.contentDepth, 'full_text');
    assert.equal(usgsOpen.record.fullTextSource, 'usgs_bits_xml');
    assert.match(usgsOpen.record.text, /San Andreas fault system/);
    assert.ok(!seenUrls.some((u) => u.includes('evil.example')), 'must never fetch XML from untrusted host');
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
