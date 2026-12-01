const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');

// Website CMS - separate Arabic and English page slugs (1 Dec 2026). A page's English address is
// its `path` (last segment = English slug); its Arabic version may have its own slug (`slugAr`).
// Existing pages (no Arabic slug) keep one address for both languages, exactly as before.
// Local MongoDB only - this file refuses any other database.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_website_page_slugs';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI)) throw new Error('pageSlugs.test.js runs only against a local MongoDB.');

let WebsitePage, WebsiteSection, WebsiteRevision, WebsiteSettings, WebsiteActivityLog, User;
let pageController, publicSiteController, settingsController, slugs, seo, validators;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  WebsitePage = require('../../models/website/websitePageModel');
  WebsiteSection = require('../../models/website/websiteSectionModel');
  WebsiteRevision = require('../../models/website/websiteRevisionModel');
  WebsiteSettings = require('../../models/website/websiteSettingsModel');
  WebsiteActivityLog = require('../../models/website/websiteActivityLogModel');
  User = require('../../models/userModel');
  pageController = require('../../controller/website/pageController');
  publicSiteController = require('../../controller/website/publicSiteController');
  settingsController = require('../../controller/website/settingsController');
  slugs = require('../../utils/website/pageSlugs');
  seo = require('../../utils/website/seoResolver');
  validators = require('../../utils/validators/website/pageValidators');
  await Promise.all([WebsitePage.init(), WebsiteSection.init(), WebsiteRevision.init(), WebsiteActivityLog.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([WebsitePage.deleteMany({}), WebsiteSection.deleteMany({}), WebsiteRevision.deleteMany({}), WebsiteSettings.deleteMany({}), WebsiteActivityLog.deleteMany({}), User.deleteMany({})]);
});

function mockRes() {
  return { statusCode: null, body: null, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}
async function call(fn, req) {
  const res = mockRes();
  let nextErr;
  await fn(req, res, err => { nextErr = err; });
  if (nextErr) throw nextErr;
  return res;
}
async function refused(fn, req) {
  let nextErr;
  await fn(req, mockRes(), err => { nextErr = err; });
  assert.ok(nextErr, 'expected a refusal');
  assert.equal(nextErr.statusCode, 400);
  return nextErr.message;
}
let seq = 0;
async function makeAdmin() {
  seq += 1;
  return User.create({ name: `Website Admin ${seq}`, email: `website-admin-${seq}-${Date.now()}@example.com`, role: 'admin', type: 'online', systemMemberships: [{ system: 'WEBSITE', role: 'admin', isActive: true }] });
}
const create = async (user, body) => (await call(pageController.createPage, { user, body })).body.data;
const update = async (user, id, body) => (await call(pageController.updatePage, { user, params: { id }, body })).body.data;
const get = async (user, id) => (await call(pageController.getPage, { user, params: { id } })).body.data;
const publish = (user, id) => call(pageController.publishPage, { user, params: { id }, body: {} });
const feed = async () => (await call(publicSiteController.getPublicSite, { query: {} })).body.data;
async function runValidators(chain, body) {
  const req = { body };
  for (const v of chain.slice(0, -1)) await v.run(req);
  return validationResult(req).array().map(e => e.msg);
}

const SEO = { titleEn: 'Solar solutions', titleAr: 'حلول الطاقة الشمسية', descriptionEn: 'Solar systems for homes and businesses.', descriptionAr: 'أنظمة طاقة شمسية للمنازل والشركات.' };
const AR = 'حلول-الطاقة-الشمسية';
const AR_ENC = encodeURIComponent(AR);

test('slug helpers: Arabic slug normalised (spaces -> hyphens, NFC) and validated; English slug rules', () => {
  assert.equal(slugs.normalizeSlugAr('  حلول الطاقة  الشمسية '), AR);
  assert.equal(slugs.normalizeSlugAr('حلول_Solar'), 'حلول-solar');
  assert.equal(slugs.slugArProblem(AR), null);
  assert.equal(slugs.slugArProblem(''), null, 'empty = no Arabic slug');
  assert.match(slugs.slugArProblem('حلول/شمس'), /only contain/);
  assert.match(slugs.slugArProblem('حلول،شمس'), /only contain/, 'Arabic comma refused');
  assert.match(slugs.slugArProblem('حلول؟'), /only contain/);
  assert.match(slugs.slugArProblem('x'.repeat(121)), /at most 120/);
  assert.equal(slugs.slugEnProblem('solar-solutions'), null);
  assert.match(slugs.slugEnProblem('Solar Solutions'), /lowercase/);
  assert.match(slugs.slugEnProblem('solar--x'), /single hyphens/);
  assert.match(slugs.slugEnProblem(''), /required/);
});

test('seoResolver.localePath: Arabic slug only for managed, non-home pages; folder kept; ASCII URLs unchanged', () => {
  assert.equal(seo.localePath({ path: '/solar-solutions', slugAr: AR }, 'ar'), `/${AR}`);
  assert.equal(seo.localePath({ path: '/solar-solutions', slugAr: AR }, 'en'), '/solar-solutions');
  assert.equal(seo.localePath({ path: '/lp/villas', slugAr: 'فلل' }, 'ar'), '/lp/فلل');
  assert.equal(seo.localePath({ path: '/about', slugAr: '' }, 'ar'), '/about', 'no Arabic slug = same address (existing pages)');
  assert.equal(seo.localePath({ path: '/', isHomePage: true, slugAr: 'x' }, 'ar'), '/');
  assert.equal(seo.localePath({ path: '/about', pageType: 'legacy', slugAr: 'x' }, 'ar'), '/about');
  assert.equal(seo.localeUrl('https://s.com', 'en', '/about'), 'https://s.com/en/about');
  assert.equal(seo.localeUrl('https://s.com', 'ar', `/${AR}`), `https://s.com/ar/${AR_ENC}`);
});

test('create: English and Arabic slugs are saved independently; the API returns both and each address', async () => {
  const user = await makeAdmin();
  const page = await create(user, { slug: 'solar', slugEn: 'solar-solutions', slugAr: 'حلول الطاقة الشمسية', seo: SEO });
  assert.equal(page.path, '/solar-solutions', 'the English slug sets the path');
  assert.equal(page.slugEn, 'solar-solutions');
  assert.equal(page.slugAr, AR, 'Arabic slug normalised');
  assert.equal(page.pathAr, `/${AR}`);
  const again = await get(user, page._id);
  assert.equal(again.slugEn, 'solar-solutions');
  assert.equal(again.slugAr, AR);
});

test('existing page (no Arabic slug): nothing changes - one address for both languages', async () => {
  const user = await makeAdmin();
  // As stored before this change: no slugAr field at all.
  const raw = await WebsitePage.collection.insertOne({ slug: 'about', path: '/about', pageType: 'managed', isHomePage: false, locales: ['ar', 'en'], status: 'never_published', isActive: true, createdBy: user._id, seo: SEO, createdAt: new Date(), updatedAt: new Date() });
  const page = await get(user, raw.insertedId);
  assert.equal(page.slugEn, 'about');
  assert.equal(page.slugAr, '');
  assert.equal(page.pathAr, '/about');
  // An unrelated edit does not add or change any slug.
  const after = await update(user, page._id, { titleAr: 'من نحن' });
  assert.equal(after.path, '/about');
  assert.equal(after.slugAr, '');
});

test('update: changing the Arabic slug never touches the English one, and vice versa; other edits keep both', async () => {
  const user = await makeAdmin();
  const page = await create(user, { slug: 'solar', path: '/solar-solutions', seo: SEO });
  let p = await update(user, page._id, { slugAr: AR });
  assert.equal(p.path, '/solar-solutions');
  assert.equal(p.slugAr, AR);
  p = await update(user, page._id, { slugEn: 'solar-energy' });
  assert.equal(p.path, '/solar-energy');
  assert.equal(p.slugAr, AR, 'Arabic slug kept');
  // Editing the Arabic content / SEO (what the editor sends when working in Arabic) keeps both slugs.
  p = await update(user, page._id, { titleAr: 'حلول', seo: { titleAr: 'عنوان' } });
  assert.equal(p.path, '/solar-energy');
  assert.equal(p.slugAr, AR);
  // Clearing the Arabic slug = Arabic back on the English address.
  p = await update(user, page._id, { slugAr: '' });
  assert.equal(p.pathAr, '/solar-energy');
  // The audit log records the change with old and new values.
  const logs = await WebsiteActivityLog.find({ action: 'page.update', targetId: page._id }).sort({ createdAt: 1 }).lean();
  assert.ok(logs.some(l => (l.before?.slugAr || '') === '' && l.after?.slugAr === AR));
});

test('validation: invalid slugs, duplicates within one language, home and built-in pages', async () => {
  const user = await makeAdmin();
  const a = await create(user, { slug: 'solar', path: '/solar-solutions', slugAr: AR, seo: SEO });
  const b = await create(user, { slug: 'wind', path: '/wind', seo: SEO });

  assert.match(await refused(pageController.updatePage, { user, params: { id: b._id }, body: { slugAr: 'حلول/شمس' } }), /only contain/);
  assert.match(await refused(pageController.updatePage, { user, params: { id: b._id }, body: { slugEn: 'Wind Power' } }), /lowercase/);
  // Same Arabic address as another page - refused.
  assert.match(await refused(pageController.updatePage, { user, params: { id: b._id }, body: { slugAr: AR } }), /Arabic address .* already used by the page "solar"/);
  // An Arabic slug equal to another page's Arabic address when that page has none (= its English path).
  assert.match(await refused(pageController.updatePage, { user, params: { id: a._id }, body: { slugAr: 'wind' } }), /already used by the page "wind"/);
  // English duplicate still refused (existing rule).
  assert.match(await refused(pageController.updatePage, { user, params: { id: b._id }, body: { slugEn: 'solar-solutions' } }), /already used/);
  // The same slug in English and Arabic on ONE page is allowed.
  const same = await update(user, b._id, { slugAr: 'wind' });
  assert.equal(same.pathAr, '/wind');
  // Another page's ENGLISH address may be reused as an Arabic one only if no Arabic version sits there:
  // a's English /solar-solutions is free in Arabic (a's Arabic is the Arabic slug).
  const reuse = await update(user, b._id, { slugAr: 'solar-solutions' });
  assert.equal(reuse.pathAr, '/solar-solutions');

  const home = await create(user, { slug: 'home', path: '/', isHomePage: true, seo: SEO });
  assert.match(await refused(pageController.updatePage, { user, params: { id: home._id }, body: { slugAr: 'الرئيسية' } }), /home page has no slug/);
  const legacy = await create(user, { slug: 'contact', path: '/contact', pageType: 'legacy' });
  assert.match(await refused(pageController.updatePage, { user, params: { id: legacy._id }, body: { slugAr: 'اتصل-بنا' } }), /built-in/);
  // A duplicate on create is refused too.
  assert.match(await refused(pageController.createPage, { user, body: { slug: 'x', path: '/x', slugAr: AR } }), /Arabic address/);

  // Request validators: text only, path optional when slugEn given.
  assert.deepEqual(await runValidators(validators.createPageValidators, { slug: 'p', slugEn: 'p', slugAr: 'ب' }), []);
  assert.ok((await runValidators(validators.createPageValidators, { slug: 'p' })).includes('Path is required'));
  assert.ok((await runValidators(validators.updatePageValidators, { slugAr: 5 })).length > 0);
});

test('public feed: per-language address, canonical, hreflang and breadcrumbs use each slug', async () => {
  const user = await makeAdmin();
  await call(settingsController.updateSettings, { user, body: { publicSiteUrl: 'https://reservia-energy.com' } });
  const parent = await create(user, { slug: 'services', path: '/services', slugAr: 'خدمات', seo: { ...SEO, titleEn: 'Services', titleAr: 'خدمات' } });
  const page = await create(user, { slug: 'solar', path: '/services/solar-solutions', slugAr: AR, parentSlug: 'services', seo: SEO });
  const plain = await create(user, { slug: 'about', path: '/about', seo: { ...SEO, titleEn: 'About', titleAr: 'عن' } });
  for (const p of [parent, page, plain]) await publish(user, p._id);

  const data = await feed();
  const solar = data.pages.find(p => p.slug === 'solar');
  assert.equal(solar.path, '/services/solar-solutions', 'path unchanged (English)');
  assert.equal(solar.pathEn, '/services/solar-solutions');
  assert.equal(solar.pathAr, `/services/${AR}`, 'Arabic keeps the folder, own slug');
  assert.equal(solar.slugEn, 'solar-solutions');
  assert.equal(solar.slugAr, AR);
  const en = 'https://reservia-energy.com/en/services/solar-solutions';
  const ar = `https://reservia-energy.com/ar/services/${AR_ENC}`;
  assert.equal(solar.seo.en.canonical, en);
  assert.equal(solar.seo.ar.canonical, ar);
  for (const l of ['ar', 'en']) {
    const alt = Object.fromEntries(solar.seo[l].alternates.map(a => [a.hreflang, a.href]));
    assert.deepEqual(alt, { ar, en, 'x-default': ar }, `hreflang from the ${l} version points at the equivalent page`);
  }
  // Breadcrumbs: the parent's address in each language.
  assert.equal(solar.seo.ar.breadcrumbs[1].url, 'https://reservia-energy.com/ar/' + encodeURIComponent('خدمات'));
  assert.equal(solar.seo.en.breadcrumbs[1].url, 'https://reservia-energy.com/en/services');
  assert.equal(solar.seo.ar.breadcrumbs[1].path, '/services', 'path stays the language-neutral key');
  // A page without an Arabic slug is exactly as before.
  const about = data.pages.find(p => p.slug === 'about');
  assert.equal(about.pathAr, '/about');
  assert.equal(about.slugAr, '');
  assert.equal(about.seo.ar.canonical, 'https://reservia-energy.com/ar/about');
});

test('SEO preview resolves unsaved slugs; duplicate never copies the Arabic slug', async () => {
  const user = await makeAdmin();
  await call(settingsController.updateSettings, { user, body: { publicSiteUrl: 'https://reservia-energy.com' } });
  const page = await create(user, { slug: 'solar', path: '/solar-solutions', slugAr: AR, seo: SEO });
  const preview = (await call(pageController.previewPageSeo, { user, params: { id: page._id }, body: { slugAr: 'شمس', slugEn: 'solar' } })).body.data;
  const seoOut = preview.seo || preview.page?.seo || preview;
  assert.equal(seoOut.ar.canonical, `https://reservia-energy.com/ar/${encodeURIComponent('شمس')}`);
  assert.equal(seoOut.en.canonical, 'https://reservia-energy.com/en/solar');
  const stored = await WebsitePage.findById(page._id).lean();
  assert.equal(stored.slugAr, AR, 'preview writes nothing');
  assert.equal(stored.path, '/solar-solutions');

  const copy = (await call(pageController.duplicatePage, { user, params: { id: page._id }, body: { slug: 'solar-copy', path: '/solar-copy' } })).body.data;
  assert.equal(copy.slugAr, '');
  assert.equal(copy.pathAr, '/solar-copy');
});
