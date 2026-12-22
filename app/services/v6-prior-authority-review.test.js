const test = require('node:test');
const assert = require('node:assert/strict');
const { ensurePriorAuthorityReview, ensureOpenPriorAuthorityReviews, findReview, reference, randomizeReviewReason, validateReviewDecision, calculateReviewGrant, validateReviewGrantAmount, calculateRevisedReviewGrant, getRemainingRequestedTime } = require('./v6-prior-authority-review');

test('review decision requires grant or refuse and a non-blank explanation of at most 10,000 characters', () => {
  for (const decision of ['Grant', 'Refuse']) {
    assert.equal(validateReviewDecision(decision, '  \n ').explanation, 'Explain your decision');
    assert.ok(validateReviewDecision(decision, 'a'.repeat(10001)).explanation);
    assert.deepEqual(validateReviewDecision(decision, 'a'.repeat(10000)), {});
  }
  assert.ok(validateReviewDecision('Approve', 'A reason').decision);
  assert.ok(validateReviewDecision(undefined, undefined).decision);
});

test('review grant calculates the remaining share and supports partial and full grants', () => {
  const review = {
    expertRequestedAmount: '100.00', apportioned: true, amountClaimedForPriorAuthority: '33.33',
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '50.00', grantedAmountForPriorAuthority: '16.67' }
  };
  assert.deepEqual(calculateReviewGrant(review, '£10.25'), {
    requested: '100.00', previouslyGranted: '50.00', claimed: '33.33', previouslyGrantedShare: '16.67',
    outstanding: '16.66', additionalShare: '10.25', totalShareAfterReview: '26.92'
  });
  assert.equal(calculateReviewGrant(review, '16.66').totalShareAfterReview, '33.33');
  review.reviewDetails = { previousDecision: 'Refused' };
  assert.equal(calculateReviewGrant(review, '33.33').totalShareAfterReview, '33.33');
  review.apportioned = false;
  assert.equal(calculateReviewGrant(review, '50.00').totalShareAfterReview, '50.00');
});

test('review grant rejects invalid amounts and prevents additions to fully granted requests', () => {
  const review = {
    expertRequestedAmount: '100.00', apportioned: true, amountClaimedForPriorAuthority: '33.33',
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '50.00', grantedAmountForPriorAuthority: '16.67' }
  };
  for (const invalid of ['', '-1', 'Infinity', '1.001']) {
    assert.throws(() => calculateReviewGrant({ ...review, expertRequestedAmount: invalid }));
  }
  assert.throws(() => calculateReviewGrant({ ...review, reviewDetails: { previousDecision: 'Granted', grantedAmount: '50.00' } }));
  assert.throws(() => calculateReviewGrant({ ...review, reviewDetails: { ...review.reviewDetails, grantedAmount: '100.01' } }));
  assert.throws(() => calculateReviewGrant({ ...review, reviewDetails: { previousDecision: 'Unknown' } }));
  for (const amount of ['', '0', '-1', 'Infinity', '1.001', '16.67']) {
    assert.ok(validateReviewGrantAmount(amount, '16.66'));
    assert.throws(() => calculateReviewGrant(review, amount));
  }
  assert.equal(validateReviewGrantAmount('16.66', '16.66'), null);
  assert.equal(validateReviewGrantAmount('£1,234.50', '1234.50'), null);
  const fullyGranted = {
    ...review,
    reviewDetails: { ...review.reviewDetails, grantedAmount: '100.00', grantedAmountForPriorAuthority: '33.33' }
  };
  assert.equal(calculateReviewGrant(fullyGranted).outstanding, '0.00');
  assert.throws(() => calculateReviewGrant(fullyGranted, '0.01'));
  for (const allowUnchanged of [false, true]) {
    assert.match(calculateRevisedReviewGrant(fullyGranted, { hours: '1', minutes: '00', rate: '100.00' }, { allowUnchanged }).errors.amount, /full amount has already been granted/);
  }
  const fullyGrantedNonApportioned = {
    expertRequestedAmount: '100.00', apportioned: false,
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '100.00' }
  };
  assert.equal(calculateReviewGrant(fullyGrantedNonApportioned).outstanding, '0.00');
  assert.match(calculateRevisedReviewGrant(fullyGrantedNonApportioned, { hours: '1', minutes: '00', rate: '100.00' }).errors.amount, /full amount has already been granted/);
});

test('additional grant can be any positive amount up to the outstanding balance', () => {
  const review = {
    expertHours: '10', expertMinutes: '00', expertRequestedAmount: '1000.00', apportioned: false,
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '500.00', grantedHours: '5', grantedRate: '100.00' }
  };
  const figures = { hours: '10', minutes: '00', rate: '100.00' };
  const partial = calculateRevisedReviewGrant(review, figures, { additionalAmount: '£400' });
  assert.deepEqual(partial.errors, {});
  assert.equal(partial.details.previouslyGranted, '500.00');
  assert.equal(partial.details.approvedTotal, '1000.00');
  assert.equal(partial.details.additionalShare, '400.00');
  assert.equal(partial.details.totalShareAfterReview, '900.00');
  assert.equal(partial.details.remainingAmount, '100.00');
  assert.equal(review.reviewDetails.grantedAmount, '500.00');
  for (const amount of ['0.01', '1', '500.00']) {
    assert.deepEqual(calculateRevisedReviewGrant(review, figures, { additionalAmount: amount }).errors, {});
  }
  for (const amount of ['', '0', '-1', '1.001', '500.01']) {
    assert.ok(calculateRevisedReviewGrant(review, figures, { additionalAmount: amount }).errors.additional);
  }
  const apportioned = {
    expertHours: '48', expertMinutes: '00', expertRequestedAmount: '4838.40', apportioned: true,
    numberOfParties: '3', amountClaimedForPriorAuthority: '1612.80',
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '3628.80', grantedAmountForPriorAuthority: '1209.60', grantedHours: '36', grantedRate: '100.80' }
  };
  const share = calculateRevisedReviewGrant(apportioned, { hours: '48', minutes: '00', rate: '100.80' }, { additionalAmount: '400' });
  assert.equal(share.details.additionalShare, '400.00');
  assert.equal(share.details.totalShareAfterReview, '1609.60');
  assert.equal(share.details.remainingAmount, '3.20');
});

test('remaining requested time accounts for previously granted minutes', () => {
  const review = {
    expertHours: '10', expertMinutes: '15',
    reviewDetails: { previousDecision: 'Granted', grantedHours: '8', grantedMinutes: '30' }
  };
  assert.equal(getRemainingRequestedTime(review), '1 hours 45 minutes');
  assert.equal(getRemainingRequestedTime({ ...review, reviewDetails: { previousDecision: 'Refused' } }), '10 hours 15 minutes');
  assert.equal(getRemainingRequestedTime({ ...review, reviewDetails: { previousDecision: 'Granted' } }), 'Not available');
  assert.equal(getRemainingRequestedTime({ ...review, reviewDetails: { previousDecision: 'Granted', grantedHours: '11' } }), 'Previously granted hours exceed the hours requested');
});

test('revised grant applies the revised rate to all hours and subtracts the previous grant', () => {
  const review = {
    expertRequestedAmount: '1000.00', apportioned: false,
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '640.00', grantedHours: '8', grantedRate: '80.00' }
  };
  const result = calculateRevisedReviewGrant(review, { hours: '10', minutes: '00', rate: '100' });
  assert.deepEqual(result.errors, {});
  assert.equal(result.details.approvedTotal, '1000.00');
  assert.equal(result.details.additionalShare, '360.00');
  assert.equal(result.details.totalShareAfterReview, '1000.00');
  assert.equal(result.details.hoursChange, '+2 hours 00 minutes');
  assert.equal(result.details.rateChange, '+£20.00');
  const partial = calculateRevisedReviewGrant(review, { hours: '9', minutes: '', rate: '90.00' });
  assert.equal(partial.details.additionalShare, '170.00');
  assert.equal(partial.details.approvedTotal, '810.00');
  const unchanged = calculateRevisedReviewGrant(
    { ...review, expertHours: '10', expertMinutes: '00' },
    { hours: '8', minutes: '00', rate: '80.00' }, { allowUnchanged: true }
  );
  assert.equal(unchanged.details.approvedTotal, '640.00');
  assert.equal(unchanged.details.additionalShare, '0.00');
  assert.equal(unchanged.details.remainingHours, '2 hours 00 minutes');
  assert.equal(unchanged.details.remainingAmount, '360.00');
  for (const allowUnchanged of [false, true]) {
    assert.match(calculateRevisedReviewGrant(review, { hours: '1', minutes: '00', rate: '639.99' }, { allowUnchanged }).errors.amount, /cannot be less than the total amount previously granted/);
    assert.match(calculateRevisedReviewGrant(review, { hours: '1', minutes: '00', rate: '1000.01' }, { allowUnchanged }).errors.amount, /cannot be more than the total amount requested/);
  }
  const withMinutes = calculateRevisedReviewGrant(
    { ...review, expertHours: '10', expertMinutes: '15' },
    { hours: '9', minutes: '30', rate: '90.00' }
  );
  assert.equal(withMinutes.details.remainingHours, '0 hours 45 minutes');
  assert.equal(withMinutes.details.remainingAmount, '145.00');
  const overHours = calculateRevisedReviewGrant(
    { ...review, expertHours: '10', expertMinutes: '15' },
    { hours: '10', minutes: '30', rate: '80.00' }
  );
  assert.equal(overHours.details.remainingHours, 'Approved hours exceed the hours requested');
  assert.ok(calculateRevisedReviewGrant(review, { hours: '8', minutes: '00', rate: '80.00' }).errors.amount);
  const refused = { expertRequestedAmount: '1000.00', apportioned: false, reviewDetails: { previousDecision: 'Refused' } };
  assert.equal(calculateRevisedReviewGrant(refused, { hours: '1', minutes: '30', rate: '100.01' }).details.additionalShare, '150.02');
  assert.equal(calculateRevisedReviewGrant(refused, { hours: '0', minutes: '00', rate: '100.00' }, { allowUnchanged: true }).details.approvedTotal, '0.00');
});

test('revised apportioned grants use the equal PA share and reject invalid changes', () => {
  const review = {
    expertRequestedAmount: '1000.00', apportioned: true, numberOfParties: '3', amountClaimedForPriorAuthority: '333.33',
    reviewDetails: { previousDecision: 'Granted', grantedAmount: '640.00', grantedAmountForPriorAuthority: '213.33', grantedHours: '8', grantedRate: '80.00' }
  };
  const full = calculateRevisedReviewGrant(review, { hours: '10', minutes: '00', rate: '100.00' });
  assert.equal(full.details.additionalShare, '120.00');
  assert.equal(full.details.totalShareAfterReview, '333.33');
  const uneven = { ...review, amountClaimedForPriorAuthority: '300.00', reviewDetails: { ...review.reviewDetails, grantedAmountForPriorAuthority: '190.00' } };
  assert.equal(calculateRevisedReviewGrant(uneven, { hours: '10', minutes: '00', rate: '100.00' }).details.additionalShare, '110.00');
  const partial = calculateRevisedReviewGrant(review, { hours: '9', minutes: '30', rate: '90.00' });
  assert.equal(partial.details.approvedTotal, '855.00');
  assert.equal(partial.details.additionalShare, '71.67');
  assert.equal(partial.details.hoursChange, '+1 hours 30 minutes');
  assert.match(calculateRevisedReviewGrant(review, { hours: '1', minutes: '00', rate: '639.99' }, { allowUnchanged: true }).errors.amount, /cannot be less than the total amount previously granted/);
  assert.ok(calculateRevisedReviewGrant(review, { hours: '', minutes: '0', rate: '90' }).errors.hours);
  assert.ok(calculateRevisedReviewGrant(review, { hours: '9', minutes: '60', rate: '90' }).errors.minutes);
  assert.ok(calculateRevisedReviewGrant(review, { hours: '9', minutes: '0', rate: '1.001' }).errors.rate);
  assert.ok(calculateRevisedReviewGrant(review, { hours: '10', minutes: '1', rate: '100' }).errors.amount);
  assert.ok(calculateRevisedReviewGrant(review, { hours: '8', minutes: '0', rate: '80' }).errors.amount);
  assert.ok(calculateRevisedReviewGrant({ ...review, amountClaimedForPriorAuthority: '300.00' }, { hours: '9', minutes: '0', rate: '90' }).errors.amount);
});

test('new reviews include refused and reduced-grant original decisions', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  ensurePriorAuthorityReview(data);
  const reviews = data['open-applications-all'];
  assert.equal(reviews.length, 10);
  assert.equal(new Set(reviews.map(review => review.ref)).size, 10);
  assert.equal(new Set(reviews.map(review => review.firstName + ' ' + review.lastName)).size, 10);
  const refused = reviews.filter(review => review.reviewDetails.previousDecision === 'Refused');
  const reduced = reviews.filter(review => review.reviewDetails.previousDecision === 'Granted');
  assert.equal(refused.length, 6);
  assert.equal(reduced.length, 4);
  assert.equal(new Set(refused.map(review => review.reviewDetails.refusalReason)).size, 6);
  assert.equal(new Set(refused.map(review => review.reviewDetails.refusalCategory)).size, 6);
  assert.deepEqual(reviews.filter(review => !review.apportioned).map(review => review.reviewDetails.previousDecision).sort(), ['Granted', 'Granted', 'Refused']);
  const rateReduction = findReview(data, 'L-HCHA-CHA1');
  assert.equal(rateReduction.reviewDetails.grantedHours, rateReduction.expertHours);
  assert.ok(Number(rateReduction.reviewDetails.grantedRate) < Number(rateReduction.expertRate));
  assert.match(rateReduction.reviewDetails.reason, /rate/i);
  for (const review of reviews) {
    const related = data['completed-applications'].filter(application => application.ref === review.ref);
    assert.equal(related.length, 2);
    const original = related.find(application => application.isPriorAuthority);
    assert.equal(original.status, review.reviewDetails.previousDecision);
    if (original.status === 'Refused') {
      assert.equal(original.refusalReason, review.reviewDetails.refusalReason);
      assert.equal(data['app-history'][review.ref].find(event => event.action === 'Prior authority refused').justification, review.reviewDetails.refusalReason);
    } else {
      assert.ok(review.reviewDetails.decisionCategory);
      assert.equal(original.decisionExplanation, review.reviewDetails.decisionReason);
      assert.equal(data['app-history'][review.ref].find(event => event.action === 'Prior authority granted').justification, review.reviewDetails.decisionReason);
      assert.equal(original.grantedAmount, review.reviewDetails.grantedAmount);
      assert.equal(original.grantedAmountForPriorAuthority, review.reviewDetails.grantedAmountForPriorAuthority);
      assert.ok(Number(original.grantedAmount) < Number(review.expertRequestedAmount));
      assert.equal(Math.round(Number(original.grantedAmount) * 100), Number(original.grantedHours) * Math.round(Number(original.grantedRate) * 100));
      if (review.apportioned) {
        assert.ok(Number(original.grantedAmountForPriorAuthority) < Number(review.amountClaimedForPriorAuthority));
        assert.equal(Math.round(Number(original.grantedAmountForPriorAuthority) * 100), Math.round(Number(original.grantedAmount) * 100 / 3));
      } else {
        assert.equal(original.grantedAmountForPriorAuthority, undefined);
        assert.equal(calculateReviewGrant(review).outstanding, ((Number(review.expertRequestedAmount) * 100 - Number(original.grantedAmount) * 100) / 100).toFixed(2));
      }
    }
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
  assert.equal(new Set(reviews.slice(0, 8).map(review => review.expertHours)).size, 8);
  assert.equal(new Set(reviews.slice(0, 6).map(review => review.expertRate)).size, 6);
  for (const review of reviews) {
    const original = data['completed-applications'].find(application => application.ref === review.ref && application.isPriorAuthority);
    for (const key of ['expertHours', 'expertRate', 'expertRequestedAmount', 'amountClaimedForPriorAuthority']) {
      assert.equal(original[key], review[key]);
    }
    const totalPence = Number(review.expertHours) * Math.round(Number(review.expertRate) * 100);
    assert.equal(Math.round(Number(review.expertRequestedAmount) * 100), totalPence);
    if (review.apportioned) {
      assert.equal(Math.round(Number(review.amountClaimedForPriorAuthority) * 100), Math.round(totalPence / 3));
    } else {
      assert.equal(review.amountClaimedForPriorAuthority, undefined);
    }
  }
  const snapshot = structuredClone(data);
  ensurePriorAuthorityReview(data);
  assert.deepEqual(data, snapshot);
});

test('existing sessions receive new reviews without changing existing cases', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const newRefs = new Set(['L-CKIN-KNG1', 'L-SREE-RED1', 'L-NDAV-DAV1', 'L-MFOS-FOS1', 'L-OLAW-LAW1', 'L-HCHA-CHA1']);
  data['open-applications-all'] = data['open-applications-all'].filter(review => !newRefs.has(review.ref));
  data['completed-applications'] = data['completed-applications'].filter(application => !newRefs.has(application.ref));
  for (const ref of newRefs) delete data['app-history'][ref];
  const previous = structuredClone(data);

  ensurePriorAuthorityReview(data);
  for (const ref of newRefs) assert.ok(findReview(data, ref));
  assert.equal(findReview(data, 'L-MFOS-FOS1').reviewDetails.previousDecision, 'Refused');
  assert.equal(findReview(data, 'L-MFOS-FOS1').apportioned, false);
  assert.equal(findReview(data, 'L-OLAW-LAW1').previousReviews[0].status, 'Refused');
  assert.deepEqual(data['open-applications-all'].filter(review => !newRefs.has(review.ref)), previous['open-applications-all']);
  assert.deepEqual(data['completed-applications'].filter(application => !newRefs.has(application.ref)), previous['completed-applications']);
  for (const ref of Object.keys(previous['app-history'])) assert.deepEqual(data['app-history'][ref], previous['app-history'][ref]);
});

test('reduced-grant review reasons remain relevant and original decision stays stable', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const review = findReview(data, 'L-CKIN-KNG1');
  const originalDecision = structuredClone(review.reviewDetails);
  data['open-applications'] = structuredClone(data['open-applications-all']);
  for (let i = 0; i < 4; i++) {
    const previousReason = review.reviewDetails.reason;
    randomizeReviewReason(data, review.ref);
    assert.notEqual(review.reviewDetails.reason, previousReason);
    assert.doesNotMatch(review.reviewDetails.reason, /refusal/i);
    assert.equal(data['open-applications'].find(application => application.ref === review.ref).reviewDetails.reason, review.reviewDetails.reason);
    assert.equal(data['app-history'][review.ref].find(event => event.action === 'Prior authority review received').justification, review.reviewDetails.reason);
    ensurePriorAuthorityReview(data);
    for (const key of ['previousDecision', 'decisionCategory', 'decisionReason', 'grantedAmount', 'grantedAmountForPriorAuthority']) {
      assert.equal(review.reviewDetails[key], originalDecision[key]);
    }
  }
});

test('legacy undecided costs migrate consistently without changing completed or custom costs', () => {
  const data = {};
  ensurePriorAuthorityReview(data);
  const legacyCosts = {
    expertHours: '68', expertMinutes: '00', expertRate: '100.80', expertRequestedAmount: '6854.40',
    apportioned: true, numberOfParties: '3', amountClaimedForPriorAuthority: '2284.80'
  };
  const reviews = data['open-applications-all'].filter(review => review.reviewDetails.previousDecision === 'Refused');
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
  const reviews = data['open-applications-all'].filter(review => review.reviewDetails.previousDecision === 'Refused');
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
  data['open-applications-all'] = data['open-applications-all'].filter(review => review !== finishedReview);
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
  data['assigned-applications'] = structuredClone(data['open-applications-all'].slice(0, 9));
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
    const related = data['completed-applications'].filter(application => application.ref === reference);
    assert.equal(related.length, 2);
    const original = related.find(application => application.isPriorAuthority);
    assert.equal(original.status, review.reviewDetails.previousDecision);
    const explanation = original.status === 'Granted' ? review.reviewDetails.decisionReason : review.reviewDetails.refusalReason;
    assert.equal(data['app-history'][reference].find(event => event.action === 'Prior authority ' + original.status.toLowerCase()).justification, explanation);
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
