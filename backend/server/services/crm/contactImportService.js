'use strict';

const fs = require('fs').promises;
const xlsx = require('xlsx');
const parseCsv = require('../../utils/parseCsv');
const ApiError = require('../../utils/apiError');
const Contact = require('../../models/crm/contactModel');
const Company = require('../../models/crm/companyModel');
const ContactImportLog = require('../../models/crm/contactImportLogModel');
const User = require('../../models/userModel');
const { MAX_FILE_BYTES, MAX_ROWS } = require('../../utils/csvImport/limits');
const { normalizeEgyptianPhone } = require('../../utils/crm/phone');
const { GOVERNORATE_NAMES_EN } = require('../../utils/crm/constants');
const { CONTACT_LEAD_SOURCES, EMAIL_PATTERN, URL_PATTERN, companyNameKey, parseTags } = require('../../utils/crm/contactConstants');
const { resolveRegion } = require('./contactService');
const { listCategories } = require('./contactCategoryService');
const { findOrCreateCompany } = require('./companyService');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3: "Upload from Excel - import
// .xlsx and .csv files... column mapping step... preview before saving... duplicate check on mobile
// number and email, with the choice to skip, merge or update... import log").
//
// A DEDICATED pipeline, not a modification of services/csvImport/csvImportRunner.js - that engine's
// preview/commit contract (one fixed header set, reject-on-error rows only) is shared by 7+ other
// importers; growing it to also support .xlsx, free column mapping and duplicate resolution would
// risk every one of them. This file owns its own, smaller parse -> map -> validate -> write pipeline
// instead, reusing only the genuinely generic, already-tested low-level pieces (utils/parseCsv.js,
// utils/csvImport/limits.js, utils/fileParsers.js's own xlsx convention, utils/crm/phone.js).
//
// No multi-document transactions: this codebase's local dev Mongo is a non-replica-set standalone
// (see CLAUDE.md / the task brief), so `mongoose.startSession().withTransaction()` is not available
// here the way it is in services/crm/leadService.js (which needs a real replica set and is skipped
// in that mode - see test/crm/leadService.test.js's own header comment). Import rows are therefore
// written ONE AT A TIME, each independently atomic at the single-document level, matching this
// codebase's documented import philosophy: "partial success is normal, report
// created/updated/skipped/failed per row" (services/csvImport/csvImportRunner.js's own commitImport).
// The one place a row needs MORE than one write (find-or-create a Company, then write the Contact)
// is wrapped so a failure on the second write cleans up a company it just created rather than
// leaving an orphan with no contact - see `cleanupOrphanCompanyIfUnused` below.

// -------------------------------------------------------------- column mapping

// key: the canonical field this maps onto (matches Contact schema fields, except `mobile` ->
// `mobileE164` and `company` -> `companyName`/`company`). `aliases`: header spellings recognized
// automatically when suggesting a mapping - the user can always remap any column by hand regardless.
const CANONICAL_FIELDS = [
  { key: 'nameEn', label: 'Name (English)', aliases: ['nameen', 'name', 'englishname', 'name(english)', 'fullname', 'contactname'] },
  { key: 'nameAr', label: 'Name (Arabic)', aliases: ['namear', 'arabicname', 'name(arabic)'] },
  { key: 'jobTitle', label: 'Job Title', aliases: ['jobtitle', 'title', 'position'] },
  { key: 'company', label: 'Company', aliases: ['company', 'companyname', 'organization', 'organisation'] },
  { key: 'category', label: 'Category', aliases: ['category', 'type'] },
  { key: 'mobile', label: 'Mobile / WhatsApp', aliases: ['mobile', 'phone', 'mobilenumber', 'whatsapp', 'mobilewhatsapp', 'phonenumber'] },
  { key: 'officePhone', label: 'Office Phone', aliases: ['officephone', 'landline', 'telephone', 'office'] },
  { key: 'email', label: 'Email', aliases: ['email', 'emailaddress'] },
  { key: 'website', label: 'Website', aliases: ['website', 'web', 'url'] },
  { key: 'linkedin', label: 'LinkedIn', aliases: ['linkedin', 'linkedinprofile', 'linkedinurl'] },
  { key: 'city', label: 'City', aliases: ['city'] },
  { key: 'governorate', label: 'Governorate', aliases: ['governorate', 'state', 'province', 'region'] },
  { key: 'leadSource', label: 'Lead Source', aliases: ['leadsource', 'source'] },
  { key: 'owner', label: 'Owner', aliases: ['owner', 'handledby', 'assignedto', 'responsible'] },
  { key: 'tags', label: 'Tags', aliases: ['tags', 'labels'] },
  { key: 'notes', label: 'Notes', aliases: ['notes', 'comments', 'remarks'] },
];

const norm = s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Best-guess header -> canonical field mapping, from a raw header row. Always user-reviewable/editable. */
function suggestMapping(headers) {
  const mapping = {};
  for (const field of CANONICAL_FIELDS) {
    const hit = headers.find(h => field.aliases.includes(norm(h)));
    mapping[field.key] = hit || null;
  }
  return mapping;
}

/** The raw cell value for a canonical field on one row, given the chosen mapping ({field: header|null}). */
function cellFor(row, mapping, key) {
  const header = mapping[key];
  if (!header) return undefined; // not mapped - this column is simply not imported
  const value = row[header];
  return value === undefined || value === null ? '' : String(value).trim();
}

// -------------------------------------------------------------- file parsing

/** Reads a .csv/.xlsx/.xls upload into { headers, rows (array of plain row objects) }. */
async function parseFile(file) {
  const stats = await fs.stat(file.path);
  if (stats.size > MAX_FILE_BYTES) {
    throw new ApiError(`The file is too large (${Math.ceil(stats.size / 1024)} KB). The maximum allowed size is ${Math.ceil(MAX_FILE_BYTES / 1024)} KB.`, 400);
  }
  const name = String(file.originalname || '').toLowerCase();
  let rows;
  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    const workbook = xlsx.readFile(file.path);
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new ApiError('The workbook has no sheets.', 400);
    rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '', raw: false }).map(row => {
      const out = {};
      for (const [k, v] of Object.entries(row)) out[String(k).trim()] = typeof v === 'string' ? v.trim() : v;
      return out;
    });
  } else {
    rows = await parseCsv(file.path);
  }
  if (!rows || rows.length === 0) throw new ApiError('The file contains no data rows.', 400);
  if (rows.length > MAX_ROWS) throw new ApiError(`The file has ${rows.length} rows, which exceeds the limit of ${MAX_ROWS} rows per import.`, 400);
  const headers = Object.keys(rows[0] || {}).map(h => String(h).trim());
  return { headers, rows };
}

// -------------------------------------------------------------- validation context

/** Fetched ONCE per preview/commit call (never per row) - mirrors utils/validators/import/customerImportSchema.js#fetchContext. */
async function fetchContext() {
  const [contacts, categories, team] = await Promise.all([
    Contact.find({ archived: { $ne: true } }).select('nameEn nameAr mobileE164 email').lean(),
    listCategories({ includeInactive: false }),
    // Mirrors services/crm/teamService.js#listCrmTeam, with email added (not selected there) so an
    // Owner column can be matched by email as well as by exact name.
    User.find({ isActive: true, isDeleted: { $ne: true }, systemMemberships: { $elemMatch: { system: 'CRM', isActive: true } } }).select('_id name email').lean(),
  ]);
  const existingByMobile = new Map();
  const existingByEmail = new Map();
  for (const c of contacts) {
    if (c.mobileE164) existingByMobile.set(c.mobileE164, c);
    if (c.email) existingByEmail.set(c.email, c);
  }
  const categoryKeys = new Map();
  for (const c of categories) {
    categoryKeys.set(c.key, c.key);
    categoryKeys.set(c.labelEn.toLowerCase(), c.key);
    if (c.labelAr) categoryKeys.set(c.labelAr, c.key);
  }
  const teamByName = new Map();
  const teamByEmail = new Map();
  for (const u of team) {
    teamByName.set(String(u.name || '').trim().toLowerCase(), u);
    if (u.email) teamByEmail.set(String(u.email).trim().toLowerCase(), u);
  }
  return { existingByMobile, existingByEmail, categoryKeys, categories, teamByName, teamByEmail };
}

// -------------------------------------------------------------- per-row validation

/**
 * Validates one row already reduced to canonical field values (via cellFor/mapping). Returns
 * { errors, value, mappedKeys, duplicateKey } - `duplicateKey` is { mobileE164?, email? }, the keys
 * this row could collide on (used by the caller to check both the pre-fetched DB snapshot and the
 * rows already handled earlier in this same file).
 */
function validateMappedRow(row, mapping, context) {
  const errors = [];
  const mappedKeys = new Set(Object.keys(mapping).filter(k => mapping[k]));
  const get = key => cellFor(row, mapping, key);

  const nameEn = get('nameEn') || null;
  const nameAr = get('nameAr') || null;
  if (mappedKeys.has('nameEn') || mappedKeys.has('nameAr')) {
    if (!nameEn && !nameAr) errors.push({ column: mapping.nameEn || mapping.nameAr, message: 'Name (English or Arabic) is required.' });
  } else {
    errors.push({ column: null, message: 'Map at least one Name column (English or Arabic).' });
  }

  let mobileE164 = null;
  const mobileRaw = get('mobile');
  if (mobileRaw) {
    mobileE164 = normalizeEgyptianPhone(mobileRaw);
    if (!mobileE164) errors.push({ column: mapping.mobile, value: mobileRaw, message: 'Not a valid Egyptian mobile/WhatsApp number (e.g. 01012345678 or +201012345678).' });
  }

  let email = null;
  const emailRaw = get('email');
  if (emailRaw) {
    email = emailRaw.toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 200) {
      errors.push({ column: mapping.email, value: emailRaw, message: 'Not a valid email address.' });
      email = null;
    }
  }

  const urlFields = [['website', 'Website'], ['linkedin', 'LinkedIn']];
  const urls = {};
  for (const [key, label] of urlFields) {
    const raw = get(key);
    if (raw) {
      if (!URL_PATTERN.test(raw)) errors.push({ column: mapping[key], value: raw, message: `Not a valid ${label} URL.` });
      urls[key] = raw.slice(0, 300);
    } else {
      urls[key] = null;
    }
  }

  let governorate = null;
  const governorateRaw = get('governorate');
  if (governorateRaw) {
    governorate = GOVERNORATE_NAMES_EN.find(g => g.toLowerCase() === governorateRaw.toLowerCase()) || null;
    if (!governorate) errors.push({ column: mapping.governorate, value: governorateRaw, message: `Must be one of: ${GOVERNORATE_NAMES_EN.join(', ')}.` });
  }

  let leadSource = null;
  const leadSourceRaw = get('leadSource');
  if (leadSourceRaw) {
    leadSource = CONTACT_LEAD_SOURCES.find(s => s.toLowerCase() === leadSourceRaw.toLowerCase()) || null;
    if (!leadSource) errors.push({ column: mapping.leadSource, value: leadSourceRaw, message: `Must be one of: ${CONTACT_LEAD_SOURCES.join(', ')}.` });
  }

  let category = null;
  const categoryRaw = get('category');
  if (categoryRaw) {
    category = context.categoryKeys.get(categoryRaw.toLowerCase()) || context.categoryKeys.get(categoryRaw) || null;
    if (!category) errors.push({ column: mapping.category, value: categoryRaw, message: `Not a known category. Current list: ${context.categories.map(c => c.labelEn).join(', ')}.` });
  }

  let owner = null;
  const ownerRaw = get('owner');
  if (ownerRaw) {
    const hit = context.teamByEmail.get(ownerRaw.toLowerCase()) || context.teamByName.get(ownerRaw.toLowerCase());
    if (!hit) errors.push({ column: mapping.owner, value: ownerRaw, message: 'Not an active CRM team member - use their exact name or email.' });
    else owner = hit._id;
  }

  const jobTitle = (get('jobTitle') || '').slice(0, 150) || null;
  const officePhone = (get('officePhone') || '').slice(0, 40) || null;
  const city = (get('city') || '').slice(0, 100) || null;
  const notes = (get('notes') || '').slice(0, 5000) || null;
  const companyName = (get('company') || '').trim() || null;
  const tags = mappedKeys.has('tags') ? parseTags(get('tags')) : [];

  if (errors.length) return { errors, value: null, mappedKeys, duplicateKey: null };

  const value = {
    nameEn: nameEn ? nameEn.slice(0, 150) : null,
    nameAr: nameAr ? nameAr.slice(0, 150) : null,
    jobTitle,
    companyName,
    category,
    mobileE164,
    officePhone,
    email,
    website: urls.website,
    linkedin: urls.linkedin,
    city,
    governorate,
    region: resolveRegion(governorate, null),
    leadSource,
    owner,
    tags,
    notes,
  };
  return { errors: [], value, mappedKeys, duplicateKey: { mobileE164, email } };
}

/** Where this row's duplicate target is, if any - checks rows already handled EARLIER in this same
 * file first (chained merge, like the Lead CSV importer's own "repeats within one file merge into
 * the row before it" rule), then the pre-fetched existing-contact snapshot. */
function findDuplicateTarget(duplicateKey, writtenThisRun, context) {
  if (!duplicateKey) return null;
  const { mobileE164, email } = duplicateKey;
  if (mobileE164 && writtenThisRun.byMobile.has(mobileE164)) return { ...writtenThisRun.byMobile.get(mobileE164), source: 'row' };
  if (email && writtenThisRun.byEmail.has(email)) return { ...writtenThisRun.byEmail.get(email), source: 'row' };
  if (mobileE164 && context.existingByMobile.has(mobileE164)) {
    const c = context.existingByMobile.get(mobileE164);
    return { contactId: c._id, name: c.nameEn || c.nameAr || mobileE164, source: 'existing' };
  }
  if (email && context.existingByEmail.has(email)) {
    const c = context.existingByEmail.get(email);
    return { contactId: c._id, name: c.nameEn || c.nameAr || email, source: 'existing' };
  }
  return null;
}

function registerWritten(writtenThisRun, duplicateKey, token) {
  if (duplicateKey.mobileE164) writtenThisRun.byMobile.set(duplicateKey.mobileE164, token);
  if (duplicateKey.email) writtenThisRun.byEmail.set(duplicateKey.email, token);
}

// -------------------------------------------------------------- per-row duplicate resolution override

const DUPLICATE_RESOLUTIONS = ['skip', 'merge', 'update'];

/**
 * Gap-fill (23 Dec 2026): per-row duplicate-resolution override. `duplicateResolution` stays the
 * primary UX (most imports never need this - request section 3's own "the choice to skip, merge or
 * update" is a single, global choice) - `overrides` is a SECONDARY, opt-in map of
 * { [rowNumber]: 'skip'|'merge'|'update' } for the handful of flagged rows an admin wants to handle
 * differently from everyone else. An unknown row number or an invalid resolution value in the map is
 * silently ignored (falls back to the global default) rather than failing the whole import over one
 * bad entry - the same lenient-per-row philosophy services/csvImport/csvImportRunner.js's own
 * commitImport documents ("partial success is normal").
 */
function resolutionForRow(rowNumber, overrides, duplicateResolution) {
  const override = overrides ? overrides[rowNumber] ?? overrides[String(rowNumber)] : undefined;
  return DUPLICATE_RESOLUTIONS.includes(override) ? override : duplicateResolution;
}

// -------------------------------------------------------------- preview (no writes)

/**
 * Parses, maps and validates every row - writes nothing. Duplicate detection runs against both the
 * database and earlier rows of this same file (tokens only, no ids yet).
 *
 * Independent review (23 Dec 2026): this used to also accept `duplicateResolution`/`overrides` and
 * return a per-row `duplicate.resolution` field - removed. The wizard never actually sent either
 * param on the initial preview call (there's nothing to override before a preview exists), so the
 * field was always computed with the hardcoded defaults ('skip', no overrides) regardless of what
 * the admin later chose - a field that looked authoritative but was silently wrong the moment it
 * mattered. The wizard already computes and displays the real per-row action reactively, client-side
 * (`overrides[row] || duplicateResolution` - no round trip needed, since nothing here can change
 * which rows ARE duplicates, only what to do about them). The one place resolution must be correct -
 * commit - already receives `duplicateResolution`/`overrides` directly and is unaffected.
 */
async function previewContactImport(file, mapping) {
  const { headers, rows } = await parseFile(file);
  const context = await fetchContext();
  const writtenThisRun = { byMobile: new Map(), byEmail: new Map() };

  const rowResults = rows.map((row, i) => {
    const rowNumber = i + 2;
    const { errors, value, duplicateKey } = validateMappedRow(row, mapping, context);
    let duplicate = null;
    if (!errors.length) {
      duplicate = findDuplicateTarget(duplicateKey, writtenThisRun, context);
      registerWritten(writtenThisRun, duplicateKey, { contactId: duplicate?.contactId || null, name: value.nameEn || value.nameAr, row: rowNumber });
    }
    return { row: rowNumber, raw: row, errors, value, duplicate };
  });

  const validRows = rowResults.filter(r => r.errors.length === 0);
  const duplicateRows = validRows.filter(r => r.duplicate);
  return {
    headers,
    totalRows: rows.length,
    validCount: validRows.length,
    invalidCount: rowResults.length - validRows.length,
    duplicateCount: duplicateRows.length,
    previewRows: rowResults.slice(0, 50).map(r => ({
      row: r.row,
      data: r.raw,
      errors: r.errors,
      duplicate: r.duplicate ? { name: r.duplicate.name, source: r.duplicate.source } : null,
    })),
    errors: rowResults.filter(r => r.errors.length > 0).map(r => ({ row: r.row, errors: r.errors })),
  };
}

// -------------------------------------------------------------- commit (writes)

/** Deletes a just-created Company if, after a row write failed, no Contact ends up referencing it -
 * the "never leave an orphan Company with no Contact" guard. Safe to call on an EXISTING (not just-
 * created) company too: it only deletes when truly unused, and callers only invoke it for companies
 * THIS row itself created. */
async function cleanupOrphanCompanyIfUnused(companyId) {
  if (!companyId) return;
  const stillUsed = await Contact.exists({ company: companyId });
  if (!stillUsed) await Company.deleteOne({ _id: companyId }).catch(() => {});
}

/** Resolves (find-or-creates) a Company for a row, reporting whether it was newly created this call. */
async function resolveCompanyForWrite(companyName, userId) {
  if (!companyName) return { companyId: null, companyDisplayName: null, createdNew: false };
  const existing = await Company.findOne({ nameKey: companyNameKey(companyName) }).lean();
  if (existing) return { companyId: existing._id, companyDisplayName: existing.name, createdNew: false };
  const created = await findOrCreateCompany(companyName, { userId });
  return { companyId: created._id, companyDisplayName: created.name, createdNew: true };
}

const SCALAR_FIELD_MAP = [
  ['nameEn', 'nameEn'], ['nameAr', 'nameAr'], ['jobTitle', 'jobTitle'], ['category', 'category'],
  ['mobile', 'mobileE164'], ['officePhone', 'officePhone'], ['email', 'email'], ['website', 'website'],
  ['linkedin', 'linkedin'], ['city', 'city'], ['leadSource', 'leadSource'], ['owner', 'owner'], ['notes', 'notes'],
];

/** Row -> brand-new Contact. Row-atomic: a company this row just created is removed again if the
 * Contact write that was supposed to follow it fails - never an orphan company with no contact. */
async function createNewContactSafely(value, mappedKeys, { userId }) {
  let companyInfo = { companyId: null, companyDisplayName: null, createdNew: false };
  try {
    if (mappedKeys.has('company') && value.companyName) {
      companyInfo = await resolveCompanyForWrite(value.companyName, userId);
    }
    const doc = await Contact.create({
      nameEn: value.nameEn, nameAr: value.nameAr, jobTitle: value.jobTitle,
      company: companyInfo.companyId, companyName: companyInfo.companyDisplayName || value.companyName || null,
      category: value.category, mobileE164: value.mobileE164, officePhone: value.officePhone,
      email: value.email, website: value.website, linkedin: value.linkedin, city: value.city,
      governorate: value.governorate, region: value.region, leadSource: value.leadSource,
      owner: value.owner, tags: value.tags, notes: value.notes,
      createdBy: userId, updatedBy: userId,
    });
    return { action: 'created', id: doc._id };
  } catch (err) {
    if (companyInfo.createdNew) await cleanupOrphanCompanyIfUnused(companyInfo.companyId);
    throw err;
  }
}

/** Row -> an EXISTING Contact (the duplicate target), per the chosen resolution strategy. */
async function writeExistingContact(contactId, value, mappedKeys, { duplicateResolution, userId }) {
  const contact = await Contact.findById(contactId);
  if (!contact) return createNewContactSafely(value, mappedKeys, { userId }); // target vanished - create fresh instead of silently dropping the row

  let companyInfo = null;
  try {
    if (mappedKeys.has('company')) {
      const shouldSet = duplicateResolution === 'update' ? true : !contact.company;
      if (shouldSet && value.companyName) {
        companyInfo = await resolveCompanyForWrite(value.companyName, userId);
        contact.company = companyInfo.companyId;
        contact.companyName = companyInfo.companyDisplayName;
      } else if (duplicateResolution === 'update' && !value.companyName) {
        contact.company = null;
        contact.companyName = null;
      }
    }
    for (const [inputKey, field] of SCALAR_FIELD_MAP) {
      if (!mappedKeys.has(inputKey)) continue;
      if (duplicateResolution === 'update') contact[field] = value[field];
      else if (!contact[field] && value[field]) contact[field] = value[field]; // merge: fill empty fields only
    }
    if (mappedKeys.has('governorate')) {
      if (duplicateResolution === 'update' || !contact.governorate) {
        contact.governorate = value.governorate;
        contact.region = value.region;
      }
    }
    if (mappedKeys.has('tags')) {
      contact.tags = duplicateResolution === 'update' ? value.tags : Array.from(new Set([...(contact.tags || []), ...value.tags]));
    }
    contact.updatedBy = userId;
    await contact.save();
    return { action: 'updated', id: contact._id };
  } catch (err) {
    if (companyInfo?.createdNew) await cleanupOrphanCompanyIfUnused(companyInfo.companyId);
    throw err;
  }
}

/**
 * Re-parses and re-validates the file from scratch (never trusts a prior preview call - this
 * codebase's established import-safety rule, see services/csvImport/csvImportRunner.js's own header
 * comment), then writes one row at a time. `duplicateResolution`: 'skip' | 'merge' | 'update' - the
 * GLOBAL default (request section 3: "the choice to skip, merge or update"), applied to every
 * duplicate row EXCEPT one named in `overrides` (see resolutionForRow above) - a row with no
 * duplicate is always created, regardless of either setting.
 */
async function commitContactImport(file, mapping, { duplicateResolution = 'skip', overrides = {}, userId = null, fileName = null } = {}) {
  if (!DUPLICATE_RESOLUTIONS.includes(duplicateResolution)) throw new ApiError('Invalid duplicate-resolution choice.', 400);
  const { rows } = await parseFile(file);
  const context = await fetchContext();
  const writtenThisRun = { byMobile: new Map(), byEmail: new Map() };

  const created = [];
  const updated = [];
  const skipped = [];
  const failed = [];
  let overrideCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const rowNumber = i + 2;
    const { errors, value, mappedKeys, duplicateKey } = validateMappedRow(rows[i], mapping, context);
    if (errors.length) {
      failed.push({ row: rowNumber, errors });
      continue;
    }
    const duplicate = findDuplicateTarget(duplicateKey, writtenThisRun, context);
    const rowResolution = duplicate ? resolutionForRow(rowNumber, overrides, duplicateResolution) : duplicateResolution;
    if (duplicate && rowResolution !== duplicateResolution) overrideCount += 1;
    try {
      let result;
      if (duplicate && rowResolution === 'skip') {
        result = { action: 'skipped', id: duplicate.contactId };
      } else if (duplicate) {
        result = await writeExistingContact(duplicate.contactId, value, mappedKeys, { duplicateResolution: rowResolution, userId });
      } else {
        result = await createNewContactSafely(value, mappedKeys, { userId });
      }
      registerWritten(writtenThisRun, duplicateKey, { contactId: result.id, name: value.nameEn || value.nameAr, row: rowNumber });
      if (result.action === 'created') created.push({ row: rowNumber, id: result.id });
      else if (result.action === 'updated') updated.push({ row: rowNumber, id: result.id });
      else skipped.push({ row: rowNumber, message: 'Duplicate of an existing contact - skipped per the chosen import setting.' });
    } catch (err) {
      failed.push({ row: rowNumber, errors: [{ message: err?.operational ? err.message : 'This row could not be saved due to an unexpected error.' }] });
    }
  }

  await ContactImportLog.create({
    fileName,
    totalRows: rows.length,
    createdCount: created.length,
    updatedCount: updated.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    duplicateResolution,
    overrideCount,
    importedBy: userId,
    rowErrors: failed.slice(0, 100).map(f => ({ row: f.row, message: f.errors.map(e => e.message).join('; ').slice(0, 500) })),
  });

  return { created, updated, skipped, failed, totalRows: rows.length };
}

async function importHistory(limit = 50) {
  return ContactImportLog.find({}).sort({ createdAt: -1 }).limit(limit).lean();
}

// -------------------------------------------------------------- .xlsx template (gap-fill, 23 Dec 2026)

// 1 -> 'A', 27 -> 'AA'. A plain, dependency-free column-index -> letter conversion (the `xlsx`
// package used everywhere else in this file is the free/community SheetJS build, confirmed by
// inspecting node_modules/xlsx/xlsx.js - it has NO write path for data validation at all, only a
// read one; writing a REAL Excel dropdown needs `exceljs`, already a direct dependency of this
// backend and already used elsewhere for .xlsx exports, e.g. services/commercial/boqExportService.js
// - so the .xlsx TEMPLATE below is built with that library instead, while every actual import
// parse/preview/commit above keeps using `xlsx`, completely unchanged).
function columnLetter(oneBasedIndex) {
  let n = oneBasedIndex;
  let letters = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Request section 3: "Downloadable import template with the fields above." The existing .csv
 * template (controller/import/crmContactImportController.js#sampleCrmContacts, from
 * utils/validators/import/crmContactImportSchema.js's static `headers`/`exampleRow`) stays exactly
 * as it was - this is an ADDITIONAL, preferred .xlsx option with real Excel dropdown validation on
 * the three columns that have a fixed vocabulary (Category, Governorate, LeadSource), so a column
 * mapping error from a typo'd value ("Cliant" instead of "Client") is caught by Excel itself before
 * the file is ever uploaded.
 *
 * The dropdown lists are LIVE, never hardcoded strings baked into this file: Category comes from
 * contactCategoryService.js#listCategories (active only - the same set a real import row would be
 * accepted against, see validateMappedRow's own `context.categoryKeys` above), Governorate/
 * LeadSource from the same utils/crm/constants.js / contactConstants.js single-source-of-truth
 * constants the live validator itself checks every row against - so this template can never drift
 * out of sync with Settings or a future vocabulary change without ALSO needing a second edit here.
 *
 * The lists themselves live on a hidden "Lists" sheet (standard Excel technique for a dropdown whose
 * backing values shouldn't clutter the sheet a user actually fills in) - `hidden`, not `veryHidden`,
 * so a curious admin can still right-click "Unhide" to see exactly where the choices came from.
 */
async function buildContactImportXlsxTemplate() {
  // eslint-disable-next-line global-require -- lazy: keeps exceljs's load cost out of every normal
  // parse/preview/commit call, which never needs it.
  const ExcelJS = require('exceljs');
  // eslint-disable-next-line global-require -- avoids a require cycle at module load (this file is
  // already required BY the controller that would otherwise need the schema first).
  const schema = require('../../utils/validators/import/crmContactImportSchema');

  const categories = await listCategories({ includeInactive: false });
  const categoryLabels = categories.map(c => c.labelEn);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Reservia CRM';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Contacts');
  sheet.columns = schema.headers.map(header => ({ header, key: header, width: Math.max(14, header.length + 6) }));
  sheet.getRow(1).font = { bold: true };
  sheet.addRow(Object.fromEntries(schema.headers.map((header, i) => [header, schema.exampleRow[i]])));

  const listsSheet = workbook.addWorksheet('Lists', { state: 'hidden' });
  const lists = [
    { header: 'Category', values: categoryLabels },
    { header: 'Governorate', values: GOVERNORATE_NAMES_EN },
    { header: 'LeadSource', values: CONTACT_LEAD_SOURCES },
  ];
  lists.forEach((list, colIndex) => {
    const col = colIndex + 1;
    listsSheet.getCell(1, col).value = list.header;
    list.values.forEach((value, i) => {
      listsSheet.getCell(i + 2, col).value = value;
    });
  });

  // One dropdown per list, pointed at the column mapped to the SAME `schema.headers` name - never a
  // hardcoded column letter on the Contacts sheet, so reordering `schema.headers` can never silently
  // misalign a dropdown onto the wrong column.
  lists.forEach((list, colIndex) => {
    const targetColumnIndex = schema.headers.indexOf(list.header) + 1; // 1-based; 0 if not found
    if (!targetColumnIndex || !list.values.length) return;
    const targetLetter = columnLetter(targetColumnIndex);
    const listsLetter = columnLetter(colIndex + 1);
    sheet.dataValidations.add(`${targetLetter}2:${targetLetter}1000`, {
      type: 'list',
      allowBlank: true,
      formulae: [`Lists!$${listsLetter}$2:$${listsLetter}$${list.values.length + 1}`],
      showErrorMessage: true,
      errorStyle: 'warning',
      errorTitle: 'Not in the list',
      error: `Choose a value from the dropdown, or leave this column blank - see the "${list.header}" column's own rules in the format guide.`,
    });
  });

  return workbook.xlsx.writeBuffer();
}

module.exports = {
  CANONICAL_FIELDS,
  suggestMapping,
  parseFile,
  previewContactImport,
  commitContactImport,
  importHistory,
  buildContactImportXlsxTemplate,
};
