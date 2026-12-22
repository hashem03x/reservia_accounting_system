const { CONTACT_LEAD_SOURCES } = require('../../crm/contactConstants');
const { GOVERNORATE_NAMES_EN } = require('../../crm/constants');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3: "Downloadable import
// template with the fields above... Column mapping step for sheets with different headings").
//
// Unlike every other `utils/validators/import/*ImportSchema.js` file, this module is NOT consumed
// by services/csvImport/csvImportRunner.js - the Contacts import has its own dedicated pipeline
// (services/crm/contactImportService.js), because it needs things the shared runner was never built
// for: .xlsx AND .csv, an explicit column-MAPPING step (a sheet with different headings is expected,
// not just tolerated via a few hardcoded aliases), and duplicate-resolution choices (skip/merge/
// update) rather than a hard reject. Modifying csvImportRunner.js to grow all of that would risk the
// 7+ other importers that already depend on its simpler preview/commit contract - see
// contactImportService.js's own header comment.
//
// This file exists only so the Contacts import can reuse the SAME generic, already-tested
// utils/csvImport/formatGuide.js (`formatGuideHandler`) and utils/exportToCsv.js (the template
// download) every other importer uses - both only need `headers`/`fieldSpecs`/`exampleRow`, nothing
// pipeline-specific. `requiredHeaders` is deliberately empty: the import's own column-mapping step
// means a column may arrive under ANY heading (or be entirely absent and mapped to "do not import"),
// so there is no fixed "this header must be present" rule the way there is for the lead importer's
// fixed-header file.

exports.headers = ['NameEN', 'NameAR', 'JobTitle', 'Company', 'Category', 'Mobile', 'OfficePhone', 'Email', 'Website', 'LinkedIn', 'City', 'Governorate', 'LeadSource', 'Owner', 'Tags', 'Notes'];

exports.requiredHeaders = [];

exports.exampleRow = [
  'Ahmed Samir',
  'أحمد سمير',
  'Procurement Manager',
  'Delta Solar Partners',
  'Client',
  '01012345678',
  '0223456789',
  'ahmed@example.com',
  'https://example.com',
  'https://linkedin.com/in/ahmedsamir',
  'Cairo',
  'Cairo',
  'Referral',
  'Mona Khaled',
  'VIP, Rooftop',
  'Met at the Cairo ICT trade fair.',
];

exports.fieldSpecs = [
  { column: 'NameEN', required: 'conditional', description: 'Contact name in English - NameEN or NameAR must be given.', format: 'Text', maxLength: 150, example: 'Ahmed Samir' },
  { column: 'NameAR', required: 'conditional', description: 'Contact name in Arabic - NameEN or NameAR must be given.', format: 'Text', maxLength: 150, example: 'أحمد سمير' },
  { column: 'JobTitle', required: 'no', description: 'Job title.', format: 'Text', maxLength: 150, example: 'Procurement Manager' },
  { column: 'Company', required: 'no', description: 'Company name - linked to an existing company record of the same name where one exists, else a new one is created.', format: 'Text', maxLength: 200, example: 'Delta Solar Partners' },
  { column: 'Category', required: 'no', description: 'One of the CRM\'s contact categories (ask an admin for the current list - it is editable).', format: 'e.g. Client, Prospect, Supplier, Dealer / Well Driller, Partner, Consultant, Government / Authority, Media, Other', example: 'Client' },
  { column: 'Mobile', required: 'no', description: 'Mobile / WhatsApp number - used to detect duplicate contacts.', format: 'Egyptian mobile (01XXXXXXXXX) or with +20/20/00 prefix', example: '01012345678' },
  { column: 'OfficePhone', required: 'no', description: 'Office / landline phone.', format: 'Text', maxLength: 40, example: '0223456789' },
  { column: 'Email', required: 'no', description: 'Email address - used to detect duplicate contacts.', format: 'name@domain', maxLength: 200, example: 'ahmed@example.com' },
  { column: 'Website', required: 'no', description: 'Company or personal website.', format: 'URL', maxLength: 300, example: 'https://example.com' },
  { column: 'LinkedIn', required: 'no', description: 'LinkedIn profile URL.', format: 'URL', maxLength: 300, example: 'https://linkedin.com/in/ahmedsamir' },
  { column: 'City', required: 'no', description: 'City.', format: 'Text', maxLength: 100, example: 'Cairo' },
  { column: 'Governorate', required: 'no', description: 'Governorate - decides the Deal Engine region automatically.', format: `One of: ${GOVERNORATE_NAMES_EN.join(', ')}`, example: 'Cairo' },
  { column: 'LeadSource', required: 'no', description: 'How this contact was first reached.', format: `One of: ${CONTACT_LEAD_SOURCES.join(', ')}`, example: 'Referral' },
  { column: 'Owner', required: 'no', description: 'The Reservia staff member responsible - exact name or email of an active CRM team member.', format: 'Text (name or email)', example: 'Mona Khaled' },
  { column: 'Tags', required: 'no', description: 'Free-form labels, comma or semicolon separated.', format: 'Text', example: 'VIP, Rooftop' },
  { column: 'Notes', required: 'no', description: 'Free text notes.', format: 'Text', maxLength: 5000, example: 'Met at the Cairo ICT trade fair.' },
];
