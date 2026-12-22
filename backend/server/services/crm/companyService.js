'use strict';

const Company = require('../../models/crm/companyModel');
const { companyNameKey } = require('../../utils/crm/contactConstants');

// Reservia CRM Contacts tab - "Company: free text, linked to company record where it exists" and
// "avoid duplicates" (Developer Request section 1 / the design brief). One place every Contact
// write path (manual create/edit, the import pipeline, the auto-create-from-lead hook) resolves a
// typed company name through, so "Delta Solar" and "delta   solar" always end up the SAME
// CrmCompany document rather than two near-identical free-text rows.
//
// find-or-create via the unique index on `nameKey`, not a find-then-create race: two concurrent
// requests for a brand-new company name both attempt `Company.create`; the loser's unique-key
// violation (code 11000) is caught and it simply re-fetches the winner's document - the exact same
// pattern leadModel.js's own header comment documents for phoneE164, applied here without needing a
// session/transaction (this codebase's local dev Mongo is a non-replica-set standalone - no
// multi-document transactions are available, so every write here is intentionally a single-document
// operation).
async function findOrCreateCompany(name, { userId = null } = {}) {
  const trimmed = String(name || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  const nameKey = companyNameKey(trimmed);
  const existing = await Company.findOne({ nameKey });
  if (existing) return existing;
  try {
    return await Company.create({ name: trimmed, createdBy: userId });
  } catch (err) {
    if (err?.code === 11000) {
      const winner = await Company.findOne({ nameKey });
      if (winner) return winner;
    }
    throw err;
  }
}

/** Typeahead for the Contact form's Company field - active companies whose name contains `q`. */
async function searchCompanies(q, limit = 10) {
  const filter = { archived: { $ne: true } };
  if (q) filter.name = { $regex: String(q).trim().slice(0, 100), $options: 'i' };
  return Company.find(filter).select('_id name website').sort({ name: 1 }).limit(limit).lean();
}

module.exports = { findOrCreateCompany, searchCompanies };
