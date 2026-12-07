const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');

// Website Blog - separate Arabic and English post slugs. Mirrors test/website/pageSlugs.test.js's
// structure, adapted for a blog post's flat address: ENGLISH is always "/blog/" + `slug` (fixed at
// creation, same as before); ARABIC may have its own `slugAr` ("/blog/" + slugAr), independent of
// the English one. Existing posts (no Arabic slug) keep one address for both languages, exactly as
// before this field existed. Local MongoDB only - this file refuses any other database.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_website_blog_slugs';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI)) throw new Error('blogSlugs.test.js runs only against a local MongoDB.');

let WebsiteBlogPost, WebsiteBlogPostRevision, WebsiteSettings, WebsiteActivityLog, User;
let blogPostController, publicSiteController, settingsController, blogSlugs, blogSeo, validators;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  WebsiteBlogPost = require('../../models/website/websiteBlogPostModel');
  WebsiteBlogPostRevision = require('../../models/website/websiteBlogPostRevisionModel');
  WebsiteSettings = require('../../models/website/websiteSettingsModel');
  WebsiteActivityLog = require('../../models/website/websiteActivityLogModel');
  User = require('../../models/userModel');
  blogPostController = require('../../controller/website/blogPostController');
  publicSiteController = require('../../controller/website/publicSiteController');
  settingsController = require('../../controller/website/settingsController');
  blogSlugs = require('../../utils/website/blogSlugs');
  blogSeo = require('../../utils/website/blogSeoResolver');
  validators = require('../../utils/validators/website/blogPostValidators');
  await Promise.all([WebsiteBlogPost.init(), WebsiteBlogPostRevision.init(), WebsiteActivityLog.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([WebsiteBlogPost.deleteMany({}), WebsiteBlogPostRevision.deleteMany({}), WebsiteSettings.deleteMany({}), WebsiteActivityLog.deleteMany({}), User.deleteMany({})]);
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
  return User.create({ name: `Website Admin ${seq}`, email: `website-admin-${seq}-${Date.now()}@example.com`, role: 'admin', type: 'online' });
}
const create = async (user, body) => (await call(blogPostController.createBlogPost, { user, body })).body.data;
const update = async (user, id, body) => (await call(blogPostController.updateBlogPost, { user, params: { id }, body })).body.data;
const get = async (user, id) => (await call(blogPostController.getBlogPost, { user, params: { id } })).body.data;
const feed = async () => (await call(publicSiteController.getPublicSite, { query: {} })).body.data;
async function runValidators(chain, body) {
  const req = { body };
  for (const v of chain.slice(0, -1)) await v.run(req);
  return validationResult(req).array().map(e => e.msg);
}

// Publishes a post WITHOUT the transactional service (local test MongoDB is a standalone, not a
// replica set, so `session.withTransaction` is unavailable here - see reference_dev-databases.md /
// the identical, pre-existing limitation already hit by test/website/pageSlugs.test.js's own
// publish-dependent test). Produces the exact same end state a real publish would: a
// WebsiteBlogPostRevision snapshot plus the post's publishedRevision/status/publishedAt pointers -
// so the feed/SEO code under test runs unmodified.
async function publishDirect(user, post) {
  const revision = await WebsiteBlogPostRevision.create({
    post: post._id,
    snapshot: { seo: post.seo, titleEn: post.titleEn, titleAr: post.titleAr, excerptEn: post.excerptEn, excerptAr: post.excerptAr, bodyEn: post.bodyEn, bodyAr: post.bodyAr, category: post.category, tags: post.tags, author: post.author, featuredImage: post.featuredImage, showRecentSidebar: post.showRecentSidebar, locales: post.locales },
    publishedBy: user._id,
  });
  await WebsiteBlogPost.updateOne({ _id: post._id }, { $set: { status: 'published', publishedAt: new Date(), publishedBy: user._id, publishedRevision: revision._id } });
}

const SEO = { titleEn: 'Solar tips', titleAr: 'نصائح الطاقة الشمسية', descriptionEn: 'Practical solar energy tips for homes and businesses.', descriptionAr: 'نصائح عملية للطاقة الشمسية للمنازل والشركات.' };
const AR = 'نصائح-الطاقة-الشمسية';
const AR_ENC = encodeURIComponent(AR);

test('blogSlugs.blogPostPaths: English always "/blog/" + slug; Arabic "/blog/" + slugAr, or the English address when empty', () => {
  assert.deepEqual(blogSlugs.blogPostPaths({ slug: 'solar-tips', slugAr: AR }), { en: '/blog/solar-tips', ar: `/blog/${AR}`, slugEn: 'solar-tips', slugAr: AR });
  assert.deepEqual(blogSlugs.blogPostPaths({ slug: 'solar-tips', slugAr: '' }), { en: '/blog/solar-tips', ar: '/blog/solar-tips', slugEn: 'solar-tips', slugAr: '' });
  assert.deepEqual(blogSlugs.blogPostPaths({ slug: 'solar-tips' }), { en: '/blog/solar-tips', ar: '/blog/solar-tips', slugEn: 'solar-tips', slugAr: '' }, 'no slugAr field at all (every post before this change)');
  // An Arabic slug typed identical to the English one normalises to "no override".
  assert.deepEqual(blogSlugs.blogPostPaths({ slug: 'solar-tips', slugAr: 'solar-tips' }).slugAr, '');
});

test('blogSlugs.normalizeSlugAr / slugArProblem: same rules as pages (reused, not duplicated)', () => {
  assert.equal(blogSlugs.normalizeSlugAr('  نصائح الطاقة  الشمسية '), AR);
  assert.equal(blogSlugs.slugArProblem(AR), null);
  assert.equal(blogSlugs.slugArProblem(''), null, 'empty = no Arabic slug');
  assert.match(blogSlugs.slugArProblem('نصائح/شمس'), /only contain/);
});

test('create: the English slug is fixed at creation; an Arabic slug is saved independently and both addresses are returned', async () => {
  const user = await makeAdmin();
  const post = await create(user, { slug: 'solar-tips', slugAr: 'نصائح الطاقة الشمسية', seo: SEO });
  assert.equal(post.slug, 'solar-tips');
  assert.equal(post.slugEn, 'solar-tips');
  assert.equal(post.slugAr, AR, 'Arabic slug normalised');
  assert.equal(post.pathEn, '/blog/solar-tips');
  assert.equal(post.pathAr, `/blog/${AR}`);
  const again = await get(user, post._id);
  assert.equal(again.slugAr, AR);
  assert.equal(again.pathAr, `/blog/${AR}`);
});

test('existing post (no Arabic slug): nothing changes - one address for both languages', async () => {
  const user = await makeAdmin();
  // As stored before this change: no slugAr field at all.
  const raw = await WebsiteBlogPost.collection.insertOne({ slug: 'old-post', locales: ['ar', 'en'], status: 'never_published', isActive: true, createdBy: user._id, seo: SEO, createdAt: new Date(), updatedAt: new Date() });
  const post = await get(user, raw.insertedId);
  assert.equal(post.slugEn, 'old-post');
  assert.equal(post.slugAr, '');
  assert.equal(post.pathAr, '/blog/old-post');
  // An unrelated edit does not add or change any slug.
  const after = await update(user, post._id, { titleAr: 'عنوان' });
  assert.equal(after.slugAr, '');
  assert.equal(after.pathAr, '/blog/old-post');
});

test('update: changing the Arabic slug never touches the English one, and vice versa', async () => {
  const user = await makeAdmin();
  const post = await create(user, { slug: 'solar-tips', seo: SEO });
  let p = await update(user, post._id, { slugAr: AR });
  assert.equal(p.slug, 'solar-tips');
  assert.equal(p.slugAr, AR);
  p = await update(user, post._id, { slug: 'solar-energy-tips' });
  assert.equal(p.slug, 'solar-energy-tips');
  assert.equal(p.slugAr, AR, 'Arabic slug kept across an English slug change');
  // Editing Arabic content keeps both slugs.
  p = await update(user, post._id, { titleAr: 'نصائح', seo: { titleAr: 'عنوان' } });
  assert.equal(p.slug, 'solar-energy-tips');
  assert.equal(p.slugAr, AR);
  // Clearing the Arabic slug = Arabic back on the English address.
  p = await update(user, post._id, { slugAr: '' });
  assert.equal(p.pathAr, '/blog/solar-energy-tips');
  const logs = await WebsiteActivityLog.find({ action: 'blogPost.update', targetId: post._id }).sort({ createdAt: 1 }).lean();
  assert.ok(logs.some(l => (l.before?.slugAr || '') === '' && l.after?.slugAr === AR));
});

test('validation: invalid Arabic slugs, duplicate Arabic address across posts, English duplicate still refused', async () => {
  const user = await makeAdmin();
  const a = await create(user, { slug: 'solar-tips', slugAr: AR, seo: SEO });
  const b = await create(user, { slug: 'wind-power', seo: SEO });

  assert.match(await refused(blogPostController.updateBlogPost, { user, params: { id: b._id }, body: { slugAr: 'نصائح/شمس' } }), /only contain/);
  // Same Arabic address as another post - refused.
  assert.match(await refused(blogPostController.updateBlogPost, { user, params: { id: b._id }, body: { slugAr: AR } }), /Arabic address .* already used by the post "solar-tips"/);
  // An Arabic slug equal to another post's Arabic address when that post has none (= its English slug).
  assert.match(await refused(blogPostController.updateBlogPost, { user, params: { id: a._id }, body: { slugAr: 'wind-power' } }), /already used by the post "wind-power"/);
  // English duplicate still refused (existing rule, untouched).
  assert.match(await refused(blogPostController.updateBlogPost, { user, params: { id: b._id }, body: { slug: 'solar-tips' } }), /already exists/);
  // The same slug in English and Arabic on ONE post is allowed.
  const same = await update(user, b._id, { slugAr: 'wind-power' });
  assert.equal(same.pathAr, '/blog/wind-power');
  // Another post's ENGLISH address may be reused as an Arabic one only if no Arabic version sits there.
  const reuse = await update(user, b._id, { slugAr: 'solar-tips-2' });
  assert.equal(reuse.pathAr, '/blog/solar-tips-2');
  // A duplicate on create is refused too.
  assert.match(await refused(blogPostController.createBlogPost, { user, body: { slug: 'x', slugAr: AR } }), /Arabic address/);

  // Request validators: text only, bounded length.
  assert.deepEqual(await runValidators(validators.createBlogPostValidators, { slug: 'p', slugAr: 'ب' }), []);
  assert.ok((await runValidators(validators.updateBlogPostValidators, { slugAr: 5 })).length > 0);
  assert.ok((await runValidators(validators.updateBlogPostValidators, { slugAr: 'x'.repeat(201) })).length > 0);
});

test('resolveBlogPost: per-language URL/canonical from each slug; hreflang alternates reciprocal between EN and AR', () => {
  const settings = { publicSiteUrl: 'https://reservia-energy.com', defaultLocale: 'ar', enabledLocales: ['ar', 'en'] };
  const post = { slug: 'solar-tips', slugAr: AR, titleEn: 'Solar tips', titleAr: 'نصائح', excerptEn: 'Tips', excerptAr: 'نصائح', locales: ['ar', 'en'], seo: {}, publishedAt: new Date() };
  const resolved = blogSeo.resolveBlogPost(post, settings.publicSiteUrl, settings);
  assert.equal(resolved.en.url, 'https://reservia-energy.com/en/blog/solar-tips');
  assert.equal(resolved.ar.url, `https://reservia-energy.com/ar/blog/${AR_ENC}`);
  assert.equal(resolved.en.canonical, resolved.en.url);
  assert.equal(resolved.ar.canonical, resolved.ar.url);
  const altEn = Object.fromEntries(resolved.en.alternates.map(a => [a.hreflang, a.href]));
  const altAr = Object.fromEntries(resolved.ar.alternates.map(a => [a.hreflang, a.href]));
  assert.deepEqual(altEn, { ar: resolved.ar.url, en: resolved.en.url, 'x-default': resolved.ar.url });
  assert.deepEqual(altAr, altEn, 'both language versions declare the identical reciprocal set');

  // No Arabic slug: both languages share the same address, exactly as before this field existed.
  const noAr = blogSeo.resolveBlogPost({ ...post, slugAr: '' }, settings.publicSiteUrl, settings);
  assert.equal(noAr.ar.url, 'https://reservia-energy.com/ar/blog/solar-tips');
  assert.equal(noAr.ar.alternates.find(a => a.hreflang === 'ar').href, noAr.ar.url);
});

test('public feed: a published post exposes pathEn/pathAr/slugEn/slugAr and each language resolves its own canonical', async () => {
  const user = await makeAdmin();
  await call(settingsController.updateSettings, { user, body: { publicSiteUrl: 'https://reservia-energy.com' } });
  const withAr = await create(user, { slug: 'solar-tips', slugAr: AR, seo: SEO });
  const withoutAr = await create(user, { slug: 'old-post', seo: { ...SEO, titleEn: 'Old post', titleAr: 'مقال قديم' } });
  await publishDirect(user, await WebsiteBlogPost.findById(withAr._id));
  await publishDirect(user, await WebsiteBlogPost.findById(withoutAr._id));

  const data = await feed();
  const solar = data.blogPosts.find(p => p.slug === 'solar-tips');
  assert.equal(solar.slugEn, 'solar-tips');
  assert.equal(solar.slugAr, AR);
  assert.equal(solar.pathEn, '/blog/solar-tips');
  assert.equal(solar.pathAr, `/blog/${AR}`);
  assert.equal(solar.seo.en.canonical, 'https://reservia-energy.com/en/blog/solar-tips');
  assert.equal(solar.seo.ar.canonical, `https://reservia-energy.com/ar/blog/${AR_ENC}`);

  const old = data.blogPosts.find(p => p.slug === 'old-post');
  assert.equal(old.slugAr, '');
  assert.equal(old.pathAr, '/blog/old-post');
  assert.equal(old.seo.ar.canonical, 'https://reservia-energy.com/ar/blog/old-post');
});
