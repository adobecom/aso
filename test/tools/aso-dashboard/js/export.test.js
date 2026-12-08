import { expect } from '@esm-bundle/chai';
import { readFile } from '@web/test-runner-commands';
import sinon from 'sinon';
import { createSheetData, parseAsoBlocks } from '../../../../tools/aso-dashboard/js/export-legacy-sheet.js';
import { buildProductExportArtifacts } from '../../../../tools/aso-dashboard/js/export.js';
import { createTestExcelJS } from '../helpers/test-exceljs.js';
import { buildPageHtml } from '../../../../tools/aso-dashboard/js/import-export/html.js';
import { parseWorkbook } from '../../../../tools/aso-dashboard/js/import-export/template.js';

describe('export parseAsoBlocks', () => {
  let listingHtml;
  const validBlockTypes = ['listing'];

  before(async () => {
    listingHtml = await readFile({ path: '../../../blocks/aso-app/mocks/apple.html' });
  });

  it('leaves placeholder tokens when no constants values are provided', () => {
    const blocks = parseAsoBlocks(listingHtml, validBlockTypes);
    expect(blocks['apple-listing'][0].Description).to.include('{{legal-terms}}');
  });

  it('merges constants into exported field text', () => {
    const blocks = parseAsoBlocks(listingHtml, validBlockTypes, { 'legal-terms': '[Optional access permissions]\nCamera: Scan pages' });
    const description = blocks['apple-listing'][0].Description;
    expect(description).to.include('[Optional access permissions]');
    expect(description).to.include('Camera: Scan pages');
    expect(description).to.not.include('{{legal-terms}}');
  });

  it('merges multiple placeholders and omits unmapped slugs', () => {
    const html = `
      <div class="aso-app listing apple">
        <div>
          <div><p>Description</p></div>
          <div><p>{{legal-terms}} {{privacy-note}}</p></div>
        </div>
      </div>
    `;
    const blocks = parseAsoBlocks(html, validBlockTypes, { 'legal-terms': 'LEGAL' });
    const description = blocks['apple-listing'][0].Description;
    expect(description).to.include('LEGAL');
    expect(description).to.not.include('{{legal-terms}}');
    expect(description).to.not.include('{{privacy-note}}');
  });
});

describe('export createSheetData', () => {
  it('adds aggregated Play blob only for google listing release notes', () => {
    const languages = ['en-us', 'fr-fr'];
    const sheetData = {
      blockType: 'listing',
      google: {
        listing: {
          'en-us': {
            Title: 'EN title',
            'Release Notes': 'EN release notes',
          },
          'fr-fr': {
            Title: 'FR title',
            'Release Notes': 'FR notes',
          },
        },
      },
      apple: {},
    };

    const rows = createSheetData(sheetData, languages, 'listing');
    expect(rows[0][0]).to.equal('Google');
    expect(rows[0]).to.have.lengthOf(4);
    expect(rows[1]).to.deep.equal(['Languages', 'Aggregated (Play paste)', 'en-us', 'fr-fr']);

    const releaseRow = rows.find((row) => row[0] === 'Release Notes');
    expect(releaseRow).to.exist;
    expect(releaseRow[1]).to.equal(
      '<en-US>\n\nEN release notes\n\n</en-US>\n\n'
      + '<fr-FR>\n\nFR notes\n\n</fr-FR>',
    );
    expect(releaseRow[2]).to.equal('EN release notes');
    expect(releaseRow[3]).to.equal('FR notes');

    const titleRow = rows.find((row) => row[0] === 'Title');
    expect(titleRow).to.exist;
    expect(titleRow[1]).to.equal('');
  });

  it('omits Aggregated (Play paste) column for non-listing block types', () => {
    const languages = ['en-us'];
    const sheetData = {
      blockType: 'promo',
      google: { promo: { 'en-us': { 'Release Notes': 'Should not aggregate' } } },
      apple: {},
    };

    const rows = createSheetData(sheetData, languages, 'promo');
    expect(rows[0]).to.have.lengthOf(2);
    expect(rows[1]).to.deep.equal(['Languages', 'en-us']);
    const releaseRow = rows.find((row) => row[0] === 'Release Notes');
    expect(releaseRow).to.exist;
    expect(releaseRow).to.deep.equal(['Release Notes', 'Should not aggregate']);
  });
});

describe('export buildProductExportArtifacts', () => {
  let schema;
  let sheetMap;
  let collectStub;
  let ExcelJS;

  beforeEach(async () => {
    schema = JSON.parse(await readFile({ path: '../mocks/block-schema.json' }));
    sheetMap = JSON.parse(await readFile({ path: '../mocks/sheet-to-block-map.json' }));
    ExcelJS = createTestExcelJS();
    collectStub = sinon.stub().resolves({
      cells: [{
        sheet: 'Metadata',
        device: 'apple',
        blockType: 'listing',
        fieldKey: 'name',
        fieldName: 'App Name',
        pageLeaf: 'metadata/app-name',
        rowRole: 'english-source',
        language: { name: 'German' },
        text: 'Export text',
        hasHtml: true,
      }],
      skipped: [{
        fieldName: 'Subtitle',
        fieldKey: 'subtitle',
        pagePath: '/missing/path',
        rowRole: 'english-source',
        language: 'German',
        reason: 'notFound',
      }],
      stats: {
        fieldRequests: 2,
        uniquePaths: 1,
        cells: 1,
        skipped: 1,
      },
    });
  });

  describe('required en-US Play release notes', () => {
    const english = { name: 'English', sourcePath: '/', localizedPath: '/en-us' };
    const german = { name: 'German', sourcePath: '/source/en-de', localizedPath: '/de-de' };
    const australian = { name: 'English - Australia', sourcePath: '/source/en-au', localizedPath: '/au' };
    const canadian = { name: 'English - Canada', sourcePath: '/source/en-ca', localizedPath: '/ca' };
    const basePath = '/products-redesign/adobe-express/google/2026/q1/may/store-updates';
    let pages;
    let fetchPage;

    beforeEach(() => {
      pages = new Map([
        [`/en-us${basePath}/whats-new`, 'US notes'],
        [`/de-de${basePath}/whats-new`, 'DE notes'],
        [`/au${basePath}/whats-new`, 'AU notes'],
        [`/ca${basePath}/whats-new`, 'CA notes'],
        [`${basePath}/whats-new`, 'Source notes must not be used'],
      ]);
      sinon.stub(window, 'fetch').rejects(new Error('Unexpected network request'));
      fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => ({
        html: pages.has(pagePath)
          ? buildPageHtml({ releaseNotes: pages.get(pagePath) }, schema, 'google', 'listing') : '',
        htmlFound: pages.has(pagePath),
        spacingSidecar: {},
      }));
    });

    function exportNotes(options = {}) {
      return buildProductExportArtifacts({
        org: 'test-org',
        repo: 'test-repo',
        token: 'token',
        schema,
        sheetMap,
        product: 'adobe-express',
        languages: [german],
        allLanguages: [english, german, australian, canadian],
        devices: ['google'],
        releasePeriod: { year: '2026', quarter: 'q1', month: 'may' },
        blockTypes: ['listing'],
        promoContexts: [],
        selection: { fieldsByDeviceBlock: { 'google:listing': ['releaseNotes'] } },
        fetchPage,
        ExcelJS,
        productsPath: 'products-redesign',
        storeType: 'store-updates',
        ...options,
      });
    }

    it('fetches unchecked English for the aggregate only, keeps it first, and maps AU/CA tags', async () => {
      const result = await exportNotes({ languages: [australian, canadian, german] });
      const record = result.payload.metadata.google[0];
      expect(record.playReleaseNotesBlob).to.equal(
        '<en-US>\n\nUS notes\n\n</en-US>\n\n'
          + '<en-AU>\n\nAU notes\n\n</en-AU>\n\n'
          + '<en-CA>\n\nCA notes\n\n</en-CA>\n\n'
          + '<de-DE>\n\nDE notes\n\n</de-DE>',
      );
      expect(record.playReleaseNotesBlob).not.to.include('Source notes');
      const parsed = await parseWorkbook(result.buffer, ExcelJS);
      expect(parsed.languageNames).to.deep.equal(['English - Australia', 'English - Canada', 'German']);
      expect(parsed.metadata.google[0].localized).not.to.have.property('English');
      const fetched = fetchPage.getCalls().map(({ args }) => args[2]);
      expect(fetched.filter((path) => path.startsWith('/en-us/'))).to.have.length(1);
      expect(fetched).not.to.include(`${basePath}/whats-new`);
    });

    it('includes selected English once without fetching it again', async () => {
      const result = await exportNotes({ languages: [german, english] });
      const aggregate = result.payload.metadata.google[0].playReleaseNotesBlob;
      expect(aggregate.startsWith('<en-US>')).to.be.true;
      expect(aggregate.match(/<en-US>/g)).to.have.length(1);
      expect(fetchPage.getCalls().filter(({ args }) => args[2] === `/en-us${basePath}/whats-new`))
        .to.have.length(1);
      expect(result.payload.languageNames).to.deep.equal(['German', 'English']);
    });

    ['missing', 'blank'].forEach((state) => {
      [false, true].forEach((englishSelected) => {
        it(`blocks ${state} regional en-US notes when English is ${englishSelected ? 'selected' : 'unchecked'}, without source fallback`, async () => {
          if (state === 'missing') pages.delete(`/en-us${basePath}/whats-new`);
          else pages.set(`/en-us${basePath}/whats-new`, '   ');
          let error;
          try {
            await exportNotes({ languages: englishSelected ? [english, german] : [german] });
          } catch (caught) {
            error = caught;
          }
          expect(error?.message).to.include('requires non-empty en-US regional release notes');
          expect(error.message).to.include(`/en-us${basePath}/whats-new`);
        });
      });
    });

    it('still produces the required English aggregate when selected locales have no notes', async () => {
      pages.delete(`/de-de${basePath}/whats-new`);
      const result = await exportNotes();
      expect(result.payload.metadata.google[0].playReleaseNotesBlob)
        .to.equal('<en-US>\n\nUS notes\n\n</en-US>');
      expect(result.payload.languageNames).to.deep.equal(['German']);
    });

    it('reports an en-US language missing from the translation configuration', async () => {
      let error;
      try {
        await exportNotes({ allLanguages: [german] });
      } catch (caught) {
        error = caught;
      }
      expect(error?.message).to.include('requires an en-US regional language');
    });

    it('uses the active translation config when no full language index was supplied', async () => {
      window.fetch.resolves(Response.json({
        config: { data: [{ key: 'source.language', value: 'English' }] },
        languages: {
          data: [english, german].map((language) => ({
            name: language.name,
            source: language.sourcePath,
            location: language.localizedPath,
          })),
        },
      }));
      const result = await exportNotes({
        allLanguages: undefined,
        configFile: 'translate-play-required-test.json',
      });
      expect(result.payload.metadata.google[0].playReleaseNotesBlob).to.include('<en-US>');
      expect(window.fetch.calledOnce).to.be.true;
      expect(window.fetch.firstCall.args[0]).to.include('/.da/translate-play-required-test.json');
    });

    it('does not require English for exports without Google release notes in scope', async () => {
      pages.delete(`/en-us${basePath}/whats-new`);
      await exportNotes({ selection: { fieldsByDeviceBlock: { 'google:listing': ['title'] } } });
      await exportNotes({ devices: ['apple'] });
      await exportNotes({ blockTypes: ['promo'] });
      await exportNotes({ selection: { fieldsByDeviceBlock: { 'google:listing': [] } } });
      expect(fetchPage.getCalls().some(({ args }) => args[2].startsWith('/en-us/'))).to.be.false;
    });

    it('fetches English in the same store-test scope as the selected notes', async () => {
      const testPath = basePath.replace('store-updates', 'store-tests/icon-test-a');
      pages.set(`/en-us${testPath}/whats-new`, 'US test notes');
      const result = await exportNotes({ storeType: 'store-tests', testName: 'icon-test-a' });
      expect(result.payload.metadata.google[0].playReleaseNotesBlob).to.include('US test notes');
      expect(fetchPage.getCalls().some(({ args }) => args[2] === `/en-us${testPath}/whats-new`))
        .to.be.true;
      expect(result.filename).to.include('icon-test-a');
    });
  });

  afterEach(() => {
    sinon.restore();
  });

  it('runs collect → payload → workbook and returns buffer metadata', async () => {
    const german = {
      name: 'German',
      sourcePath: '/source/en-de',
      localizedPath: '/de-de',
      isManagedLocale: true,
    };

    const result = await buildProductExportArtifacts({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      product: 'adobe-express',
      languages: [german],
      devices: ['apple'],
      releasePeriod: { year: '2026', quarter: 'q1', month: 'may' },
      blockTypes: ['listing'],
      promoContexts: [],
      fetchPage: sinon.stub(),
      ExcelJS,
      productsPath: 'products-redesign',
      collectExportDataFn: collectStub,
    });

    expect(collectStub.calledOnce).to.be.true;
    expect(result.payload.settings.product).to.equal('adobe-express');
    expect(result.payload.languageNames).to.deep.equal(['German']);
    expect(result.payload.metadata.apple[0].englishSource.German).to.equal('Export text');
    expect(result.filename).to.equal('ASO-Export-adobe-express-2026-q1-may.xlsx');
    expect(result.buffer).to.exist;
    expect(result.workbook.getWorksheet('Settings')).to.exist;
    expect(result.workbook.getWorksheet('Metadata')).to.exist;
    expect(result.stats.cells).to.equal(1);
    expect(result.skipped).to.have.length(1);
  });

  it('names store-tests exports with the experiment slug', async () => {
    const german = {
      name: 'German',
      sourcePath: '/source/en-de',
      localizedPath: '/de-de',
      isManagedLocale: true,
    };

    const result = await buildProductExportArtifacts({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      product: 'adobe-express',
      languages: [german],
      devices: ['apple'],
      releasePeriod: { year: '2026', quarter: 'q1', month: 'may' },
      blockTypes: ['listing'],
      promoContexts: [],
      fetchPage: sinon.stub(),
      ExcelJS,
      storeType: 'store-tests',
      testName: 'icon-test-a',
      collectExportDataFn: collectStub,
    });

    expect(result.filename).to.equal('ASO-Export-adobe-express-2026-q1-may-icon-test-a.xlsx');
    expect(collectStub.firstCall.args[0].storeType).to.equal('store-tests');
    expect(collectStub.firstCall.args[0].testName).to.equal('icon-test-a');
    expect(result.payload.settings.testName).to.equal('icon-test-a');
  });
});
