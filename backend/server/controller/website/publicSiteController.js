const crypto = require('crypto');
const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const ApiError = require('../../utils/apiError');
const WebsitePage = require('../../models/website/websitePageModel');
const WebsiteSection = require('../../models/website/websiteSectionModel');
const WebsiteBlogPost = require('../../models/website/websiteBlogPostModel');
const WebsiteNavigation = require('../../models/website/websiteNavigationModel');
const WebsiteIntegration = require('../../models/website/websiteIntegrationModel');
const WebsiteCustomCode = require('../../models/website/websiteCustomCodeModel');
const { loadSettings, loadPublishedPages, loadPublishedBlogPosts } = require('../../services/website/publishedSite');
const { resolveSite, resolveDraft, normalizePath, localePath } = require('../../utils/website/seoResolver');
const { lastSegment } = require('../../utils/website/pageSlugs');
const { blogPostPaths } = require('../../utils/website/blogSlugs');
const { resolveBlogPost } = require('../../utils/website/blogSeoResolver');
const { publicNavigation } = require('../../utils/website/navigation');
const { publicIntegrations } = require('./integrationController');
const { verifyPreviewToken } = require('../../utils/website/previewToken');
const { publishedVisual } = require('./visualController');
const { quickEstimateYield } = require('../../services/commercial/pricingConfigService');

// Website Management - the public, read-only feed the website build reads (Reservia_Website's
// scripts/build-site.mjs fetches it once per build; a Publish triggers that build through the
// deploy hook - services/website/deployService.js). No authentication, so it exposes ONLY what is
// already public on the live website:
//   - published pages from their frozen revision snapshots (never a draft, never an unpublished,
//     archived or deleted page), with the head metadata already resolved by seoResolver.js;
//   - the menus, with links to anything that is not published removed;
//   - the public subset of the site settings (no staff ids, no secrets; contact details only when
//     an administrator chose to show them on the website - `publishOrgContacts`);
//   - enabled tracking ids and verification codes (never the Conversions API token), and enabled
//     custom code (page-specific code only for published pages) - all of which is on the public
//     website anyway once built.
//
// The draft preview (GET /website/public/preview/:token) is the one exception to "published
// only": it requires a signed, unexpired, single-page token minted by an authenticated dashboard
// user (utils/website/previewToken.js), is never cached and is marked noindex.

const imageUrl = img => (img && typeof img === 'object' && img.url ? img.url : null);
const plain = v => (v && typeof v.toObject === 'function' ? v.toObject() : v || {});

function publicSettings(s) {
  const header = plain(s.header);
  const footer = plain(s.footer);
  const cookie = plain(s.cookieConsent);
  const robots = plain(s.robots);
  const out = {
    siteNameEn: s.siteNameEn || '',
    siteNameAr: s.siteNameAr || '',
    taglineEn: s.taglineEn || '',
    taglineAr: s.taglineAr || '',
    descriptionEn: s.descriptionEn || '',
    descriptionAr: s.descriptionAr || '',
    defaultLocale: s.defaultLocale || 'ar',
    enabledLocales: Array.isArray(s.enabledLocales) && s.enabledLocales.length ? s.enabledLocales : ['ar', 'en'],
    publicSiteUrl: s.publicSiteUrl || '',
    twitterHandle: s.twitterHandle || '',
    logo: imageUrl(s.logo),
    logoDark: imageUrl(s.logoDark),
    favicon: imageUrl(s.favicon),
    defaultOgImage: imageUrl(s.defaultOgImage),
    footerCopyrightEn: s.footerCopyrightEn || '',
    footerCopyrightAr: s.footerCopyrightAr || '',
    socialLinks: Object.fromEntries(Object.entries(plain(s.socialLinks)).filter(([, v]) => typeof v === 'string' && v)),
    businessHours: Array.isArray(s.businessHours) ? s.businessHours.map(r => ({ day: r.day, open: r.open || '', close: r.close || '', closed: !!r.closed })) : [],
    businessHoursNoteEn: s.businessHoursNoteEn || '',
    businessHoursNoteAr: s.businessHoursNoteAr || '',
    header: { showCta: header.showCta !== false, ctaLabelEn: header.ctaLabelEn || '', ctaLabelAr: header.ctaLabelAr || '', ctaHref: header.ctaHref || '', showPhone: header.showPhone !== false, sticky: header.sticky !== false },
    footer: { showSocial: footer.showSocial !== false, showContact: footer.showContact !== false, showNewsletter: !!footer.showNewsletter },
    cookieConsent: cookie.enabled
      ? { enabled: true, messageEn: cookie.messageEn || '', messageAr: cookie.messageAr || '', acceptLabelEn: cookie.acceptLabelEn || '', acceptLabelAr: cookie.acceptLabelAr || '', policyUrl: cookie.policyUrl || '', blockTrackingUntilConsent: cookie.blockTrackingUntilConsent !== false }
      : { enabled: false },
    robots: { discourageIndexing: !!robots.discourageIndexing, disallowPaths: Array.isArray(robots.disallowPaths) ? robots.disallowPaths : [] },
  };
  if (s.publishOrgContacts) {
    const c = plain(s.contact);
    // salesEmail is an internal routing address - never published.
    out.contact = { businessEmail: c.businessEmail || '', officePhone: c.officePhone || '', mobilePhone: c.mobilePhone || '', whatsappNumber: c.whatsappNumber || '', addressEn: c.addressEn || '', addressAr: c.addressAr || '', mapEmbedUrl: c.mapEmbedUrl || '' };
  }
  return out;
}

async function loadNavigation(publishedPages) {
  const nav = await WebsiteNavigation.findById(WebsiteNavigation.SINGLETON_ID).lean();
  return publicNavigation(nav || {}, new Map(publishedPages.map(p => [p.slug, p])));
}

async function loadCustomCode(publishedPages) {
  const rows = await WebsiteCustomCode.find({ isEnabled: true }).sort({ sortOrder: 1, createdAt: 1 }).lean();
  const slugById = new Map(publishedPages.map(p => [String(p._id), p.slug]));
  return rows
    .filter(r => r.scope === 'global' || slugById.has(String(r.page)))
    .map(r => ({ id: String(r._id), name: r.name, kind: r.kind || 'html', placement: r.kind === 'css' ? 'head' : r.placement, scope: r.scope, pageSlug: r.scope === 'page' ? slugById.get(String(r.page)) : null, code: r.code }));
}

const pageOutput = (p, resolved) => ({
  slug: p.slug,
  path: p.path,
  // Optional (schemaVersion 1 stays compatible): the address of each language version. `path` is the
  // English one; `pathAr` differs only when the page has its own Arabic slug.
  pathEn: localePath(p, 'en'),
  pathAr: localePath(p, 'ar'),
  slugEn: lastSegment(p.path),
  slugAr: localePath(p, 'ar') === localePath(p, 'en') ? '' : lastSegment(localePath(p, 'ar')),
  pageType: p.pageType,
  isHomePage: p.isHomePage,
  parentSlug: p.parentSlug,
  titleEn: p.titleEn || '',
  titleAr: p.titleAr || '',
  layout: p.layout || 'default',
  locales: resolved.locales,
  publishedAt: p.publishedAt,
  seo: resolved.seo,
  // Legacy pages render their own hand-written body; only managed pages carry sections.
  sections: p.pageType === 'managed' ? p.sections : [],
});

function blogPostOutput(p, resolved) {
  // Optional (schemaVersion 1 stays compatible): the address of each language version, same
  // meaning as pageOutput's pathEn/pathAr/slugEn/slugAr above. slugAr '' = Arabic keeps the
  // English address (every post published before this field existed).
  const paths = blogPostPaths(p);
  return {
    slug: p.slug,
    slugEn: paths.slugEn,
    slugAr: paths.slugAr,
    pathEn: paths.en,
    pathAr: paths.ar,
    titleEn: p.titleEn || '',
    titleAr: p.titleAr || '',
    excerptEn: p.excerptEn || '',
    excerptAr: p.excerptAr || '',
    bodyEn: p.bodyEn || '',
    bodyAr: p.bodyAr || '',
    category: p.category || '',
    tags: p.tags || [],
    author: p.author || {},
    featuredImage: p.featuredImage || null,
    showRecentSidebar: p.showRecentSidebar !== false,
    locales: p.locales,
    publishedAt: p.publishedAt,
    seo: resolved,
  };
}

/**
 * Hash of everything the website renders from the feed (all of it except the generation time), so
 * a build can stamp WHICH published content it was made from (build-site.mjs writes it to
 * /cms-build.json) and the dashboard can tell whether the live website is up to date.
 */
function feedContentHash(data) {
  const { generatedAt, contentHash, ...content } = data;
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 32);
}

/** The published-content feed (data part of GET /website/public/site). */
async function buildPublicFeed() {
  const [settings, pages, blogPosts, integrationsDoc] = await Promise.all([loadSettings(), loadPublishedPages(), loadPublishedBlogPosts(), WebsiteIntegration.findById(WebsiteIntegration.SINGLETON_ID).lean()]);
  const site = resolveSite(pages, settings);
  const seoBySlug = new Map(site.pages.map(p => [p.slug, p]));
  const [navigation, customCode, visual, yieldKwhPerKwp] = await Promise.all([loadNavigation(pages), loadCustomCode(pages), publishedVisual(), quickEstimateYield()]);

  const data = {
    // Bumped only when the shape changes INCOMPATIBLY - every field added since v1 is optional,
    // so an older website build keeps working on a newer feed. `blogPosts` is one such additive
    // field (Blog Management) - the website's build-time route discovery (cmsRoutes()-equivalent)
    // reads it the same way it already reads `pages`.
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    origin: site.origin,
    settings: publicSettings(settings),
    navigation,
    integrations: publicIntegrations(integrationsDoc),
    customCode,
    // The published Visual Editor design of the real website (applied by the website build).
    visual,
    pages: pages.map(p => pageOutput(p, seoBySlug.get(p.slug))),
    blogPosts: blogPosts.map(p => blogPostOutput(p, resolveBlogPost(p, site.origin, settings))),
    // Optional (schemaVersion 1 stays compatible): the solar calculator's yield, kWh per kWp a year -
    // Pricing Config's quick-estimate yield, the same value the CRM lead size helper uses (Developer
    // Note Rev 01 L3, MD decision 17 Dec 2026). Part of the content hash, so a change shows the live
    // website as out of date until the next publish rebuilds it.
    estimator: { yieldKwhPerKwp },
  };
  data.contentHash = feedContentHash(data);
  return data;
}

const getPublicSite = asyncHandler(async (req, res) => {
  const data = await buildPublicFeed();
  // Never cached anywhere (browser, CDN or proxy): the build that a Publish starts must read the
  // content that was just published, not a copy from before it.
  res.set('Cache-Control', 'no-store, max-age=0');
  res.status(200).json(apiResponse('Website content', true, data));
});

/** GET /website/public/preview/:token - ONE blog post's current draft, for the signed preview link. */
async function blogPostPreviewResponse(grant, settings) {
  const post = await WebsiteBlogPost.findById(grant.pageId).lean();
  if (!post || !post.isActive) return { error: 'This blog post no longer exists.' };
  const resolved = resolveBlogPost({ ...post, publishedAt: post.publishedAt || new Date() }, settings.publicSiteUrl, settings);
  return {
    data: {
      schemaVersion: 1,
      preview: true,
      expiresAt: new Date(grant.exp * 1000).toISOString(),
      origin: settings.publicSiteUrl || '',
      settings: publicSettings(settings),
      blogPost: { ...blogPostOutput(post, resolved), status: post.status },
    },
  };
}

/** GET /website/public/preview/:token - ONE page's current draft, for the signed preview link. */
const getPublicPreview = asyncHandler(async (req, res, next) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.set('Referrer-Policy', 'no-referrer');
  const grant = verifyPreviewToken(req.params.token);
  if (!grant) return next(new ApiError('This preview link is invalid or has expired. Open a new preview from the dashboard.', 401));

  if (grant.kind === 'blogPost') {
    const settings = await loadSettings();
    const result = await blogPostPreviewResponse(grant, settings);
    if (result.error) return next(new ApiError(result.error, 404));
    return res.status(200).json(apiResponse('Draft preview', true, result.data));
  }

  const page = await WebsitePage.findById(grant.pageId).lean();
  if (!page || !page.isActive) return next(new ApiError('This page no longer exists.', 404));
  const sections = (await WebsiteSection.find({ page: page._id }).sort({ sortOrder: 1 }).lean())
    .filter(s => s.isVisible !== false)
    .map(s => ({ type: s.type, sortOrder: s.sortOrder, content: s.content || {}, settings: s.settings || {} }));
  const [settings, published] = await Promise.all([loadSettings(), loadPublishedPages()]);
  const draft = { ...page, path: normalizePath(page.path), sections };
  const resolved = resolveDraft(draft, published, settings);
  // The preview's menus are the live menus (plus this page, so its own links resolve).
  const navigation = await loadNavigation([...published.filter(p => p.slug !== page.slug), { ...draft }]);

  res.status(200).json(
    apiResponse('Draft preview', true, {
      schemaVersion: 1,
      preview: true,
      expiresAt: new Date(grant.exp * 1000).toISOString(),
      origin: resolved.origin,
      settings: publicSettings(settings),
      navigation,
      page: { ...pageOutput({ ...draft, publishedAt: page.publishedAt }, resolved), sections: page.pageType === 'managed' ? sections : [], status: page.status, problems: resolved.problems },
    })
  );
});

module.exports = { getPublicSite, getPublicPreview, publicSettings, buildPublicFeed, feedContentHash };
