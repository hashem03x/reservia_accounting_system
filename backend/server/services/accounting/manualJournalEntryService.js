const JournalEntry = require('../../models/accounting/journalEntryModel');
const ApiError = require('../../utils/apiError');
const { getNextJournalEntryNumber } = require('./journalEntryNumberService');
const { applyEntryProjectToLines } = require('./journalEntryProjectService');
const { resolveEntryCurrency } = require('./currencyService');
const { applyCurrencyToLines } = require('./journalEntryCurrencyService');

// Creating and posting a MANUAL journal entry, moved unchanged from journalEntryController.js so the
// approval workflow (services/workflow/workflowModules.js) runs the same code as the endpoints. Both
// take an optional transaction `session`. Request validation (createJournalEntryValidators) is the
// caller's job, exactly as before.

async function createManualJournalEntry(input, { userId, session } = {}) {
  // `project` is guaranteed either present-and-valid, or absent-and-the-user-is-authorized for a
  // "General" entry (journalEntries:createGeneral) by createJournalEntryValidators (RULE 2) by the
  // time this handler runs - never silently defaulted to null here.
  const { date, description, reference, project, classification, lines, currency, exchangeRate } = input;

  // Transaction currency + applied rate, resolved and validated server-side (an omitted rate gets
  // the currency's rate effective on the entry date). Line amounts in the request are in that
  // currency and are converted to EGP here - see journalEntryCurrencyService.js.
  const entryCurrency = await resolveEntryCurrency({ currency, exchangeRate, date: date || new Date() });
  const convertedLines = applyCurrencyToLines(lines || [], entryCurrency);

  const entryNumber = await getNextJournalEntryNumber(session);
  // Manual journal entries always start as a draft - posting is a separate, explicit action
  // (POST /:id/post). Any `status` sent in the body is ignored. The balance check (RULE 1) is
  // enforced unconditionally for every status by the model's own pre('save') hook - drafts are not
  // exempt.
  const entry = new JournalEntry({
    entryNumber,
    date,
    description,
    reference,
    project,
    // Explicit Project / G&A choice (validated by createJournalEntryValidators#classificationRule);
    // a request with a project and no classification is a Project entry.
    classification: classification || (project ? 'project' : null),
    // Every line gets the entry's Project and that Project's real Project Number (a client-typed
    // projectNumber is never trusted) - see journalEntryProjectService.js.
    lines: await applyEntryProjectToLines({ project, lines: convertedLines }),
    currency: entryCurrency.code,
    currencyUnitsPerBase: entryCurrency.unitsPerBase,
    source: 'manual',
    status: 'draft',
    createdBy: userId,
  });
  // Journal Entry Project / General selection: the validator already verified the user holds
  // journalEntries:createGeneral when `project` is absent - signal that to the model's own
  // backstop (journalEntryModel.js) via $locals, never persisted, never settable from the request
  // body itself.
  if (!project) entry.$locals.generalEntryAuthorized = true;
  await entry.save({ session });
  return entry;
}

async function postManualJournalEntry(id, { userId, session } = {}) {
  const entry = await JournalEntry.findById(id).session(session || null);
  if (!entry) throw new ApiError('No journal entry found with that id', 404);

  if (entry.status !== 'draft') {
    throw new ApiError('Only draft journal entries can be posted.', 400);
  }
  if (entry.lines.length < 2) {
    throw new ApiError('A journal entry must have at least two lines to be posted.', 400);
  }
  if (Math.round(entry.totalDebit * 100) !== Math.round(entry.totalCredit * 100)) {
    throw new ApiError('Journal entry cannot be posted because total debit does not equal total credit.', 400);
  }

  entry.status = 'posted';
  entry.postedBy = userId;
  entry.postedAt = new Date();
  await entry.save({ session });
  return entry;
}

module.exports = { createManualJournalEntry, postManualJournalEntry };
