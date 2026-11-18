import { expect } from '@esm-bundle/chai';
import { readFile } from '@web/test-runner-commands';
import sinon from 'sinon';
import { buildLanguageIndex } from '../../../../../tools/aso-dashboard/js/lib/translate-paths.js';
import { collectExportData, findOverCharLimitCells } from '../../../../../tools/aso-dashboard/js/import-export/collect.js';
import { buildPageHtml } from '../../../../../tools/aso-dashboard/js/import-export/html.js';
import { applyKeywordUpdates } from '../../../../../tools/aso-dashboard/js/import-export/keywords.js';
import { buildExportPayload, buildWorkbook, parseWorkbook } from '../../../../../tools/aso-dashboard/js/import-export/template.js';
import { ROW_ROLE_ENGLISH_SOURCE, ROW_ROLE_LOCALIZED } from '../../../../../tools/aso-dashboard/js/import-export/paths.js';
import { createTestExcelJS } from '../../helpers/test-exceljs.js';

describe('import-export-collect', () => {
  let schema;
  let sheetMap;
  let translateData;
  let listingHtml;
  let languages;
  let fetchPage;

  beforeEach(async () => {
    schema = JSON.parse(await readFile({ path: '../../mocks/block-schema.json' }));
    sheetMap = JSON.parse(await readFile({ path: '../../mocks/sheet-to-block-map.json' }));
    translateData = JSON.parse(await readFile({ path: '../../mocks/translate.json' }));
    listingHtml = await readFile({ path: '../../../../blocks/aso-app/mocks/apple.html' });
    languages = buildLanguageIndex(translateData.languages.data, translateData);

    fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => ({
      html: pagePath.includes('metadata/app-name') ? listingHtml : '',
      htmlFound: pagePath.includes('metadata/app-name'),
      spacingSidecar: null,
    }));
  });

  afterEach(() => {
    sinon.restore();
  });

  it('dedupes shared english-source paths across unmanaged locales', async () => {
    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: languages.filter((lang) => ['English', 'Romanian'].includes(lang.name)),
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
      fetchPage,
    });

    const sharedPaths = result.pages.filter((page) => page.pagePath.includes('metadata/app-name'));
    expect(sharedPaths).to.have.length(1);
    expect(sharedPaths[0].refs.length).to.be.at.least(2);
    expect(fetchPage.callCount).to.equal(result.stats.uniquePaths);
  });

  it('returns parsed cell text for fetched pages', async () => {
    const german = languages.find((lang) => lang.name === 'German');
    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: [german],
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      rowRoles: [ROW_ROLE_LOCALIZED],
      fetchPage,
      fetchSpacingSidecar: sinon.stub().resolves(null),
    });

    const nameCell = result.cells.find((cell) => cell.fieldKey === 'name');
    expect(nameCell).to.exist;
    expect(nameCell.text).to.equal('');
    expect(nameCell.rowRole).to.equal(ROW_ROLE_LOCALIZED);
    expect(nameCell.pagePath).to.include('/de-de/products-redesign/adobe-express/apple/2026/q1/may/store-updates/metadata/app-name');
  });

  it('collects both row roles for each language', async () => {
    const german = languages.find((lang) => lang.name === 'German');
    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: [german],
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      fetchPage,
    });

    const roles = new Set(result.cells.map((cell) => cell.rowRole));
    expect(roles.has(ROW_ROLE_ENGLISH_SOURCE)).to.be.true;
    expect(roles.has(ROW_ROLE_LOCALIZED)).to.be.true;
  });

  describe('localized spacing fallback', () => {
    const sidecar = {
      version: 1,
      fieldName: 'Description',
      fieldKey: 'description',
      paragraphCount: 3,
      sectionBreakAfter: [true, false],
      exportLineCount: 4,
    };

    async function collect(options = {}) {
      return collectExportData({
        org: 'test-org',
        repo: 'test-repo',
        token: 'token',
        schema,
        sheetMap,
        products: ['adobe-express'],
        languages: languages.filter((language) => language.name === 'German'),
        devices: ['apple'],
        year: '2026',
        quarter: 'q1',
        month: 'may',
        blockTypes: ['listing'],
        selection: { fieldsByDeviceBlock: { 'apple:listing': ['description'] } },
        fetchPage: sinon.stub().callsFake(async (_org, _repo, path) => ({
          html: '<div class="aso-app listing apple"><div><div>Description</div>'
            + '<div><p>Intro</p><p>{{heading}}</p><p>Last</p></div></div></div>',
          htmlFound: true,
          spacingSidecar: path.startsWith('/source/en-de/') ? sidecar : null,
          constantsValues: { heading: '<p>Fixed heading</p>' },
        })),
        ...options,
      });
    }

    it('reuses the matching language source sidecar without extra fetches', async () => {
      const fetchSpacingSidecar = sinon.stub().rejects(new Error('Unexpected sidecar fetch'));
      const result = await collect({ fetchSpacingSidecar });
      const localized = result.cells.find((cell) => cell.rowRole === ROW_ROLE_LOCALIZED);
      expect(localized.text).to.equal('Intro\n\nFixed heading\nLast');
      expect(localized.spacingSidecar).to.deep.equal(sidecar);
      expect(fetchSpacingSidecar.called).to.be.false;
    });

    it('fetches only source spacing when collecting localized rows alone', async () => {
      const fetchSpacingSidecar = sinon.stub().resolves(sidecar);
      const result = await collect({
        rowRoles: [ROW_ROLE_LOCALIZED],
        fetchSpacingSidecar,
      });
      expect(result.cells[0].text).to.equal('Intro\n\nFixed heading\nLast');
      expect(fetchSpacingSidecar.calledOnce).to.be.true;
      expect(fetchSpacingSidecar.firstCall.args[2]).to.equal(
        '/source/en-de/products-redesign/adobe-express/apple/2026/q1/may/store-updates/metadata/description',
      );
    });

    it('prefers an existing localized sidecar', async () => {
      const fetchSpacingSidecar = sinon.stub().rejects(new Error('Unexpected sidecar fetch'));
      const result = await collect({
        rowRoles: [ROW_ROLE_LOCALIZED],
        fetchSpacingSidecar,
        fetchPage: sinon.stub().resolves({
          html: '<div class="aso-app listing apple"><div><div>Description</div>'
            + '<div><p>Intro</p><p>Heading</p><p>Last</p></div></div></div>',
          spacingSidecar: { ...sidecar, sectionBreakAfter: [false, true] },
        }),
      });
      expect(result.cells[0].text).to.equal('Intro\nHeading\n\nLast');
      expect(fetchSpacingSidecar.called).to.be.false;
    });

    it('keeps each language paired with its own source spacing', async () => {
      const result = await collect({
        languages: [
          { name: 'German', sourcePath: '/source/en-de', localizedPath: '/de-de' },
          { name: 'Japanese', sourcePath: '/source/en-jp', localizedPath: '/ja-jp' },
        ],
        fetchPage: sinon.stub().callsFake(async (_org, _repo, path) => ({
          html: '<div class="aso-app listing apple"><div><div>Description</div>'
            + '<div><p>Intro</p><p>Heading</p><p>Last</p></div></div></div>',
          spacingSidecar: path.startsWith('/source/') ? {
            ...sidecar,
            sectionBreakAfter: path.startsWith('/source/en-de/') ? [true, false] : [false, true],
          } : null,
        })),
      });
      const localized = result.cells.filter((cell) => cell.rowRole === ROW_ROLE_LOCALIZED);
      expect(localized.find((cell) => cell.language.name === 'German').text)
        .to.equal('Intro\n\nHeading\nLast');
      expect(localized.find((cell) => cell.language.name === 'Japanese').text)
        .to.equal('Intro\nHeading\n\nLast');
    });

    [
      ['missing', null],
      ['stale', { ...sidecar, paragraphCount: 4 }],
      ['wrong-field', { ...sidecar, fieldKey: 'name' }],
    ].forEach(([label, sourceSidecar]) => {
      it(`ignores ${label} source spacing`, async () => {
        const result = await collect({
          rowRoles: [ROW_ROLE_LOCALIZED],
          fetchSpacingSidecar: sinon.stub().resolves(sourceSidecar),
        });
        expect(result.cells[0].text).to.equal('Intro\nFixed heading\nLast');
      });
    });

    it('surfaces a source-sidecar fetch failure', async () => {
      let error;
      try {
        await collect({
          rowRoles: [ROW_ROLE_LOCALIZED],
          fetchSpacingSidecar: sinon.stub().rejects(new Error('GET failed: HTTP 403')),
        });
      } catch (caught) {
        error = caught;
      }
      expect(error?.message).to.equal('GET failed: HTTP 403');
    });
  });

  it('attaches keyword text from sidecars on english-source cells', async () => {
    const german = languages.find((lang) => lang.name === 'German');
    fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => ({
      html: pagePath.includes('metadata/app-name') ? listingHtml : '',
      htmlFound: pagePath.includes('metadata/app-name'),
      spacingSidecar: null,
      keywordsSidecar: pagePath.includes('metadata/app-name') ? {
        ':type': 'multi-sheet',
        'aso-app (apple, listing) (1)': { data: [{ language: 'German', 'App Name': 'express, design' }] },
      } : null,
    }));

    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: [german],
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
      fetchPage,
    });

    const nameCell = result.cells.find((cell) => cell.fieldKey === 'name');
    expect(nameCell?.keywordText).to.equal('express, design');
  });

  it('round-trips Apple listing Keywords without treating them as injection keywords', async () => {
    const german = languages.find((lang) => lang.name === 'German');
    fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => {
      const fieldKey = pagePath.endsWith('/metadata/keywords') ? 'keywords' : 'name';
      const localized = !pagePath.startsWith('/source/');
      return {
        html: buildPageHtml({ [fieldKey]: localized ? `Translated ${fieldKey}` : `Source ${fieldKey}` }, schema, 'apple', 'listing'),
        htmlFound: true,
        spacingSidecar: null,
        keywordsSidecar: {
          ':type': 'sheet',
          data: [{
            language: 'German',
            'App Name': 'injection, terms',
            Keywords: 'Stale sidecar value must not become listing text or injection',
          }],
        },
      };
    });
    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: [german],
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      selection: { fieldsByDeviceBlock: { 'apple:listing': ['name', 'keywords'] } },
      fetchPage,
      fetchSpacingSidecar: sinon.stub().resolves(null),
    });
    const payload = buildExportPayload({
      settings: { product: 'adobe-express' },
      languageNames: ['German'],
      schema,
      sheetMap,
      cells: result.cells,
    });
    const ExcelJS = createTestExcelJS();
    const workbook = buildWorkbook(ExcelJS, payload);
    const parsed = await parseWorkbook(await workbook.xlsx.writeBuffer(), ExcelJS);
    const [appName, listingKeywords] = parsed.metadata.apple;

    expect(appName.keywords.German).to.equal('injection, terms');
    expect(listingKeywords.englishSource.German).to.equal('Source keywords');
    expect(listingKeywords.localized.German).to.equal('Translated keywords');
    expect(listingKeywords.acceptsKeywords).to.be.false;
    expect(listingKeywords.keywords).to.deep.equal({});
    expect(payload.metadata.apple[1].charLimit).to.equal(null);
    expect(result.cells.filter((cell) => cell.fieldKey === 'keywords')
      .every((cell) => cell.keywordText === '')).to.be.true;
  });

  it('exports featured Google promo text, translations, limits and keywords for both variants', async () => {
    const german = languages.find((lang) => lang.name === 'German');
    const fields = [
      ['Tagline', 'tagline', 'Original tagline'],
      ['Tagline Featured', 'taglineFeatured', 'f'.repeat(49)],
      ['Tagline Featured Short', 'taglineFeaturedShort', 's'.repeat(24)],
      ['Description', 'description', 'Original description'],
    ];
    fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => {
      const variant = pagePath.split('/').pop();
      const isSource = pagePath.startsWith('/source/');
      const html = buildPageHtml(Object.fromEntries(fields.map(([, key, text]) => [
        key, isSource ? `${variant}: ${text}` : `Translated ${variant}: ${key}`,
      ])), schema, 'google', 'promo');
      const keywordsSidecar = applyKeywordUpdates(null, {
        blockKey: 'aso-app (google, promo)',
        languages: [german],
        updates: fields.map(([fieldName]) => ({ fieldName, languageName: 'German', value: `${variant} keywords for ${fieldName}` })),
      });
      return { html, htmlFound: true, keywordsSidecar, spacingSidecar: null };
    });

    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: [german],
      devices: ['google'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['promo'],
      promoContexts: ['default', 'v2'].map((promoVariant) => ({ promoName: 'summer', promoVariant, device: 'google' })),
      fetchPage,
      fetchSpacingSidecar: sinon.stub().resolves(null),
    });
    const payload = buildExportPayload({
      settings: { product: 'adobe-express', year: '2026', quarter: 'q1', month: 'may' },
      languageNames: ['German'],
      schema,
      sheetMap,
      cells: result.cells,
    });
    const ExcelJS = createTestExcelJS();
    const workbook = buildWorkbook(ExcelJS, payload);
    const ws = workbook.getWorksheet('Promos');
    const parsed = await parseWorkbook(await workbook.xlsx.writeBuffer(), ExcelJS);

    expect(fetchPage.callCount).to.equal(4);
    ['default', 'v2'].forEach((variant) => {
      const exportedFields = parsed.promos[0].devices.google.variants[variant].fields;
      expect(exportedFields.map((field) => field.fieldName)).to.deep.equal(
        fields.map(([name]) => name),
      );
      exportedFields.forEach((field, index) => {
        const [name, key, text] = fields[index];
        expect(field.englishSource.German).to.equal(`${variant}: ${text}`);
        expect(field.localized.German).to.equal(`Translated ${variant}: ${key}`);
        expect(field.keywords.German).to.equal(`${variant} keywords for ${name}`);
      });
    });
    const featuredRows = [];
    ws.eachRow((row, rowNumber) => {
      if (row.getCell(1).value === 'Tagline Featured'
        || row.getCell(1).value === 'Tagline Featured Short') {
        featuredRows.push(rowNumber);
      }
    });
    expect(featuredRows).to.have.length(4);
    featuredRows.forEach((rowNumber, index) => {
      const limit = index % 2 === 0 ? 48 : 23;
      expect(ws.getRow(rowNumber + 1).getCell(2).value).to.equal(`Character Count - Max ${limit}`);
      expect(ws.getRow(rowNumber + 1).getCell(3).value).to.equal(
        `${ws.getRow(rowNumber).getCell(3).value.length}/${limit}`,
      );
      expect(ws.getRow(rowNumber).getCell(3).fill.fgColor.argb).to.equal('FFF8D7DA');
    });
  });

  it('scopes a device-tagged promo context to its own device, not every device', async () => {
    fetchPage = sinon.stub().callsFake(async (_org, _repo, pagePath) => ({
      html: '',
      htmlFound: pagePath.includes('promos/apple-promo/default'),
      spacingSidecar: null,
    }));

    await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: languages.filter((lang) => lang.name === 'English'),
      devices: ['apple', 'google'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['promo'],
      promoContexts: [{ promoName: 'apple-promo', promoVariant: 'default', device: 'apple' }],
      rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
      fetchPage,
    });

    const requestedPaths = fetchPage.getCalls().map((call) => call.args[2]);
    expect(requestedPaths.some((path) => path.includes('/apple/') && path.includes('promos/apple-promo'))).to.be.true;
    expect(requestedPaths.some((path) => path.includes('/google/'))).to.be.false;
  });

  it('applies a promo context with no device to every requested device', async () => {
    fetchPage = sinon.stub().callsFake(async () => ({ html: '', htmlFound: true, spacingSidecar: null }));

    await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: languages.filter((lang) => lang.name === 'English'),
      devices: ['apple', 'google'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['promo'],
      promoContexts: [{ promoName: 'shared-promo', promoVariant: 'default' }],
      rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
      fetchPage,
    });

    const requestedPaths = fetchPage.getCalls().map((call) => call.args[2]);
    expect(requestedPaths.some((path) => path.includes('/apple/') && path.includes('promos/shared-promo'))).to.be.true;
    expect(requestedPaths.some((path) => path.includes('/google/') && path.includes('promos/shared-promo'))).to.be.true;
  });

  describe('selection.fieldsByDeviceBlock', () => {
    it('restricts a device/blockType to only the listed field keys', async () => {
      const result = await collectExportData({
        org: 'test-org',
        repo: 'test-repo',
        token: 'token',
        schema,
        sheetMap,
        products: ['adobe-express'],
        languages: languages.filter((lang) => lang.name === 'English'),
        devices: ['apple'],
        year: '2026',
        quarter: 'q1',
        month: 'may',
        blockTypes: ['listing'],
        rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
        selection: { fieldsByDeviceBlock: { 'apple:listing': ['name'] } },
        fetchPage,
      });

      const fieldKeys = new Set(result.cells.map((cell) => cell.fieldKey));
      expect(fieldKeys).to.deep.equal(new Set(['name']));
    });

    it('excludes every field for a device/blockType when its key maps to an empty array (all unchecked)', async () => {
      const result = await collectExportData({
        org: 'test-org',
        repo: 'test-repo',
        token: 'token',
        schema,
        sheetMap,
        products: ['adobe-express'],
        languages: languages.filter((lang) => lang.name === 'English'),
        devices: ['apple'],
        year: '2026',
        quarter: 'q1',
        month: 'may',
        blockTypes: ['listing'],
        rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
        selection: { fieldsByDeviceBlock: { 'apple:listing': [] } },
        fetchPage,
      });

      expect(result.cells).to.have.length(0);
    });

    it('leaves a device/blockType unrestricted when it has no entry in fieldsByDeviceBlock', async () => {
      fetchPage = sinon.stub().callsFake(async () => ({ html: '', htmlFound: true, spacingSidecar: null }));

      const result = await collectExportData({
        org: 'test-org',
        repo: 'test-repo',
        token: 'token',
        schema,
        sheetMap,
        products: ['adobe-express'],
        languages: languages.filter((lang) => lang.name === 'English'),
        devices: ['apple'],
        year: '2026',
        quarter: 'q1',
        month: 'may',
        blockTypes: ['promo'],
        promoContexts: [{ promoName: 'apple-promo', promoVariant: 'default', device: 'apple' }],
        rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
        // Only listing has a field-checkbox UI; promo has no key here at all, so it's untouched.
        selection: { fieldsByDeviceBlock: { 'apple:listing': ['name'] } },
        fetchPage,
      });

      expect(result.stats.fieldRequests).to.be.above(0);
    });
  });

  describe('findOverCharLimitCells', () => {
    it('reports cells whose text exceeds their schema charLimit, carrying pagePath through for a direct edit link', () => {
      const cells = [
        {
          fieldName: 'App Name',
          fieldKey: 'name',
          language: { name: 'German' },
          rowRole: ROW_ROLE_ENGLISH_SOURCE,
          pagePath: '/source/en-de/.../app-name',
          text: 'x'.repeat(35),
          charLimit: 30,
          hasHtml: true,
        },
        {
          fieldName: 'Subtitle',
          fieldKey: 'subtitle',
          language: { name: 'French' },
          rowRole: ROW_ROLE_LOCALIZED,
          pagePath: '/fr-fr/.../subtitle',
          text: 'short',
          charLimit: 30,
          hasHtml: true,
        },
      ];

      expect(findOverCharLimitCells(cells)).to.deep.equal([{
        fieldName: 'App Name',
        fieldKey: 'name',
        pagePath: '/source/en-de/.../app-name',
        rowRole: ROW_ROLE_ENGLISH_SOURCE,
        language: 'German',
        length: 35,
        charLimit: 30,
      }]);
    });

    it('ignores cells with no charLimit or that were never fetched', () => {
      const cells = [
        { fieldName: 'A', text: 'x'.repeat(50), charLimit: 0, hasHtml: true },
        { fieldName: 'B', text: 'x'.repeat(50), charLimit: 30, hasHtml: false },
      ];
      expect(findOverCharLimitCells(cells)).to.deep.equal([]);
    });
  });

  it('collectExportData carries each field\'s schema charLimit through onto its cells', async () => {
    const result = await collectExportData({
      org: 'test-org',
      repo: 'test-repo',
      token: 'token',
      schema,
      sheetMap,
      products: ['adobe-express'],
      languages: languages.filter((lang) => lang.name === 'English'),
      devices: ['apple'],
      year: '2026',
      quarter: 'q1',
      month: 'may',
      blockTypes: ['listing'],
      rowRoles: [ROW_ROLE_ENGLISH_SOURCE],
      fetchPage,
    });

    const nameCell = result.cells.find((cell) => cell.fieldKey === 'name');
    expect(nameCell.charLimit).to.equal(30);
  });
});
