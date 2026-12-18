const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Website Management - Blog Posts controller, exercised directly with a mock req/res (this repo's
// established convention - see test/website/pages.test.js, whose structure this mirrors). Covers
// create/update/delete, the publish/revision/revert lifecycle (a publish snapshots the CURRENT
// draft into a WebsiteBlogPostRevision and the public feed reads ONLY that frozen snapshot, never
// the live draft directly), scheduling via the shared cron tick, and HTML sanitization on save.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_website_blog_posts';

let WebsiteBlogPost, WebsiteBlogPostRevision, WebsiteActivityLog, User;
let blogPostController, pageController, publicSiteController;
let seq = 0;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  WebsiteBlogPost = require('../../models/website/websiteBlogPostModel');
  WebsiteBlogPostRevision = require('../../models/website/websiteBlogPostRevisionModel');
  WebsiteActivityLog = require('../../models/website/websiteActivityLogModel');
  User = require('../../models/userModel');
  blogPostController = require('../../controller/website/blogPostController');
  pageController = require('../../controller/website/pageController');
  publicSiteController = require('../../controller/website/publicSiteController');
  await Promise.all([WebsiteBlogPost.init(), WebsiteBlogPostRevision.init(), WebsiteActivityLog.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([WebsiteBlogPost.deleteMany({}), WebsiteBlogPostRevision.deleteMany({}), WebsiteActivityLog.deleteMany({}), User.deleteMany({})]);
});

function mockRes() {
  return { statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

async function makeAdmin() {
  seq += 1;
  return User.create({ name: `Website Admin ${seq}`, email: `website-admin-${seq}-${Date.now()}@example.com`, role: 'admin', type: 'online' });
}

async function createBlogPost(user, overrides = {}) {
  const req = { user, body: { slug: `post-${Date.now()}-${Math.random().toString(36).slice(2)}`, ...overrides } };
  const res = mockRes();
  let nextErr;
  await blogPostController.createBlogPost(req, res, err => { nextErr = err; });
  if (nextErr) throw nextErr;
  return res.body.data;
}

async function publish(user, postId, body = {}) {
  let nextErr;
  const res = mockRes();
  await blogPostController.publishBlogPost({ user, params: { id: postId }, body }, res, err => { nextErr = err; });
  if (nextErr) throw nextErr;
  return res.body.data;
}

async function publishError(user, postId) {
  let nextErr;
  await blogPostController.publishBlogPost({ user, params: { id: postId }, body: {} }, mockRes(), err => { nextErr = err; });
  return nextErr;
}

test('createBlogPost: creates a post and logs the activity', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { slug: 'solar-energy-in-egypt', titleEn: 'Solar Energy in Egypt' });
  assert.equal(post.slug, 'solar-energy-in-egypt');
  assert.equal(post.status, 'never_published');
  const logs = await WebsiteActivityLog.find({ action: 'blogPost.create' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].targetLabel, 'solar-energy-in-egypt');
});

test('createBlogPost: a duplicate slug is rejected with a clean 400, not a raw MongoServerError', async () => {
  const user = await makeAdmin();
  await createBlogPost(user, { slug: 'duplicate-post' });
  const req = { user, body: { slug: 'duplicate-post' } };
  let nextErr;
  await blogPostController.createBlogPost(req, mockRes(), err => { nextErr = err; });
  assert.ok(nextErr);
  assert.equal(nextErr.statusCode, 400);
  assert.match(nextErr.message, /already exists/);
});

test('createBlogPost: the body is sanitized on save - a <script> tag never reaches the database', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { bodyEn: '<p>Hello</p><script>alert(1)</script><img src="javascript:alert(2)">' });
  // A refused image source removes the whole <img> (blog-image fix) - never an empty <img /> left behind.
  assert.equal(post.bodyEn, '<p>Hello</p>');
  const stored = await WebsiteBlogPost.findById(post._id).lean();
  assert.equal(stored.bodyEn, '<p>Hello</p>');
});

// Word-paste table fix - the full create -> store -> retrieve -> update -> retrieve round trip
// through the real controller (not just the sanitizer function in isolation): a real table from the
// CMS's rich-text editor must survive every hop, exactly like the reported Arabic solar-pricing
// article (brand/power/price columns, Arabic headers, English brand names, comma-formatted prices).
test('A real table (Arabic headers, English brand names, prices with commas) survives create, retrieve, update and re-retrieve unchanged', async () => {
  const user = await makeAdmin();
  const table =
    '<div class="tableWrapper"><table><tbody>' +
    '<tr><th>الماركة</th><th>القدرة (واط)</th><th>متوسط سعر الواط (جنيه)</th><th>السعر التقريبي للوح (جنيه)</th></tr>' +
    '<tr><td>Jinko</td><td>590</td><td>8.90</td><td>5,251</td></tr>' +
    '<tr><td>Longi</td><td>640</td><td>8.90</td><td>5,696</td></tr>' +
    '</tbody></table></div>';
  const post = await createBlogPost(user, { titleAr: 'جدول أسعار الألواح الشمسية', bodyAr: table });
  assert.equal(post.bodyAr, table);
  const stored = await WebsiteBlogPost.findById(post._id).lean();
  assert.equal(stored.bodyAr, table, 'stored exactly as the sanitizer produced it, not re-mangled');

  const fetched = (await (async () => {
    const res = mockRes();
    await blogPostController.getBlogPost({ user, params: { id: post._id } }, res, () => {});
    return res.body.data;
  })());
  assert.equal(fetched.bodyAr, table, 'reopening the article in the CMS gets the table back intact');

  // A second, unrelated edit (e.g. the English body) must never disturb the already-saved table.
  const res2 = mockRes();
  await blogPostController.updateBlogPost({ user, params: { id: post._id }, body: { titleEn: 'Solar panel price table' } }, res2, () => {});
  assert.equal(res2.body.data.bodyAr, table);
  const afterUpdate = await WebsiteBlogPost.findById(post._id).lean();
  assert.equal(afterUpdate.bodyAr, table);
});

test('publishBlogPost: refuses a post with no title+body in any of its languages', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user);
  const nextErr = await publishError(user, post._id);
  assert.ok(nextErr);
  assert.equal(nextErr.statusCode, 400);
  assert.match(nextErr.message, /title and body/);
});

test('publishBlogPost: a title+body in only one locale is enough to publish', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Benefits of Solar Energy', bodyEn: '<p>Solar panels pay for themselves.</p>' });
  const result = await publish(user, post._id);
  assert.equal(result.post.status, 'published');
  assert.ok(result.revision);
  assert.equal(result.revision.snapshot.titleEn, 'Benefits of Solar Energy');
});

test('publish -> public feed shows the PUBLISHED SNAPSHOT, not a later unpublished draft edit', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Original Title', bodyEn: '<p>Original body.</p>', excerptEn: 'Original excerpt' });
  await publish(user, post._id);

  let feed = await publicSiteController.buildPublicFeed();
  assert.equal(feed.blogPosts.length, 1);
  assert.equal(feed.blogPosts[0].titleEn, 'Original Title');

  // Edit after publish - draft changes, never published.
  let nextErr;
  await blogPostController.updateBlogPost({ user, params: { id: post._id }, body: { titleEn: 'Edited Title (draft)' } }, mockRes(), err => { nextErr = err; });
  assert.equal(nextErr, undefined);

  feed = await publicSiteController.buildPublicFeed();
  assert.equal(feed.blogPosts.length, 1);
  assert.equal(feed.blogPosts[0].titleEn, 'Original Title', 'the feed must still show the published snapshot, not the draft edit');

  // Republish - now the feed catches up.
  await publish(user, post._id);
  feed = await publicSiteController.buildPublicFeed();
  assert.equal(feed.blogPosts[0].titleEn, 'Edited Title (draft)');
});

test('archiveBlogPost: a published post removed from the public feed once archived', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'To Be Archived', bodyEn: '<p>Body.</p>' });
  await publish(user, post._id);
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts.length, 1);

  let nextErr;
  await blogPostController.archiveBlogPost({ user, params: { id: post._id }, body: {} }, mockRes(), err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts.length, 0);
});

test('deleteBlogPost: soft-deactivates and removes it from the public feed', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'To Be Deleted', bodyEn: '<p>Body.</p>' });
  await publish(user, post._id);

  let nextErr;
  await blogPostController.deleteBlogPost({ user, params: { id: post._id } }, mockRes(), err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts.length, 0);
  const stored = await WebsiteBlogPost.findById(post._id).lean();
  assert.equal(stored.isActive, false, 'soft-deactivated, not hard-deleted - revision history is preserved');
});

test('revertBlogPostToRevision: restores an earlier revision and republishes it', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Version 1', bodyEn: '<p>Version 1 body.</p>' });
  const first = await publish(user, post._id);

  let nextErr;
  await blogPostController.updateBlogPost({ user, params: { id: post._id }, body: { titleEn: 'Version 2', bodyEn: '<p>Version 2 body.</p>' } }, mockRes(), err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  await publish(user, post._id);
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts[0].titleEn, 'Version 2');

  const res = mockRes();
  await blogPostController.revertBlogPostToRevision({ user, params: { id: post._id, revisionId: first.revision._id } }, res, err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  assert.equal(res.body.data.post.titleEn, 'Version 1');
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts[0].titleEn, 'Version 1', 'reverted AND republished - live again, not just in the editor');
});

test('scheduled publish: runDueBlogSchedules applies a due schedule, via the shared pages cron tick', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Scheduled Post', bodyEn: '<p>Body.</p>' });
  const when = new Date(Date.now() + 2 * 60 * 1000);

  let nextErr;
  const res = mockRes();
  await blogPostController.scheduleBlogPost({ user, params: { id: post._id }, body: { publishAt: when.toISOString() } }, res, err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  assert.equal(res.body.data.post.status, 'never_published', 'not published yet - only scheduled');
  assert.equal((await publicSiteController.buildPublicFeed()).blogPosts.length, 0);

  const blogPublishing = require('../../services/website/blogPublishingService');
  const result = await blogPublishing.runDueBlogSchedules(new Date(when.getTime() + 1000));
  assert.deepEqual(result.published, [post.slug]);
  const feed = await publicSiteController.buildPublicFeed();
  assert.equal(feed.blogPosts.length, 1);
  assert.equal(feed.blogPosts[0].titleEn, 'Scheduled Post');
});

test('getBlogCategorySuggestions: returns distinct, previously-used categories matching the query', async () => {
  const user = await makeAdmin();
  await createBlogPost(user, { category: 'Solar Energy' });
  await createBlogPost(user, { category: 'Solar Energy' });
  await createBlogPost(user, { category: 'Agriculture' });
  const res = mockRes();
  await blogPostController.getBlogCategorySuggestions({ query: { q: 'sol' } }, res);
  assert.deepEqual(res.body.data, ['Solar Energy']);
});

test('runScheduledPublishes (pageController): the cron tick response reports blog posts too', async () => {
  const user = await makeAdmin();
  process.env.CRON_SECRET = 'test-cron-secret-123456789012345';
  const post = await createBlogPost(user, { titleEn: 'Cron Post', bodyEn: '<p>Body.</p>' });
  const soon = new Date(Date.now() + 1100);
  await blogPostController.scheduleBlogPost({ user, params: { id: post._id }, body: { publishAt: soon.toISOString() } }, mockRes(), () => {});
  await new Promise(r => setTimeout(r, 1200));

  const res = mockRes();
  let nextErr;
  await pageController.runScheduledPublishes({ get: () => `Bearer ${process.env.CRON_SECRET}` }, res, err => { nextErr = err; });
  assert.equal(nextErr, undefined);
  assert.ok(Array.isArray(res.body.data.blogPostsPublished));
  assert.ok(res.body.data.blogPostsPublished.includes(post.slug));
  delete process.env.CRON_SECRET;
});

// Blog-image fix: images added to a post AFTER its first publish never reached the website - the
// dashboard offered no way to publish the changes of an already-published post. The API now says
// when the saved draft differs from the live snapshot (hasUnpublishedChanges), and republishing
// puts the images (Media Library https URLs) into the public feed.
test('blog images: an image added after the first publish is flagged as unpublished, and republishing puts it in the public feed', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Panels', bodyEn: '<p>Intro.</p>', locales: ['en'] });
  await publish(user, post._id);

  const get = async () => {
    const res = mockRes();
    await blogPostController.getBlogPost({ user, params: { id: post._id } }, res, () => {});
    return res.body.data;
  };
  assert.equal((await get()).hasUnpublishedChanges, false, 'right after publishing, draft and live are the same');

  const img1 = 'https://res.cloudinary.com/demo/image/upload/v1/website/media/panel-1.png';
  const img2 = 'https://res.cloudinary.com/demo/image/upload/v1/website/media/panel-2.jpg';
  const body = `<p>Intro.</p><img src="${img1}" alt="Panel one"><p>Between.</p><img src="${img2}" alt="Panel two" width="1200" height="800"><p>End.</p>`;
  const res = mockRes();
  await blogPostController.updateBlogPost({ user, params: { id: post._id }, body: { bodyEn: body } }, res, () => {});
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.hasUnpublishedChanges, true);
  assert.equal((await get()).hasUnpublishedChanges, true, 'the saved image edit is reported as not live yet');

  let feed = await publicSiteController.buildPublicFeed();
  assert.ok(!feed.blogPosts[0].bodyEn.includes('<img'), 'not live until republished');

  await publish(user, post._id);
  feed = await publicSiteController.buildPublicFeed();
  const live = feed.blogPosts[0].bodyEn;
  assert.ok(live.includes(`<img src="${img1}" alt="Panel one" />`));
  assert.ok(live.includes(`<img src="${img2}" alt="Panel two" width="1200" height="800" />`));
  assert.ok(live.indexOf(img1) < live.indexOf('Between.') && live.indexOf('Between.') < live.indexOf(img2), 'image order between paragraphs is kept');
  assert.equal((await get()).hasUnpublishedChanges, false);
});

test('blog images: an image with an unusable source (Word file:/// path, data: URI) is removed whole on save and the response says so', async () => {
  const user = await makeAdmin();
  const post = await createBlogPost(user, { titleEn: 'Word paste' });
  const res = mockRes();
  const body = '<p>a</p><img src="file:///C:/Users/x/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png" alt="w"><img src="data:image/png;base64,iVBORw0KGgo="><p>b</p><img src="https://res.cloudinary.com/demo/image/upload/v1/ok.png" alt="ok">';
  await blogPostController.updateBlogPost({ user, params: { id: post._id }, body: { bodyEn: body } }, res, () => {});
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.droppedImages, 2);
  assert.match(res.body.message, /2 image\(s\) were removed/);
  assert.equal(res.body.data.bodyEn, '<p>a</p><p>b</p><img src="https://res.cloudinary.com/demo/image/upload/v1/ok.png" alt="ok" />');
  assert.equal(res.body.data.hasUnpublishedChanges, null, 'never published: nothing live to compare with');
});

test('blog images: replacing a Media Library file rewrites the blog DRAFT references (inline body images and the Featured Image)', async () => {
  const { replaceDraftReferences } = require('../../services/website/mediaUsage');
  const user = await makeAdmin();
  const oldUrl = 'https://res.cloudinary.com/demo/image/upload/v1/website/media/old.png';
  const newUrl = 'https://res.cloudinary.com/demo/image/upload/v2/website/media/new.png';
  const post = await createBlogPost(user, {
    titleEn: 'Replace',
    bodyEn: `<p>a</p><img src="${oldUrl}" alt="one"><p>b</p>`,
    bodyAr: `<p>ب</p><img src="${oldUrl}" alt="واحد">`,
    featuredImage: { url: oldUrl, publicId: 'website/media/old' },
  });
  const changed = await replaceDraftReferences(oldUrl, { url: newUrl, publicId: 'website/media/new' });
  assert.ok(changed >= 1);
  const stored = await WebsiteBlogPost.findById(post._id).lean();
  assert.equal(stored.bodyEn, `<p>a</p><img src="${newUrl}" alt="one" /><p>b</p>`);
  assert.ok(stored.bodyAr.includes(`src="${newUrl}"`) && !stored.bodyAr.includes(oldUrl));
  assert.equal(stored.featuredImage.url, newUrl);
  assert.equal(stored.featuredImage.publicId, 'website/media/new');
});
