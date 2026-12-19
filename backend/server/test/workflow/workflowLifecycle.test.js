const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// Configurable workflows - versions, the document's way through the stages, and who may do what.
// Driven through the real HTTP routes; expenses are the document (workflowPosting.test.js covers the
// posting of every module).

const URI = process.env.TEST_DB_URI ? process.env.TEST_DB_URI.replace(/\/([^/?]+)(\?|$)/, '/$1_wf_life$2') : null;
const maybe = URI ? test : test.skip;
const F = require('./fixtures');
const { M, U, D, call, must, key, role, person, standardStages, activate, start, act, expenseData } = F;

before(async () => URI && F.setup(URI));
after(async () => URI && F.teardown());
beforeEach(async () => URI && F.reset());

const ledger = async () => ({ expenses: await M.Expense.countDocuments(), entries: await M.JournalEntry.countDocuments() });

// ------------------------------------------------------------------ configuration

maybe('off by default: no module has an active workflow and the normal endpoints work as before', async () => {
  const entry = await must(call(U.clerk, 'GET', '/workflow/entry'));
  assert.deepEqual(Object.values(entry).map(e => e.active), [false, false, false, false, false]);
  const created = await call(U.clerk, 'POST', '/expenses', expenseData());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(await ledger(), { expenses: 1, entries: 1 });
});

maybe('a version is created, edited, checked and activated; an active version is locked and only an administrator manages any of it', async () => {
  for (const [method, path] of [['GET', '/workflow/modules'], ['GET', '/workflow/users'], ['POST', '/workflow/definitions']]) assert.equal((await call(U.clerk, method, path, method === 'POST' ? { module: 'expense' } : undefined)).status, 403, path);

  const created = await must(call(U.admin, 'POST', '/workflow/definitions', { module: 'expense', name: 'Expenses 2026' }), 201);
  assert.equal(created.status, 'draft');
  assert.equal(created.version, 1);
  const url = `/workflow/definitions/${created._id}`;

  // Reorder, rename, add and remove - the codes of the stages that stay are kept.
  let saved = await must(call(U.admin, 'PATCH', url, { stages: standardStages() }));
  assert.deepEqual(saved.definition.stages.map(s => [s.order, s.code]), [[1, 'entry'], [2, 'review'], [3, 'approval'], [4, 'posting']]);
  const [entry, review, approval, posting] = standardStages();
  saved = await must(call(U.admin, 'PATCH', url, { stages: [entry, approval, { ...review, name: 'Cost Control' }, { name: 'Purchasing Check', access: [role('operator', 'complete')] }, posting] }));
  assert.deepEqual(saved.definition.stages.map(s => [s.code, s.name]), [['entry', 'Data Entry'], ['approval', 'Management Approval'], ['review', 'Cost Control'], ['purchasing-check', 'Purchasing Check'], ['posting', 'Posting']]);
  saved = await must(call(U.admin, 'PATCH', url, { stages: standardStages() }));
  assert.equal(saved.definition.stages.length, 4);

  // Two administrators editing at once: the second is told to reload.
  assert.equal((await call(U.admin, 'PATCH', url, { name: 'x', updatedAt: '2020-01-01T00:00:00.000Z' })).status, 409);

  const active = await must(call(U.admin, 'POST', `${url}/activate`));
  assert.equal(active.definition.status, 'active');
  assert.equal((await call(U.admin, 'PATCH', url, { name: 'x' })).status, 409, 'an activated version is locked');
  assert.equal((await call(U.admin, 'DELETE', url)).status, 409);
  const entryPoints = await must(call(U.clerk, 'GET', '/workflow/entry'));
  assert.deepEqual([entryPoints.expense.active, entryPoints.expense.canStart, entryPoints.expense.canComplete], [true, true, true]);
  assert.equal((await must(call(U.approver, 'GET', '/workflow/entry'))).expense.canStart, false);
  assert.ok(await M.AuditLog.countDocuments({ action: /^workflow\./ }) >= 3, 'every configuration change is audited');
});

maybe('a version that could not work is refused with the reasons', async () => {
  const created = await must(call(U.admin, 'POST', '/workflow/definitions', { module: 'expense' }));
  const url = `/workflow/definitions/${created._id}`;
  const [entry, review, approval, posting] = standardStages();
  const refused = async (stages, reason) => {
    await must(call(U.admin, 'PATCH', url, { stages }));
    const res = await call(U.admin, 'POST', `${url}/activate`);
    assert.equal(res.status, 400, reason);
    assert.match(res.body.message, new RegExp(reason));
  };
  await refused([entry, review, approval], 'Mark the last stage as the posting stage');
  await refused([entry, posting, approval], 'must be the last stage');
  await refused([entry, { ...review, access: [] }, posting], 'Nobody is allowed to complete at "Finance Review"');
  await refused([{ ...entry, allowEditing: false }, posting], 'first stage must allow editing');
  await refused([entry, { ...posting, approvalRequired: true }], 'posting is never automatic after an approval');
  await refused([entry, { ...approval, rejectTo: 'posting' }, posting], 'must go back to an earlier stage');
  assert.equal((await call(U.admin, 'PATCH', url, { stages: [{ ...entry, access: [role('superuser', 'edit')] }, posting] })).status, 400, 'unknown role');
  assert.equal((await call(U.admin, 'PATCH', url, { stages: [{ ...entry, requiredFields: ['nonsense'] }, posting] })).status, 400, 'unknown field');
  assert.equal((await must(call(U.clerk, 'GET', '/workflow/entry'))).expense.active, false);
});

maybe('a new version applies to new documents; a document under way keeps its own until an administrator migrates it', async () => {
  const v1 = await activate('expense', standardStages());
  const old = await must(start(U.clerk, 'expense', expenseData(), 'complete'), 201);
  assert.equal(old.currentStage, 'review');

  const [entry, review, approval, posting] = standardStages();
  const v2 = await activate('expense', [entry, { name: 'Purchasing Check', code: 'purchasing', access: [role('operator', 'complete')] }, review, approval, posting]);
  assert.equal(v2.version, 2);
  assert.equal((await M.WorkflowDefinition.findById(v1._id)).status, 'inactive');
  const fresh = await must(start(U.clerk, 'expense', expenseData(), 'complete'), 201);
  assert.equal(fresh.currentStage, 'purchasing');
  const still = await must(call(U.reviewer, 'GET', `/workflow/instances/${old._id}`));
  assert.deepEqual([still.definition.version, still.currentStage], [1, 'review']);
  const moved = await must(act(U.reviewer, still, 'complete'));
  assert.equal(moved.currentStage, 'approval', 'continues on the rules it started with');

  // Migration: previewed, admin only, and never past a stage the document has not completed.
  assert.equal((await call(U.clerk, 'POST', `/workflow/definitions/${v2._id}/migrate`, {})).status, 403);
  const preview = await must(call(U.admin, 'POST', `/workflow/definitions/${v2._id}/migrate`, { dryRun: true }));
  assert.deepEqual(preview.map(p => [p.number, p.fromStage, p.toStage]), [[old.number, 'Management Approval', 'Purchasing Check']]);
  assert.equal((await M.WorkflowInstance.findById(old._id)).definitionVersion, 1, 'a preview changes nothing');
  const result = await must(call(U.admin, 'POST', `/workflow/definitions/${v2._id}/migrate`, {}));
  assert.equal(result[0].moved, true);
  const migrated = await must(call(U.clerk, 'GET', `/workflow/instances/${old._id}`));
  assert.deepEqual([migrated.definition.version, migrated.currentStage], [2, 'purchasing']);
  assert.deepEqual(migrated.stages.map(s => s.state), ['completed', 'current', 'pending', 'pending', 'pending']);
  assert.ok((await must(call(U.admin, 'GET', `/workflow/instances/${old._id}/history`))).some(h => h.action === 'migrated'));
});

maybe('deactivating: new documents use the normal process again, open ones finish theirs', async () => {
  const v1 = await activate('expense', standardStages());
  const doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'), 201);
  assert.equal((await call(U.clerk, 'POST', '/expenses', expenseData())).status, 409);
  await must(call(U.admin, 'POST', `/workflow/definitions/${v1._id}/deactivate`));
  assert.equal((await call(U.clerk, 'POST', '/expenses', expenseData())).status, 201);
  assert.equal((await start(U.clerk, 'expense', expenseData())).status, 409, 'no workflow to enter');
  assert.equal((await must(act(U.reviewer, doc, 'complete'))).currentStage, 'approval');
});

// ------------------------------------------------------------------ lifecycle

maybe('create, park, resume, complete, return, resubmit, reject, approve and post - nothing reaches the books before Post, and the history keeps every step', async () => {
  await activate('expense', standardStages());

  // An incomplete document can be saved and parked, but not completed.
  let doc = await must(start(U.clerk, 'expense', { amount: 500 }, 'park'), 201);
  assert.equal(doc.status, 'parked');
  assert.match(doc.number, /^WF-EXP-\d{6}$/);
  assert.equal((await act(U.clerk, doc, 'complete')).status, 409, 'parked: resume first');
  doc = await must(act(U.clerk2, doc, 'resume'));
  assert.equal(doc.status, 'active');
  assert.equal(doc.currentStage, 'entry', 'parking does not advance');
  const incomplete = await act(U.clerk, doc, 'complete');
  assert.equal(incomplete.status, 400);
  assert.deepEqual(incomplete.body.validationErrors.map(e => e.field).sort(), ['expenseAccount', 'vendor']);
  assert.equal((await M.WorkflowInstance.findById(doc._id)).revision, doc.revision, 'a refused action changes nothing');

  // Saved with the data, then completed.
  doc = await must(act(U.clerk, doc, 'save', { data: expenseData() }));
  assert.deepEqual([doc.summary.partyName, doc.summary.amount], ['Steel Co', 11400]);
  doc = await must(act(U.clerk, doc, 'complete', { comment: 'Invoice attached' }));
  assert.deepEqual([doc.currentStage, doc.status], ['review', 'active']);
  assert.equal((await act(U.clerk, doc, 'save', { data: expenseData({ amount: 1 }) })).status, 403, 'the entry stage is over');

  // Returned with a reason to a chosen stage, corrected, sent again.
  assert.equal((await act(U.reviewer, doc, 'return', { toStage: 'entry' })).status, 400, 'a reason is required');
  assert.equal((await act(U.reviewer, doc, 'return', { comment: 'x' })).status, 400, 'a destination is required');
  assert.equal((await act(U.reviewer, doc, 'return', { comment: 'x', toStage: 'posting' })).status, 400, 'never forward');
  doc = await must(act(U.reviewer, doc, 'return', { comment: 'Wrong amount', toStage: 'entry' }));
  assert.deepEqual([doc.status, doc.currentStage], ['returned', 'entry']);
  assert.deepEqual(doc.stages.map(s => s.state), ['current', 'returned', 'pending', 'pending']);
  assert.equal(doc.stages[1].comment, 'Wrong amount');
  doc = await must(act(U.clerk, doc, 'complete', { data: expenseData({ amount: 20000 }) }));
  assert.deepEqual([doc.status, doc.summary.amount], ['active', 22800]);

  // Rejected with a reason: back to the previous stage.
  doc = await must(act(U.reviewer, doc, 'complete'));
  assert.equal((await act(U.approver, doc, 'reject')).status, 400);
  doc = await must(act(U.approver, doc, 'reject', { comment: 'Over budget' }));
  assert.deepEqual([doc.status, doc.currentStage], ['rejected', 'review']);

  doc = await must(act(U.reviewer, doc, 'complete', { comment: 'Budget confirmed' }));
  doc = await must(act(U.approver, doc, 'approve', { comment: 'OK' }));
  assert.deepEqual([doc.status, doc.currentStage], ['active', 'posting'], 'approved is not posted');
  assert.deepEqual(await ledger(), { expenses: 0, entries: 0 }, 'nothing in the books before Post');

  doc = await must(act(U.poster, doc, 'post'));
  assert.equal(doc.status, 'posted');
  assert.equal(doc.postedBy.name, 'Petra Poster');
  assert.equal(doc.journalEntries.length, 1);
  assert.deepEqual(await ledger(), { expenses: 1, entries: 1 });
  assert.ok(doc.stages.every(s => s.state === 'completed'));

  const history = await must(call(U.admin, 'GET', `/workflow/instances/${doc._id}/history`));
  assert.deepEqual(history.map(h => h.action).reverse(), ['created', 'parked', 'resumed', 'edited', 'completed', 'returned', 'edited', 'completed', 'completed', 'rejected', 'completed', 'approved', 'posted']);
  assert.ok(history.every(h => h.performedBy && h.performedByName && h.at));
  const edit = history.find(h => h.action === 'edited');
  assert.deepEqual(edit.metadata.changes.find(c => c.field === 'amount'), { field: 'amount', from: 10000, to: 20000 });
});

maybe('reject goes to the configured correction stage, and every stage in between has to be done again', async () => {
  const stages = standardStages();
  stages[2].rejectTo = 'entry';
  await activate('expense', stages);
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'reject', { comment: 'Not ours' }));
  assert.deepEqual([doc.status, doc.currentStage], ['rejected', 'entry']);
  assert.deepEqual(doc.stages.map(s => s.state), ['current', 'pending', 'rejected', 'pending']);
  doc = await must(act(U.clerk, doc, 'complete'));
  assert.equal(doc.currentStage, 'review');
  assert.equal((await act(U.approver, doc, 'approve')).status, 403, 'the review is not skipped');
});

maybe('required fields and attachments are enforced per stage', async () => {
  const stages = standardStages();
  stages[0].requiredFields = ['reference'];
  stages[1].requiredFields = ['attachments'];
  stages[1].allowEditing = true;
  stages[1].access[0].actions.push('edit');
  // The reviewer needs the ERP's own permission to change an expense as well.
  await activate('expense', stages);
  const refused = await start(U.clerk, 'expense', expenseData({ reference: ' ' }), 'complete');
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body.validationErrors, [{ field: 'reference', message: 'Reference is required at this stage.' }]);
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  assert.equal((await act(U.poster, doc, 'complete')).status, 400, 'a file is missing');

  const file = () => {
    const form = new FormData();
    form.append('files', new Blob(['%PDF-1.4 receipt'], { type: 'application/pdf' }), 'receipt.pdf');
    return form;
  };
  const url = `/workflow/instances/${doc._id}/attachments`;
  assert.equal((await call(U.reviewer, 'POST', url, file())).status, 403, 'no ERP permission to change expenses');
  assert.equal((await call(U.poster, 'POST', url, file())).status, 201);
  doc = await must(act(U.poster, doc, 'complete'));
  assert.equal(doc.attachments.length, 1);
  assert.equal((await call(U.clerk, 'POST', url, file())).status, 403, 'attachments are locked with the document');
  assert.equal((await call(U.approver, 'GET', `${url}/${doc.attachments[0]._id}/download`, undefined, { raw: true })).status, 200);
  assert.equal((await call(U.nomodule, 'GET', `${url}/${doc.attachments[0]._id}/download`, undefined, { raw: true })).status, 404);
});

maybe('reassign: one person takes the stage over; only people the stage names qualify; released again', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  assert.equal((await act(U.clerk, doc, 'reassign', { assignee: U.clerk._id })).status, 403);
  assert.equal((await act(U.reviewer, doc, 'reassign', { assignee: U.clerk._id })).status, 400, 'a clerk has no role at the review stage');
  doc = await must(act(U.reviewer, doc, 'reassign', { assignee: U.poster._id }));
  assert.equal(doc.assignee.name, 'Petra Poster');
  assert.equal((await act(U.reviewer, doc, 'complete')).status, 403, 'assigned to somebody else');
  doc = await must(act(U.admin, doc, 'reassign', { assignee: null }));
  assert.equal(doc.assignee, null);
  assert.equal((await must(act(U.reviewer, doc, 'complete'))).currentStage, 'approval');
});

maybe('cancel: the creator at the first stage or an administrator, with a reason; a cancelled document is closed', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', expenseData()));
  assert.equal((await act(U.clerk2, doc, 'cancel', { comment: 'x' })).status, 403);
  assert.equal((await act(U.clerk, doc, 'cancel')).status, 400);
  doc = await must(act(U.clerk, doc, 'cancel', { comment: 'Entered twice' }));
  assert.equal(doc.status, 'cancelled');
  assert.equal((await act(U.clerk, doc, 'save', { data: expenseData() })).status, 409);
  assert.ok(await M.WorkflowHistory.countDocuments({ instance: doc._id }) >= 2, 'the record is kept');
});

// ------------------------------------------------------------------ permissions

maybe('the stage matrix is enforced by the server: no skipping, no acting at somebody else\'s stage, no posting without permission', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));

  for (const [user, action] of [[U.clerk, 'complete'], [U.approver, 'complete'], [U.approver, 'approve'], [U.poster, 'post'], [U.outsider, 'complete'], [U.admin, 'complete'], [U.admin, 'approve'], [U.admin, 'post']]) {
    const res = await act(user, doc, action, { comment: 'x' });
    assert.ok([403, 404, 409].includes(res.status), `${user.name} ${action} -> ${res.status}`);
  }
  // A stage sent by the client is ignored; unknown actions and fields do not exist.
  const tampered = await must(act(U.reviewer, doc, 'complete', { toStage: 'posting', currentStage: 'posting', status: 'posted' }));
  assert.equal(tampered.currentStage, 'approval');
  assert.equal((await act(U.approver, tampered, 'advance')).status, 400);
  assert.equal((await act(U.approver, tampered, 'approve', { data: expenseData({ amount: 1 }) })).status, 403, 'an approver cannot change the amount while approving');

  // Posting needs BOTH the stage's Post action and the ERP permission.
  doc = await must(act(U.approver, tampered, 'approve'));
  assert.equal((await act(U.approver, doc, 'post')).status, 403);
  await M.User.updateOne({ _id: U.poster._id }, { $set: { permissions: [{ resource: 'expenses', actions: ['read'] }] } });
  const noPermission = await act(U.poster, doc, 'post');
  assert.equal(noPermission.status, 403);
  assert.match(noPermission.body.message, /do not have permission to post/);
  await M.User.updateOne({ _id: U.poster._id }, { $set: { permissions: U.poster.permissions } });
  assert.deepEqual(await ledger(), { expenses: 0, entries: 0 });
  assert.equal((await must(act(U.poster, doc, 'post'))).status, 'posted');
});

maybe('the creator cannot approve their own document when the stage says so', async () => {
  const stages = standardStages();
  stages[0].access.push(person(U.md, 'edit', 'complete'));
  stages[2].access.push(person(U.md, 'approve'));
  await activate('expense', stages);
  let doc = await must(start(U.md, 'expense', expenseData(), 'complete'));
  doc = await must(act(U.reviewer, doc, 'complete'));
  const own = await act(U.md, doc, 'approve');
  assert.equal(own.status, 403);
  assert.match(own.body.message, /somebody else has to approve/);
  assert.equal((await must(call(U.md, 'GET', '/workflow/summary'))).counts.pending, 0);
  assert.equal((await must(act(U.approver, doc, 'approve'))).currentStage, 'posting');
});

maybe('who can open a document: its stages, its creator and administrators - not everyone with the module, and nobody without it', async () => {
  await activate('expense', standardStages());
  const doc = await must(start(U.clerk, 'expense', expenseData()));
  const url = `/workflow/instances/${doc._id}`;
  for (const u of [U.clerk, U.reviewer, U.approver, U.poster, U.admin]) assert.equal((await call(u, 'GET', url)).status, 200, u.name);
  for (const u of [U.outsider, U.nomodule]) assert.equal((await call(u, 'GET', url)).status, 404, u.name);
  assert.equal((await call(null, 'GET', url)).status, 401);
  assert.equal((await must(call(U.outsider, 'GET', '/workflow/instances?section=all'))).length, 0);
  // Stage history: the approver does not see what happened at the entry stage in detail.
  assert.equal((await call(U.approver, 'GET', `${url}/history?stage=entry`)).status, 403);
  assert.equal((await call(U.clerk, 'GET', `${url}/history?stage=entry`)).status, 200);
});

maybe('while a workflow is active the direct endpoints refuse, and a posted expense is locked', async () => {
  await activate('expense', standardStages());
  const direct = await call(U.admin, 'POST', '/expenses', expenseData());
  assert.equal(direct.status, 409);
  assert.match(direct.body.message, /follow an approval workflow/);
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  doc = await must(act(U.reviewer, doc, 'complete'));
  doc = await must(act(U.approver, doc, 'approve'));
  doc = await must(act(U.poster, doc, 'post'));
  const edit = await call(U.admin, 'PATCH', `/expenses/${doc.documentId}`, { notes: 'changed' });
  assert.equal(edit.status, 409);
  for (const action of ['save', 'complete', 'approve', 'return', 'post', 'cancel', 'park', 'reassign']) assert.equal((await act(U.admin, doc, action, { comment: 'x', data: undefined })).status, 409, action);
});

// ------------------------------------------------------------------ concurrency and idempotency

maybe('two people (or a double click) acting at once: one action happens', async () => {
  await activate('expense', standardStages());
  const request = { module: 'expense', data: expenseData(), action: 'complete', requestId: key() };
  const twice = await Promise.all([call(U.clerk, 'POST', '/workflow/instances', request), call(U.clerk, 'POST', '/workflow/instances', request)]);
  assert.deepEqual(twice.map(r => r.status), [201, 201]);
  assert.equal(twice[0].data._id, twice[1].data._id, 'the same document');
  assert.equal(await M.WorkflowInstance.countDocuments(), 1);

  let doc = twice[0].data;
  const racing = await Promise.all([act(U.reviewer, doc, 'complete'), act(U.poster, doc, 'complete'), act(U.reviewer, doc, 'return', { comment: 'x', toStage: 'entry' })]);
  assert.deepEqual(racing.map(r => r.status).sort(), [200, 409, 409]);
  assert.equal(await M.WorkflowHistory.countDocuments({ instance: doc._id, fromStage: 'review' }), 1);

  // A stale screen is told so.
  assert.equal((await act(U.reviewer, doc, 'complete')).status, 409);
});

maybe('a retried request is answered with the first result, not performed twice; Post twice at once makes one expense', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  const requestId = key();
  const first = await must(act(U.reviewer, doc, 'complete', { requestId }));
  const again = await must(act(U.reviewer, doc, 'complete', { requestId }));
  assert.equal(again.revision, first.revision);
  doc = await must(act(U.approver, first, 'approve'));
  const posts = await Promise.all(Array.from({ length: 4 }, () => act(U.poster, doc, 'post')));
  assert.deepEqual(posts.map(r => r.status).sort(), [200, 409, 409, 409]);
  assert.deepEqual(await ledger(), { expenses: 1, entries: 1 });
  assert.equal(await M.WorkflowHistory.countDocuments({ instance: doc._id, action: 'posted' }), 1);
});

// ------------------------------------------------------------------ dashboard and notifications

maybe('the dashboard counts and lists what each person is responsible for', async () => {
  await activate('expense', standardStages());
  const one = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  await must(start(U.clerk, 'expense', expenseData({ reference: 'PARKED-1' }), 'park'));
  const counts = async u => (await must(call(u, 'GET', '/workflow/summary'))).counts;
  assert.deepEqual(await counts(U.clerk), { pending: 0, role: 1, parked: 1, approval: 0, completed: 1, returned: 0, posted: 0 });
  assert.equal((await counts(U.reviewer)).pending, 1);
  assert.equal((await counts(U.approver)).pending, 0);
  const atApproval = await must(act(U.reviewer, one, 'complete'));
  assert.deepEqual([(await counts(U.approver)).pending, (await counts(U.approver)).approval], [1, 1]);

  const [row] = await must(call(U.approver, 'GET', '/workflow/instances?section=pending&search=steel'));
  assert.equal(row.number, one.number);
  assert.deepEqual(row.actions.sort(), ['approve', 'reject', 'return']);
  assert.deepEqual(row.responsible, [{ kind: 'user', user: String(U.approver._id), name: 'Aya Approver' }]);
  assert.equal((await must(call(U.approver, 'GET', '/workflow/instances?section=all&search=.*'))).length, 0, 'search text is not a pattern');
  assert.equal((await must(call(U.approver, 'GET', '/workflow/instances?section=all&module=salesOrder'))).length, 0);
  await must(act(U.approver, atApproval, 'return', { comment: 'x', toStage: 'review' }));
  assert.equal((await counts(U.reviewer)).returned, 1);
});

maybe('notifications: the right people, once each, never the person acting; read by their owner only', async () => {
  await activate('expense', standardStages());
  let doc = await must(start(U.clerk, 'expense', expenseData(), 'complete'));
  const inbox = async u => (await call(u, 'GET', '/notifications')).body;
  assert.deepEqual((await inbox(U.reviewer)).data.map(n => n.type), ['workflow.stage']);
  assert.equal((await inbox(U.clerk)).data.length, 0, 'not the person who acted');
  assert.equal((await inbox(U.outsider)).data.length, 0);
  doc = await must(act(U.reviewer, doc, 'complete'));
  const mine = await inbox(U.approver);
  assert.deepEqual([mine.unread, mine.data[0].type, mine.data[0].entityId], [1, 'workflow.approval', doc._id]);
  assert.match(mine.data[0].titleEn, /^Approval needed: WF-EXP-/);
  doc = await must(act(U.approver, doc, 'approve'));
  assert.deepEqual((await inbox(U.clerk)).data.map(n => n.type), ['workflow.approved']);
  assert.ok((await inbox(U.poster)).data.some(n => n.type === 'workflow.ready'));
  await must(act(U.poster, doc, 'post'));
  assert.ok((await inbox(U.clerk)).data.some(n => n.type === 'workflow.posted'));
  await call(U.clerk, 'POST', '/notifications/read', { ids: [mine.data[0]._id] });
  assert.equal((await inbox(U.approver)).unread >= 1, true, 'nobody can mark another person\'s notification');
  assert.equal((await call(U.approver, 'POST', '/notifications/read', { all: true })).body.unread, 0);
});
