const test = require('node:test');
const assert = require('node:assert/strict');
const { ensurePriorAuthorityReview, ensureOpenPriorAuthorityReviews, findReview, reference, randomizeReviewReason, validateReviewDecision } = require('./v6-prior-authority-review');

test('review decision requires grant or refuse and a non-blank explanation of at most 10,000 characters', () => {
  for (const decision of ['Grant', 'Refuse']) {
    assert.equal(validateReviewDecision(decision, '  \n ').explanation, 'Explain your decision');
    assert.ok(validateReviewDecision(decision, 'a'.repeat(10001)).explanation);
    assert.deepEqual(validateReviewDecision(decision, 'a'.repeat(10000)), {});
  }
  assert.ok(validateReviewDecision('Approve', 'A reason').decision);
  assert.ok(validateReviewDecision(undefined, undefined).decision);
});

test('three new reviews each have a separate client, refused prior authority and granted initial application', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  ensurePriorAuthorityReview(data);
  const reviews = data['open-applications-all'];
  assert.equal(reviews.length, 4);
  assert.equal(new Set(reviews.map(review => review.ref)).size, 4);
  assert.equal(new Set(reviews.map(review => review.firstName + ' ' + review.lastName)).size, 4);
  assert.equal(new Set(reviews.map(review => review.reviewDetails.refusalReason)).size, 4);
  assert.equal(new Set(reviews.map(review => review.reviewDetails.refusalCategory)).size, 4);
  for (const review of reviews) {
    const related = data['completed-applications'].filter(application => application.ref === review.ref);
    assert.equal(related.length, 2);
    assert.equal(related.find(application => application.isPriorAuthority).status, 'Refused');
    assert.equal(related.find(application => application.isPriorAuthority).refusalReason, review.reviewDetails.refusalReason);
    assert.equal(data['app-history'][review.ref].find(event => event.action === 'Prior authority refused').justification, review.reviewDetails.refusalReason);
    assert.equal(related.find(application => !application.isPriorAuthority).status, 'Granted');
    assert.ok(related.every(application => application.firstName === review.firstName && application.lastName === review.lastName));
    assert.equal(data['app-history'][review.ref].filter(event => event.action === 'Prior authority review received').length, 1);
  }
});

test('new sessions select random refusals and costs while keeping each application stable', t => {
  const random = t.mock.method(Math, 'random', () => 0);
  const firstSession = {};
  ensurePriorAuthorityReview(firstSession);
  const first = findReview(firstSession, reference).reviewDetails;
  const firstReview = findReview(firstSession, reference);
  const originalHours = firstReview.expertHours;
  const originalRate = firstReview.expertRate;
  const originalReason = first.refusalReason;
  const originalCategory = first.refusalCategory;

  random.mock.mockImplementation(() => 0.99);
  const secondSession = {};
  ensurePriorAuthorityReview(secondSession);
  const second = findReview(secondSession, reference).reviewDetails;
  assert.notEqual(second.refusalReason, originalReason);
  assert.notEqual(second.refusalCategory, originalCategory);
  assert.notEqual(findReview(secondSession, reference).expertHours, originalHours);
  assert.notEqual(findReview(secondSession, reference).expertRate, originalRate);

  ensurePriorAuthorityReview(firstSession);
  assert.equal(findReview(firstSession, reference).reviewDetails.refusalReason, originalReason);
  assert.equal(findReview(firstSession, reference).reviewDetails.refusalCategory, originalCategory);
  assert.equal(findReview(firstSession, reference).expertHours, originalHours);
  assert.equal(findReview(firstSession, reference).expertRate, originalRate);
});

test('random expert costs are varied, calculated and consistent across linked applications', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const reviews = data['open-applications-all'];
  assert.equal(new Set(reviews.map(review => review.expertHours)).size, reviews.length);
  assert.equal(new Set(reviews.map(review => review.expertRate)).size, reviews.length);
  for (const review of reviews) {
    const original = data['completed-applications'].find(application => application.ref === review.ref && application.isPriorAuthority);
    for (const key of ['expertHours', 'expertRate', 'expertRequestedAmount', 'amountClaimedForPriorAuthority']) {
      assert.equal(original[key], review[key]);
    }
    const totalPence = Number(review.expertHours) * Math.round(Number(review.expertRate) * 100);
    assert.equal(Math.round(Number(review.expertRequestedAmount) * 100), totalPence);
    assert.equal(Math.round(Number(review.amountClaimedForPriorAuthority) * 100), Math.round(totalPence / 3));
  }
  const snapshot = structuredClone(data);
  ensurePriorAuthorityReview(data);
  assert.deepEqual(data, snapshot);
});

test('legacy undecided costs migrate consistently without changing completed or custom costs', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const legacyCosts = {
    expertHours: '68', expertMinutes: '00', expertRate: '100.80', expertRequestedAmount: '6854.40',
    apportioned: true, numberOfParties: '3', amountClaimedForPriorAuthority: '2284.80'
  };
  const reviews = data['open-applications-all'];
  for (const review of reviews) {
    Object.assign(review, legacyCosts);
    delete review.mockExpertCostsVersion;
    Object.assign(data['completed-applications'].find(application => application.ref === review.ref && application.isPriorAuthority), legacyCosts);
  }
  data['assigned-applications'] = [structuredClone(reviews[0])];
  reviews[1].status = 'Granted';
  reviews[1].decisionType = 'Grant';
  reviews[2].expertHours = '55';
  const completed = structuredClone(reviews[1]);
  const custom = structuredClone(reviews[2]);

  ensurePriorAuthorityReview(data);
  const migrated = reviews[0];
  const original = data['completed-applications'].find(application => application.ref === migrated.ref && application.isPriorAuthority);
  assert.notEqual(migrated.expertHours, legacyCosts.expertHours);
  for (const key of Object.keys(legacyCosts)) {
    assert.equal(data['assigned-applications'][0][key], migrated[key]);
    assert.equal(original[key], migrated[key]);
  }
  assert.equal(reviews[1].expertHours, completed.expertHours);
  assert.equal(reviews[1].expertRequestedAmount, completed.expertRequestedAmount);
  assert.equal(reviews[2].expertHours, custom.expertHours);
  assert.equal(reviews[2].expertRequestedAmount, custom.expertRequestedAmount);
  const snapshot = structuredClone(data);
  ensurePriorAuthorityReview(data);
  assert.deepEqual(data, snapshot);
});

test('existing undecided reviews migrate the old mock refusal consistently without changing completed or custom decisions', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const legacyReason = 'There is little justification within the application regarding the amount of preparation requested, as this is much higher than we would expect for a report from this type of expert. Please provide detailed justification why this work requires such a lengthy amount of time.';
  const reviews = data['open-applications-all'];
  for (const review of reviews) {
    review.reviewDetails.refusalReason = legacyReason;
    delete review.reviewDetails.mockRefusalVersion;
    delete review.reviewDetails.refusalCategory;
    data['completed-applications'].find(application => application.ref === review.ref && application.isPriorAuthority).refusalReason = legacyReason;
    data['app-history'][review.ref].find(event => event.action === 'Prior authority refused').justification = legacyReason;
  }
  data['assigned-applications'] = [structuredClone(reviews[1])];
  const finishedReview = reviews[2];
  finishedReview.status = 'Granted';
  finishedReview.decisionType = 'Grant';
  finishedReview.decisionExplanation = 'The additional evidence justifies the hours.';
  data['completed-applications'].push(structuredClone(finishedReview));
  data['open-applications-all'] = reviews.filter(review => review !== finishedReview);
  const customReview = reviews[3];
  customReview.reviewDetails.refusalReason = 'A previously recorded custom reason.';
  const customOriginal = data['completed-applications'].find(application => application.ref === customReview.ref && application.isPriorAuthority);
  customOriginal.refusalReason = customReview.reviewDetails.refusalReason;
  const customHistory = data['app-history'][customReview.ref].find(event => event.action === 'Prior authority refused');
  customHistory.justification = customReview.reviewDetails.refusalReason;

  ensurePriorAuthorityReview(data);
  const assigned = data['assigned-applications'][0];
  assert.notEqual(assigned.reviewDetails.refusalReason, legacyReason);
  assert.equal(data['open-applications-all'].find(application => application.ref === assigned.ref).reviewDetails.refusalReason, assigned.reviewDetails.refusalReason);
  assert.equal(data['completed-applications'].find(application => application.ref === assigned.ref && application.isPriorAuthority).refusalReason, assigned.reviewDetails.refusalReason);
  assert.equal(data['app-history'][assigned.ref].find(event => event.action === 'Prior authority refused').justification, assigned.reviewDetails.refusalReason);
  assert.equal(findReview(data, finishedReview.ref).reviewDetails.refusalReason, legacyReason);
  assert.equal(findReview(data, finishedReview.ref).decisionExplanation, 'The additional evidence justifies the hours.');
  assert.equal(customReview.reviewDetails.refusalReason, 'A previously recorded custom reason.');
  assert.equal(customReview.reviewDetails.refusalCategory, undefined);
  assert.equal(customOriginal.refusalReason, customReview.reviewDetails.refusalReason);
  assert.equal(customHistory.justification, customReview.reviewDetails.refusalReason);
  const snapshot = structuredClone(data);
  ensurePriorAuthorityReview(data);
  assert.deepEqual(data, snapshot);
});

test('review shares the original case reference and retains its separate outcome on refresh', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const review = findReview(data, reference);
  const original = data['completed-applications'].find(application => application.isPriorAuthority);
  const initial = data['completed-applications'].find(application => !application.isPriorAuthority);
  assert.equal(original.ref, review.ref);
  assert.equal(initial.ref, review.ref);
  assert.equal(original.status, 'Refused');
  assert.equal(initial.status, 'Granted');

  data['open-applications-all'] = data['open-applications-all'].filter(application => application.ref !== reference);
  data['completed-applications'].push({ ...review, status: 'Refused', decisionType: 'Refuse', decisionExplanation: 'Further evidence does not justify the requested hours.' });
  const completedReason = review.reviewDetails.reason;
  ensurePriorAuthorityReview(data);
  randomizeReviewReason(data, reference);
  assert.ok(data['open-applications-all'].every(application => application.ref !== reference));
  assert.equal(findReview(data, reference).decisionExplanation, 'Further evidence does not justify the requested hours.');
  assert.equal(findReview(data, reference).reviewDetails.reason, completedReason);
  assert.equal(original.status, 'Refused');
  assert.equal(data['completed-applications'].filter(application => application.ref === reference).length, 3);
});

test('open reviews are topped up without counting assigned reviews or reusing existing case references', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  data['assigned-applications'] = structuredClone(data['open-applications-all'].slice(0, 3));
  data['completed-applications'].push({ ref: 'R-USED-INIT', type: 'Initial application', status: 'Granted' });
  const assigned = structuredClone(data['assigned-applications']);
  const references = [reference, 'R-USED-INIT', 'R-TEST-0001', 'R-TEST-0002'];
  ensureOpenPriorAuthorityReviews(data, () => {
    assert.ok(references.length, 'Only the missing reviews should be generated');
    return references.shift();
  });
  const assignedReferences = new Set(assigned.map(application => application.ref));
  const available = data['open-applications-all'].filter(application => !assignedReferences.has(application.ref));
  assert.equal(available.length, 3);
  assert.deepEqual(data['assigned-applications'], assigned);
  for (const reference of ['R-TEST-0001', 'R-TEST-0002']) {
    const review = findReview(data, reference);
    assert.ok(review.reviewDetails.reason);
    assert.ok(review.reviewDetails.refusalCategory);
    const related = data['completed-applications'].filter(application => application.ref === reference);
    assert.equal(related.length, 2);
    assert.equal(related.find(application => application.isPriorAuthority).status, 'Refused');
    assert.equal(related.find(application => application.isPriorAuthority).refusalReason, review.reviewDetails.refusalReason);
    assert.equal(data['app-history'][reference].find(event => event.action === 'Prior authority refused').justification, review.reviewDetails.refusalReason);
    assert.equal(related.find(application => !application.isPriorAuthority).status, 'Granted');
    assert.equal(data['app-history'][reference].find(event => event.action === 'Prior authority review received').justification, review.reviewDetails.reason);
  }
  const afterRefill = structuredClone(data);
  ensureOpenPriorAuthorityReviews(data, () => assert.fail('Refreshing a full pool must not generate another review'));
  assert.deepEqual(data, afterRefill);
});

test('granting or refusing every review repeatedly creates new reviews without resetting completed decisions', () => {
  const data = {};
  let nextReference = 0;
  const generateReference = () => 'R-TEST-' + String(++nextReference).padStart(4, '0');
  ensureOpenPriorAuthorityReviews(data, generateReference);
  for (const decision of ['Grant', 'Refuse', 'Grant']) {
    const reviews = data['open-applications-all'].filter(application => application.isPriorAuthorityReview);
    data['completed-applications'].push(...reviews.map(review => ({
      ...review,
      decisionType: decision,
      status: decision === 'Grant' ? 'Granted' : 'Refused',
      decisionExplanation: 'Saved review decision for ' + review.ref
    })));
    data['open-applications-all'] = [];
    const completed = structuredClone(data['completed-applications']);
    const completedReferences = new Set(completed.map(application => application.ref));
    ensureOpenPriorAuthorityReviews(data, generateReference);
    assert.equal(data['open-applications-all'].length, 3);
    assert.ok(data['open-applications-all'].every(application => !completedReferences.has(application.ref)));
    assert.deepEqual(data['completed-applications'].filter(application => completedReferences.has(application.ref)), completed);
    for (const review of reviews) {
      assert.equal(findReview(data, review.ref).decisionType, decision);
      assert.equal(findReview(data, review.ref).decisionExplanation, 'Saved review decision for ' + review.ref);
    }
  }
});

test('refresh changes the review reason consistently across session copies and history, but seeding does not', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  data['open-applications'] = structuredClone(data['open-applications-all']);
  const otherReview = data['open-applications-all'][1];
  const otherReason = otherReview.reviewDetails.reason;
  for (let refresh = 0; refresh < 6; refresh++) {
    const previousReason = findReview(data, reference).reviewDetails.reason;
    randomizeReviewReason(data, reference);
    const reason = findReview(data, reference).reviewDetails.reason;
    assert.ok(reason.length > 0);
    assert.notEqual(reason, previousReason);
    assert.equal(data['open-applications'].find(application => application.ref === reference).reviewDetails.reason, reason);
    assert.equal(data['app-history'][reference].find(event => event.action === 'Prior authority review received').justification, reason);
    ensurePriorAuthorityReview(data);
    assert.equal(findReview(data, reference).reviewDetails.reason, reason);
    assert.equal(otherReview.reviewDetails.reason, otherReason);
  }
});

test('existing review session migrates to the original-style reference without losing assignments or history', () => {
  const data = {
    'assigned-applications': [{ ref: 'PA-REVIEW-001', isPriorAuthorityReview: true, caseworker: 'Emma Wilson' }],
    'app-history': { 'PA-REVIEW-001': [{ action: 'Review assigned to Emma Wilson' }] },
    'expert-assessment-reference': 'PA-REVIEW-001'
  };
  ensurePriorAuthorityReview(data);
  ensurePriorAuthorityReview(data);
  const review = findReview(data, reference);
  assert.equal(review.caseworker, 'Emma Wilson');
  assert.equal(review.reference, reference);
  assert.equal(data['expert-assessment-reference'], reference);
  assert.ok(data['open-applications-all'].every(application => application.ref !== reference));
  assert.ok(data['app-history'][reference].some(event => event.action === 'Review assigned to Emma Wilson'));
  assert.equal(data['app-history'][reference].filter(event => event.action === 'Prior authority review received').length, 1);
  assert.equal(data['app-history']['PA-REVIEW-001'], undefined);
});
