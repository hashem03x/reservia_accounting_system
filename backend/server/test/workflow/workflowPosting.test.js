const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// Posting through a workflow, for every module. The rule under test: the workflow's Post runs the
// module's EXISTING service, so the document, its journal entries, stock and balances are exactly what
// the normal endpoint produces - once, or not at all. Each module is posted directly (no workflow) and
// through a workflow, and the two results are compared.

const URI = process.env.TEST_DB_URI ? process.env.TEST_DB_URI.replace(/\/([^/?]+)(\?|$)/, '/$1_wf_post$2') : null;
const maybe = URI ? test : test.skip;
const F = require('./fixtures');
const { M, A, U, D, call, must, standardStages, activate, start, act, expenseData, linesOf, person } = F;

before(async () => URI && F.setup(URI));
after(async () => URI && F.teardown());
beforeEach(async () => URI && F.reset());

const entriesOf = async id => {
  const rows = await M.JournalEntry.collection.find({ $or: [{ sourceId: id }, { triggeredBySalesOrder: id }, { _id: id }] }).sort({ entryNumber: 1 }).toArray();
  return rows.map(e => ({ action: e.accountingAction, status: e.status, description: e.description, lines: linesOf(e), parties: e.lines.map(l => l.partyNumber ?? null), projects: e.lines.map(l => l.projectNumber ?? null) }));
};
const balances = async () => ({
  vendor: (await M.Vendor.collection.findOne({ _id: D.vendor._id })).balance || 0,
  customer: (await M.User.collection.findOne({ _id: D.customer._id })).balance || 0,
  panel: (await M.Product.collection.findOne({ _id: D.panel._id })).stock[0].quantity,
});
const delta = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, Math.round((b[k] - a[k]) * 100) / 100]));

/** Walks a document from entry to the posting stage. */
async function toPosting(moduleKey, data, creator = U.clerk) {
  let doc = await must(start(creator, moduleKey, data, 'complete'));
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'approve'));
  assert.equal(doc.currentStage, 'posting');
  return doc;
}

const salesData = (extra = {}) => ({ customer: String(D.customer._id), warehouse: String(D.warehouse._id), project: String(D.project._id), isPrepaid: false, vatPercentage: 14, withholdingTaxPercentage: 1, items: [{ product: String(D.panel._id), unitPrice: 2000, itemDiscount: { type: 'percentage', value: 10 }, starterQuantity: 5 }], ...extra });
const poData = (extra = {}) => ({ vendorId: String(D.vendor._id), project: String(D.project._id), vatPercentage: 14, issueDate: '2026-09-01', items: [{ product: String(D.steel._id), quantity: 10, unitPrice: 100, unit: 'bar' }], notes: 'For the villa', ...extra });
const jeData = (extra = {}) => ({ date: '2026-09-10', description: 'Rent accrual', reference: 'ACC-9', project: String(D.project._id), classification: 'project', lines: [{ account: String(A.rent._id), description: 'Rent', debit: 750, credit: 0 }, { account: String(A.bank._id), description: 'Bank', debit: 0, credit: 750 }], ...extra });

async function openPo(quantity = 10) {
  const created = await must(call(U.clerk, 'POST', '/requisitions', poData({ items: [{ product: String(D.steel._id), quantity, unitPrice: 100, unit: 'bar' }] })));
  return must(call(U.admin, 'POST', `/requisitions/${created._id}/open`));
}
const invoiceData = (po, quantity = 10) => ({ vendorId: String(D.vendor._id), warehouseId: String(D.warehouse._id), project: String(D.project._id), requisition: String(po._id), vatPercentage: 14, withholdingTaxPercentage: 1, items: [{ productId: String(D.steel._id), unitPrice: 100, starterQuantity: quantity }] });

maybe('expense: same journal entry, VAT and vendor balance as a direct expense; recorded as entered by the creator', async () => {
  const before0 = await balances();
  const direct = await must(call(U.clerk, 'POST', '/expenses', expenseData()));
  const afterDirect = await balances();
  await activate('expense', standardStages());
  const doc = await must(act(U.poster, await toPosting('expense', expenseData()), 'post'));
  const afterWorkflow = await balances();

  const directId = (await M.Expense.collection.findOne({ _id: new M.Expense.base.Types.ObjectId(direct._id) }))._id;
  const viaId = (await M.Expense.collection.findOne({ _id: new M.Expense.base.Types.ObjectId(doc.documentId) }))._id;
  const [a, b] = [await entriesOf(directId), await entriesOf(viaId)];
  assert.equal(a.length, 1);
  assert.deepEqual(b, a);
  assert.deepEqual(b[0].lines, [['inputVat', 1400, 0], ['rent', 10000, 0], ['suppliers', 0, 11400]]);
  assert.deepEqual(delta(afterDirect, afterWorkflow), delta(before0, afterDirect));
  const stored = await M.Expense.collection.findOne({ _id: viaId });
  assert.equal(String(stored.createdBy), String(U.clerk._id));
  assert.equal(String((await M.WorkflowInstance.findById(doc._id)).postedBy), String(U.poster._id));
  assert.equal(await M.AuditLog.countDocuments({ action: 'workflow.post', entityId: String(viaId) }) || (await M.AuditLog.countDocuments({ action: 'workflow.post' })), 1);
});

maybe('sales order: same journal entries, stock and customer balance as a direct one, in the project; created only at Post', async () => {
  const before0 = await balances();
  const direct = await must(call(U.clerk, 'POST', '/sale-orders', salesData()));
  const afterDirect = await balances();
  await activate('salesOrder', standardStages());
  assert.equal((await call(U.admin, 'POST', '/sale-orders', salesData())).status, 409);
  const ready = await toPosting('salesOrder', salesData());
  assert.deepEqual([ready.summary.partyName, ready.summary.projectLabel, ready.summary.amount], ['Delta Builders', 'PRJ001 - Villa', 10170]);
  assert.equal(await M.SalesOrder.countDocuments(), 1, 'no second order before Post');
  assert.deepEqual(await balances(), afterDirect);
  const doc = await must(act(U.poster, ready, 'post'));

  const orders = await M.SalesOrder.collection.find().sort({ createdAt: 1 }).toArray();
  assert.equal(orders.length, 2);
  const pick = o => ({ total: o.totalAmount, vat: o.vatAmount, wht: o.withholdingTaxAmount, grand: o.grandTotal, project: String(o.project), customer: String(o.customer), createdBy: String(o.createdBy), employee: String(o.employee) });
  assert.deepEqual(pick(orders[1]), pick(orders[0]));
  assert.equal(doc.documentNumber, orders[1].code);
  // The revenue entry's text names the project's progress before and after it, which moves on with each order.
  const strip = rows => rows.map(r => ({ ...r, description: (r.description || '').replace(/\d{4,}|\([^)]*%[^)]*\)/g, '#') }));
  const [a, b] = [await entriesOf(orders[0]._id), await entriesOf(orders[1]._id)];
  assert.ok(a.length >= 1);
  assert.deepEqual(strip(b), strip(a));
  assert.equal(doc.journalEntries.length, b.length);
  assert.deepEqual(delta(afterDirect, await balances()), delta(before0, afterDirect));
  assert.ok(direct._id);
});

maybe('purchase order: a real draft from its first completed stage, edited and opened only through the workflow, then invoiceable as always; no journal entry', async () => {
  const stages = standardStages(U.md);
  stages[1].allowEditing = true;
  stages[1].access[0].actions.push('edit');
  await activate('purchaseOrder', stages);
  assert.equal((await call(U.admin, 'POST', '/requisitions', poData())).status, 409);
  let doc = await must(start(U.clerk, 'purchaseOrder', poData(), 'complete'));
  const url = `/requisitions/${doc.documentId}`;
  const draft = await must(call(U.clerk, 'GET', url));
  assert.deepEqual([draft.status, draft.code, draft.amount], ['draft', doc.documentNumber, 1000]);

  // The normal endpoints cannot go around it.
  for (const [method, path, body] of [['PATCH', url, { notes: 'x' }], ['POST', `${url}/open`, {}], ['POST', `${url}/cancel`, {}]]) assert.equal((await call(U.md, method, path, body)).status, 409, path);
  // The purchase order itself shows its workflow.
  assert.equal((await must(call(U.clerk, 'GET', `/workflow/by-document/purchaseOrder/${doc.documentId}`)))._id, doc._id);

  // An edit at a stage that allows it changes the real draft.
  doc = await must(act(U.poster, doc, 'save', { data: poData({ items: [{ product: String(D.steel._id), quantity: 12, unitPrice: 100, unit: 'bar' }] }) }));
  assert.equal(doc.summary.amount, 1200);
  assert.equal((await must(call(U.clerk, 'GET', url))).amount, 1200);
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'approve'));
  doc = await must(act(U.md, doc, 'post'));
  assert.equal(doc.status, 'posted');
  assert.equal((await must(call(U.clerk, 'GET', url))).status, 'open');
  assert.equal(await M.Requisition.countDocuments(), 1);
  assert.equal(await M.JournalEntry.countDocuments(), 0);
  const invoice = await call(U.clerk, 'POST', '/purchaseOrder', invoiceData({ _id: doc.documentId }, 12));
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
});

maybe('purchase order: the existing rule stays - the creator cannot open their own; cancelling cancels the draft', async () => {
  const stages = standardStages(U.md);
  stages[0].access.push(person(U.md, 'edit', 'complete'));
  await activate('purchaseOrder', stages);
  let own = await must(start(U.md, 'purchaseOrder', poData(), 'complete'));
  own = await must(act(U.reviewer, own, 'complete'));
  own = await must(act(U.approver, own, 'approve'));
  assert.equal((await act(U.md, own, 'post')).status, 403);
  assert.equal((await must(call(U.md, 'GET', `/requisitions/${own.documentId}`))).status, 'draft');
  const cancelled = await must(act(U.admin, own, 'cancel', { comment: 'Not needed' }));
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await must(call(U.md, 'GET', `/requisitions/${own.documentId}`))).status, 'cancelled');
});

maybe('existing draft purchase orders: still opened the normal way, or sent to the workflow', async () => {
  const a = await must(call(U.clerk, 'POST', '/requisitions', poData()));
  const b = await must(call(U.clerk, 'POST', '/requisitions', poData()));
  await activate('purchaseOrder', standardStages(U.md));
  assert.equal((await call(U.admin, 'POST', `/requisitions/${a._id}/open`)).status, 200);
  assert.equal((await call(U.reviewer, 'POST', '/workflow/adopt', { module: 'purchaseOrder', documentId: b._id })).status, 403);
  const doc = await must(call(U.clerk, 'POST', '/workflow/adopt', { module: 'purchaseOrder', documentId: b._id }));
  assert.deepEqual([doc.currentStage, doc.documentNumber, doc.createdBy.name], ['entry', b.code, 'Clara Clerk']);
  assert.equal((await call(U.admin, 'POST', `/requisitions/${b._id}/open`)).status, 409);
  assert.equal((await must(act(U.clerk, doc, 'complete'))).currentStage, 'review');
  assert.equal((await call(U.clerk, 'POST', '/workflow/adopt', { module: 'purchaseOrder', documentId: a._id })).status, 409, 'an open one cannot enter');

  // One the Deal Engine raises while the workflow is active enters it by itself.
  const raised = await M.Requisition.create({ vendorId: D.vendor._id, project: D.project._id, items: [{ product: D.steel._id, description: 'Deal line', quantity: 1, unitPrice: 0 }] });
  assert.equal((await call(U.admin, 'POST', `/requisitions/${raised._id}/open`)).status, 409, 'cannot be opened outside it');
  await require('../../services/workflow/workflowIntegration').submitToWorkflow(raised._id, U.clerk);
  assert.equal((await must(call(U.clerk, 'GET', `/workflow/by-document/purchaseOrder/${raised._id}`))).currentStage, 'entry');
});

maybe('purchase invoice: same journal entries, vendor balance and order allocation as a direct one; the PDF follows it', async () => {
  const po1 = await openPo();
  const po2 = await openPo();
  const before0 = await balances();
  await must(call(U.clerk, 'POST', '/purchaseOrder', invoiceData(po1)));
  const afterDirect = await balances();
  await activate('purchaseInvoice', standardStages());
  assert.equal((await call(U.admin, 'POST', '/purchaseOrder', invoiceData(po2))).status, 409);
  let doc = await must(start(U.clerk, 'purchaseInvoice', invoiceData(po2)));
  const form = new FormData();
  form.append('files', new Blob(['%PDF-1.4 supplier invoice'], { type: 'application/pdf' }), 'invoice.pdf');
  await must(call(U.clerk, 'POST', `/workflow/instances/${doc._id}/attachments`, form));
  doc = await must(act(U.clerk, doc, 'complete'));
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'approve'));
  doc = await must(act(U.poster, doc, 'post'));

  const invoices = await M.PurchaseOrder.collection.find().sort({ createdAt: 1 }).toArray();
  assert.equal(invoices.length, 2);
  const strip = rows => rows.map(r => ({ ...r, description: (r.description || '').replace(/[A-Z0-9-]*\d{4,}/g, '#') }));
  const [a, b] = [await entriesOf(invoices[0]._id), await entriesOf(invoices[1]._id)];
  assert.ok(a.length >= 1);
  assert.deepEqual(strip(b), strip(a));
  assert.deepEqual(delta(afterDirect, await balances()), delta(before0, afterDirect));
  const [r1, r2] = await Promise.all([po1, po2].map(p => M.Requisition.collection.findOne({ _id: new M.Requisition.base.Types.ObjectId(p._id) })));
  assert.equal(r2.invoicedAmount, r1.invoicedAmount);
  assert.equal(await M.Attachment.countDocuments({ ownerType: 'PurchaseOrder', owner: invoices[1]._id }), 1);
});

maybe('journal entry: an entry is drafted, approved and posted once, with the creator and the poster on it', async () => {
  await activate('journalEntry', standardStages());
  assert.equal((await call(U.admin, 'POST', '/journal-entries', jeData())).status, 409);
  const unbalanced = await start(U.clerk, 'journalEntry', jeData({ lines: [{ account: String(A.rent._id), description: 'Rent', debit: 750, credit: 0 }] }), 'complete');
  assert.equal(unbalanced.status, 400);
  assert.match(unbalanced.body.message, /not balanced/);
  const ready = await toPosting('journalEntry', jeData());
  assert.equal(await M.JournalEntry.countDocuments(), 0);
  const doc = await must(act(U.poster, ready, 'post'));
  const entry = await M.JournalEntry.collection.findOne({});
  assert.deepEqual([entry.status, String(entry.createdBy), String(entry.postedBy), entry.totalDebit], ['posted', String(U.clerk._id), String(U.poster._id), 750]);
  assert.deepEqual(linesOf(entry), [['bank', 0, 750], ['rent', 750, 0]]);
  assert.equal(doc.documentNumber, String(entry.entryNumber));
  // G&A entries keep needing their own permission - the CREATOR's.
  await M.User.updateOne({ _id: U.clerk2._id }, { $set: { permissions: [{ resource: 'journalEntries', actions: ['create', 'read', 'update'] }] } });
  const ga = jeData({ project: undefined, classification: 'ga' });
  assert.equal((await start(U.clerk2, 'journalEntry', ga, 'complete')).status, 400);
  assert.equal((await start(U.clerk, 'journalEntry', ga, 'complete')).status, 201);
});

maybe('journal entry drafts that exist when the workflow starts can still be posted, not edited', async () => {
  const draft = await must(call(U.clerk, 'POST', '/journal-entries', jeData()));
  await activate('journalEntry', standardStages());
  assert.equal((await call(U.clerk, 'PATCH', `/journal-entries/${draft._id}`, { description: 'x' })).status, 409);
  assert.equal((await call(U.clerk, 'POST', `/journal-entries/${draft._id}/post`)).status, 200);
});

maybe('a posting that fails leaves nothing behind: no document, no entry, no stock change; the reason is kept and Post can be tried again', async () => {
  await activate('salesOrder', standardStages());
  const ready = await toPosting('salesOrder', salesData());
  const before0 = await balances();
  // The ledger account the revenue entry needs is missing: the order itself is written, then its journal entry fails.
  await M.ChartOfAccount.collection.updateOne({ _id: A.ar._id }, { $set: { code: 'MISSING' } });
  let res;
  try {
    res = await act(U.poster, ready, 'post');
  } finally {
    await M.ChartOfAccount.collection.updateOne({ _id: A.ar._id }, { $set: { code: A.ar.code } });
  }
  assert.ok(res.status >= 400, JSON.stringify(res.body).slice(0, 300));
  assert.deepEqual([await M.SalesOrder.countDocuments(), await M.JournalEntry.countDocuments()], [0, 0]);
  assert.deepEqual(await balances(), before0);
  let doc = await must(call(U.poster, 'GET', `/workflow/instances/${ready._id}`));
  assert.deepEqual([doc.status, doc.currentStage, doc.revision, doc.documentId], ['active', 'posting', ready.revision, null]);
  assert.ok(doc.lastPostError.message);
  assert.ok((await must(call(U.admin, 'GET', `/workflow/instances/${ready._id}/history`))).some(h => h.action === 'post_failed'));

  // The cause is fixed: the same document posts, once.
  doc = await must(act(U.poster, doc, 'post'));
  assert.deepEqual([doc.status, doc.lastPostError], ['posted', null]);
  assert.equal(await M.SalesOrder.countDocuments(), 1);
});

maybe('a closed accounting account at posting time is refused by the existing validation, not bypassed', async () => {
  await activate('expense', standardStages());
  const ready = await toPosting('expense', expenseData());
  await M.ChartOfAccount.collection.updateOne({ _id: A.rent._id }, { $set: { isActive: false } });
  try {
    const res = await act(U.poster, ready, 'post');
    assert.equal(res.status, 400);
    assert.match(res.body.message, /active Chart of Accounts expense account/);
    assert.equal(await M.Expense.countDocuments(), 0);
  } finally {
    await M.ChartOfAccount.collection.updateOne({ _id: A.rent._id }, { $set: { isActive: true } });
  }
});

maybe('imports that would create documents around an active workflow are refused; the module without one is untouched', async () => {
  await activate('salesOrder', standardStages());
  const form = () => {
    const f = new FormData();
    f.append('file', new Blob(['a,b'], { type: 'text/csv' }), 'x.csv');
    return f;
  };
  assert.equal((await call(U.admin, 'POST', '/import/sales-invoices/commit', form())).status, 409);
  assert.notEqual((await call(U.admin, 'POST', '/import/purchase-orders/commit', form())).status, 409);
  assert.equal((await call(U.clerk, 'POST', '/expenses', expenseData())).status, 201, 'expenses have no workflow');
});

maybe('a client cannot smuggle fields or operators into the document', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', { ...expenseData(), createdBy: String(U.admin._id), paidAmount: 999999, journalEntry: 'x', $where: '1', payment: { $gt: '' } }, 'complete'));
  const stored = await M.WorkflowInstance.findById(doc._id).lean();
  assert.ok(!('createdBy' in stored.draft) && !('paidAmount' in stored.draft) && !('$where' in stored.draft) && !('$gt' in (stored.draft.payment || {})));
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'approve'));
  doc = await must(act(U.poster, doc, 'post'));
  const expense = await M.Expense.collection.findOne({});
  assert.deepEqual([expense.paidAmount, String(expense.createdBy)], [0, String(U.clerk._id)]);
});
