const reference = 'L-HMOR-MRS1';
const collectionKeys = ['assigned-applications', 'completed-applications', 'open-applications-all', 'open-applications'];
const refusalReasons = [
  { category: 'Preparation time not justified', explanation: 'There is little justification within the application regarding the amount of preparation requested, as this is much higher than we would expect for a report from this type of expert. Please provide detailed justification why this work requires such a lengthy amount of time.' },
  { category: 'Volume of records not explained', explanation: 'The application does not explain why the volume of records requires the preparation time requested. Please provide a breakdown of the records to be reviewed and the time needed for each part of the assessment.' },
  { category: 'Interview time not justified', explanation: 'The information provided does not sufficiently explain why the requested interview and preparation hours are necessary for this assessment. Please provide an itemised estimate and explain any factors that would extend the work.' },
  { category: 'Scope of assessment unclear', explanation: 'The request does not provide enough detail about the questions the psychiatrist has been asked to address or why they require the preparation time claimed. Please provide the instructions and a breakdown of the proposed work.' },
  { category: 'Case complexity not explained', explanation: 'The preparation time requested is substantially higher than expected, but the application does not describe the complexity of the case in enough detail to justify it. Please explain the additional work required and the time needed.' },
  { category: 'Cost breakdown not provided', explanation: 'The estimate does not separate the time needed to review records, assess the client and prepare the report. Please provide an itemised breakdown and explain why the proposed hours are reasonable.' }
];
const reductionReasons = [
  { category: 'Preparation time reduced', explanation: 'The expert assessment was approved, but the preparation hours were reduced because the additional time requested was not sufficiently justified.' },
  { category: 'Records review time reduced', explanation: 'The expert assessment was approved, but fewer hours were allowed for reviewing records because the volume of material did not justify the time requested.' },
  { category: 'Assessment hours reduced', explanation: 'The expert assessment was approved, but the hours allowed were reduced because the evidence did not explain why all the time requested was necessary.' }
];
const scenarios = [
  { ref: reference, firstName: 'Hannah', lastName: 'Morris', dob: '12 Jan 1980', submitted: '15 Dec 2026' },
  { ref: 'L-APAT-PAT1', firstName: 'Amira', lastName: 'Patel', dob: '08 Apr 1987', submitted: '15 Dec 2026' },
  { ref: 'L-JWIL-WLS1', firstName: 'James', lastName: 'Wilson', dob: '22 Sep 1979', submitted: '16 Dec 2026' },
  { ref: 'L-EBRO-BRW1', firstName: 'Ellie', lastName: 'Brown', dob: '05 Jun 1992', submitted: '17 Dec 2026' },
  { ref: 'L-CKIN-KNG1', firstName: 'Charlotte', lastName: 'King', dob: '18 Mar 1985', submitted: '17 Dec 2026', reducedGrant: true },
  { ref: 'L-SREE-RED1', firstName: 'Samuel', lastName: 'Reed', dob: '22 Jul 1990', submitted: '17 Dec 2026', reducedGrant: true },
  { ref: 'L-NDAV-DAV1', firstName: 'Nadia', lastName: 'Davies', dob: '09 May 1986', submitted: '17 Dec 2026', reducedGrant: true, apportioned: false },
  { ref: 'L-MFOS-FOS1', firstName: 'Maya', lastName: 'Foster', dob: '11 Nov 1983', submitted: '17 Dec 2026', apportioned: false },
  { ref: 'L-OLAW-LAW1', firstName: 'Olivia', lastName: 'Lawson', dob: '04 Mar 1982', submitted: '17 Dec 2026', priorReview: true },
  { ref: 'L-HCHA-CHA1', firstName: 'Harriet', lastName: 'Chan', dob: '21 Aug 1984', submitted: '17 Dec 2026', reducedGrant: true, reducedRate: true, apportioned: false }
];
const reviewReasons = [
  'I disagree with the refusal of my application and have provided further evidence to prove the need for the expert.',
  'The refusal does not take account of the volume of medical and social care records the psychiatrist must review. I have provided a detailed breakdown explaining the preparation time requested.',
  'The client needs an interpreter during the psychiatric assessment. I have provided further information explaining why the interviews and preparation will take longer than usual.',
  'The court has asked the psychiatrist to consider several complex questions about the client. I have supplied further information explaining the work needed to answer each question.',
  'The original request did not clearly separate the time needed to review records, interview the client and prepare the report. I have provided a revised breakdown to justify the requested hours.',
  'I believe relevant information about the complexity of the case was overlooked in the original assessment. I have highlighted this information and explained how it affects the preparation time.'
];
const reducedGrantReviewReasons = [
  'I disagree with the reduction in the hours granted. I have provided a breakdown explaining why the full time requested is needed.',
  'The reduced amount does not account for the volume of records the expert must review. I have provided further evidence to support the requested hours.',
  'The expert needs the full time requested to assess the client and prepare the report. I have provided additional information about the complexity of the case.'
];
const reducedRateReviewReasons = [
  'I disagree with the reduced hourly rate. I have provided evidence to support the rate originally requested.',
  'The hourly rate granted does not reflect the expertise needed for this work. I have provided further evidence to support the requested rate.',
  'The full hourly rate is needed to secure the expert. I have supplied further information in support of the original request.'
];
const legacyCosts = {
  expertHours: '68',
  expertMinutes: '00',
  expertRate: '100.80',
  expertRequestedAmount: '6854.40',
  apportioned: true,
  numberOfParties: '3',
  amountClaimedForPriorAuthority: '2284.80'
};
const documents = {
  'new-evidence': {
    title: 'New evidence report',
    date: '14 December 2026',
    paragraphs: [
      'The provider has supplied further information in support of the request for a psychiatric assessment.',
      'The expert estimates time for reviewing case records, interviewing the client and preparing a report. The provider asks for the original decision to be reconsidered in light of this breakdown.'
    ]
  },
  instruction: {
    title: 'Letter of instruction',
    date: '15 February 2026',
    paragraphs: ['Marley Calzoni is instructed to undertake a psychiatric assessment of the client and prepare a report for the Special Children Act proceedings.']
  },
  'court-order': {
    title: 'Court order',
    date: '15 February 2026',
    paragraphs: ['The court has directed that a psychiatric assessment be obtained for the proceedings.']
  }
};

function findReview(data, requestedReference) {
  return collectionKeys.flatMap(key => data[key] || [])
    .find(application => application.ref === requestedReference && application.isPriorAuthorityReview);
}

function refusalReasonForReference(requestedReference) {
  const index = scenarios.findIndex(scenario => scenario.ref === requestedReference);
  if (index !== -1) return refusalReasons[index % refusalReasons.length].explanation;
  const hash = [...requestedReference].reduce((value, character) => (value * 31 + character.charCodeAt(0)) >>> 0, 0);
  return refusalReasons[hash % refusalReasons.length].explanation;
}

function addMockRefusalCategory(review) {
  if (!review.reviewDetails) return;
  const reason = refusalReasons.find(item => item.explanation === review.reviewDetails.refusalReason);
  if (reason && (!review.reviewDetails.refusalCategory || review.reviewDetails.refusalCategory === 'Insufficient information')) {
    review.reviewDetails.refusalCategory = reason.category;
  }
}

function selectRefusalReason(data) {
  const used = new Set((data['open-applications-all'] || [])
    .filter(application => application.isPriorAuthorityReview)
    .map(application => application.reviewDetails?.refusalReason));
  const unused = refusalReasons.filter(reason => !used.has(reason.explanation));
  const options = unused.length ? unused : refusalReasons;
  return options[Math.floor(Math.random() * options.length)].explanation;
}

function selectReduction(data, expert, scenario) {
  const used = new Set((data['open-applications-all'] || [])
    .filter(application => application.isPriorAuthorityReview)
    .map(application => application.reviewDetails?.decisionReason));
  const unused = reductionReasons.filter(reason => !used.has(reason.explanation));
  const options = unused.length ? unused : reductionReasons;
  const selected = scenario.reducedRate
    ? { category: 'Hourly rate reduced', explanation: 'The expert assessment was approved, but the hourly rate was reduced because the requested rate was not sufficiently justified.' }
    : options[Math.floor(Math.random() * options.length)];
  const grantedHours = scenario.reducedRate ? Number(expert.expertHours) : Math.round(Number(expert.expertHours) * 0.75);
  const grantedRate = scenario.reducedRate ? Math.round(Number(expert.expertRate) * 100 * 0.75) : Math.round(Number(expert.expertRate) * 100);
  const grantedPence = grantedHours * grantedRate;
  return {
    previousDecision: 'Granted',
    decisionCategory: selected.category,
    decisionReason: selected.explanation,
    grantedHours: String(grantedHours),
    grantedRate: (grantedRate / 100).toFixed(2),
    grantedAmount: (grantedPence / 100).toFixed(2),
    ...(expert.apportioned ? { grantedAmountForPriorAuthority: (Math.round(grantedPence / Number(expert.numberOfParties)) / 100).toFixed(2) } : {})
  };
}

function selectExpertCosts(data, apportioned = true) {
  const reviews = collectionKeys.flatMap(key => data[key] || []).filter(application => application.isPriorAuthorityReview);
  const chooseUnused = (options, field) => {
    const unused = options.filter(option => !reviews.some(review => review[field] === option));
    const available = unused.length ? unused : options;
    return available[Math.floor(Math.random() * available.length)];
  };
  const expertHours = chooseUnused(['36', '42', '48', '54', '60', '72', '78', '84'], 'expertHours');
  const expertRate = chooseUnused(['90.00', '100.80', '110.00', '120.00', '125.00', '135.00'], 'expertRate');
  const totalPence = Number(expertHours) * Math.round(Number(expertRate) * 100);
  return {
    expertHours,
    expertMinutes: '00',
    expertRate,
    expertRequestedAmount: (totalPence / 100).toFixed(2),
    apportioned,
    ...(apportioned ? {
      numberOfParties: '3',
      amountClaimedForPriorAuthority: (Math.round(totalPence / 3) / 100).toFixed(2)
    } : {})
  };
}

function ensurePriorAuthorityReview(data) {
  const legacyReference = 'PA-REVIEW-001';
  for (const key of collectionKeys) {
    for (const application of data[key] || []) {
      if (application.ref === legacyReference) {
        application.ref = reference;
        application.reference = reference;
      }
    }
  }
  if (data['app-history']?.[legacyReference]) {
    data['app-history'][reference] = [
      ...(data['app-history'][reference] || []),
      ...data['app-history'][legacyReference]
    ];
    delete data['app-history'][legacyReference];
  }
  if (data['expert-assessment-reference'] === legacyReference) data['expert-assessment-reference'] = reference;
  data['open-applications-all'] = data['open-applications-all'] || [];
  data['completed-applications'] = data['completed-applications'] || [];
  scenarios.forEach((scenario, index) => {
    const reasons = scenario.reducedRate ? reducedRateReviewReasons : scenario.reducedGrant ? reducedGrantReviewReasons : reviewReasons;
    ensureReviewScenario(data, scenario, reasons[index % reasons.length]);
  });
  const reviews = collectionKeys.flatMap(key => data[key] || []).filter(application => application.isPriorAuthorityReview);
  const decidedReferences = new Set(reviews.filter(review =>
    review.decisionType || ['Granted', 'Refused'].includes(review.status)).map(review => review.ref));
  for (const reference of new Set(reviews.map(review => review.ref))) {
    const copies = reviews.filter(review => review.ref === reference);
    const originals = data['completed-applications'].filter(application => application.ref === reference && application.isPriorAuthority);
    const matchesLegacyCosts = application => Object.entries(legacyCosts).every(([key, value]) => application[key] === value);
    if (!decidedReferences.has(reference) && copies.every(review => !review.mockExpertCostsVersion && matchesLegacyCosts(review))
      && originals.every(matchesLegacyCosts)) {
      const costs = selectExpertCosts(data);
      for (const application of [...copies, ...originals]) Object.assign(application, costs);
    }
    for (const review of copies) review.mockExpertCostsVersion = 1;
  }
  for (const review of reviews) {
    if (!review.reviewDetails || review.reviewDetails.previousDecision === 'Granted') continue;
    if (!review.reviewDetails.mockRefusalVersion && !decidedReferences.has(review.ref) && review.reviewDetails.refusalReason === refusalReasons[0].explanation) {
      const updatedReason = refusalReasonForReference(review.ref);
      review.reviewDetails.refusalReason = updatedReason;
      for (const original of data['completed-applications']) {
        if (original.ref === review.ref && original.isPriorAuthority && original.refusalReason === refusalReasons[0].explanation) {
          original.refusalReason = updatedReason;
        }
      }
      const history = data['app-history']?.[review.ref] || [];
      for (const event of history) {
        if (event.action === 'Prior authority refused' && event.justification === refusalReasons[0].explanation) {
          event.justification = updatedReason;
        }
      }
    }
    addMockRefusalCategory(review);
    review.reviewDetails.mockRefusalVersion = 1;
  }
}

function ensureOpenPriorAuthorityReviews(data, generateReference) {
  ensurePriorAuthorityReview(data);
  const applications = collectionKeys.flatMap(key => data[key] || []);
  const usedReferences = new Set(applications.map(application => application.ref));
  const unavailableReferences = new Set([
    ...(data['assigned-applications'] || []),
    ...data['completed-applications']
  ].filter(application => application.isPriorAuthorityReview).map(application => application.ref));
  const availableReferences = new Set(data['open-applications-all']
    .filter(application => application.isPriorAuthorityReview
      && !unavailableReferences.has(application.ref)
      && !application.decisionType && !['Granted', 'Refused'].includes(application.status))
    .map(application => application.ref));
  while (availableReferences.size < 3) {
    let reference;
    do {
      reference = generateReference();
    } while (usedReferences.has(reference));
    const scenario = scenarios[Math.floor(Math.random() * scenarios.length)];
    const reasons = scenario.reducedRate ? reducedRateReviewReasons : scenario.reducedGrant ? reducedGrantReviewReasons : reviewReasons;
    const reason = reasons[Math.floor(Math.random() * reasons.length)];
    ensureReviewScenario(data, { ...scenario, ref: reference }, reason);
    availableReferences.add(reference);
    usedReferences.add(reference);
  }
}

function ensureReviewScenario(data, scenario, reason) {
  let review = findReview(data, scenario.ref);
  const expert = {
    priorAuthorityType: 'Expert - Psychiatrist',
    expertName: 'Marley Calzoni',
    expertType: 'Psychiatrist',
    expertLocation: 'SW2 1YA',
    ...(review ? (review.apportioned === false ? {} : legacyCosts) : selectExpertCosts(data, scenario.apportioned !== false)),
    expertJustification: 'Expert required to undertake psychiatric assessment on client, ordered by the court'
  };
  const reference = scenario.ref;
  const client = {
    ...scenario,
    reference,
    firm: 'WATKINS SOLICITORS INC<br>OK514R',
    delegatedFunctions: 'N/A',
    matterType: { title: 'Family', subtext: 'Special Children Act' }
  };
  if (!review) {
    review = { ...client, type: 'Prior authority review', isPriorAuthorityReview: true, isPriorAuthority: false, isRedetermination: false };
    review.reviewDetails = scenario.reducedGrant
      ? selectReduction(data, expert, scenario)
      : { refusalReason: selectRefusalReason(data), mockRefusalVersion: 1 };
    if (scenario.priorReview) {
      review.previousReviews = [{
        status: 'Refused',
        decisionDate: '10 Dec 2026',
        decisionExplanation: 'The evidence provided did not justify the preparation time requested.',
        reason: 'The provider requested a review of the original refusal and supplied a breakdown of the proposed work.',
        submitted: '01 Dec 2026'
      }];
    }
    review.mockExpertCostsVersion = 1;
    data['open-applications-all'].push(review);
  }
  const isReducedGrant = review.reviewDetails?.previousDecision === 'Granted';
  const refusalReason = isReducedGrant ? undefined : (review.reviewDetails?.refusalReason || refusalReasonForReference(reference));
  Object.assign(review, { ...expert, ...review }, {
    submitted: scenario.submitted,
    reviewDetails: {
      reason,
      previousDecision: 'Refused',
      previousDecisionDate: '16 May 2026',
      ...(isReducedGrant ? {} : { refusalReason }),
      evidenceName: 'New_evidence_report.pdf',
      evidenceDate: '14 Dec 2026',
      ...review.reviewDetails
    }
  });
  addMockRefusalCategory(review);
  if (!data['completed-applications'].some(application => application.ref === reference && application.isPriorAuthority)) {
    data['completed-applications'].push({
      ...client, ...expert, ...Object.fromEntries(Object.keys(legacyCosts).map(key => [key, review[key]])), type: 'Prior authority', isPriorAuthority: true,
      submitted: '15 Feb 2026', status: isReducedGrant ? 'Granted' : 'Refused', decisionType: isReducedGrant ? 'Grant' : 'Refuse',
      decisionDate: '16 May 2026',
      ...(isReducedGrant ? {
        decisionExplanation: review.reviewDetails.decisionReason,
        grantedHours: review.reviewDetails.grantedHours,
        grantedRate: review.reviewDetails.grantedRate,
        grantedAmount: review.reviewDetails.grantedAmount,
        grantedAmountForPriorAuthority: review.reviewDetails.grantedAmountForPriorAuthority
      } : { refusalReason })
    });
  }
  if (!data['completed-applications'].some(application => application.ref === reference && !application.isPriorAuthority && !application.isPriorAuthorityReview)) {
    data['completed-applications'].push({
      ...client, type: 'Initial application', isPriorAuthority: false,
      submitted: '03 Feb 2026', status: 'Granted', decisionType: 'Grant'
    });
  }
  data['app-history'] = data['app-history'] || {};
  const history = data['app-history'][reference] || (data['app-history'][reference] = []);
  const events = [
    { timestamp: '03 Feb 2026 09:00', action: 'Initial application received', caseworker: 'N/A' },
    { timestamp: '10 Feb 2026 10:00', action: 'Initial application granted', caseworker: 'Caseworker name' },
    { timestamp: '15 Feb 2026 09:00', action: 'Prior authority request received', caseworker: 'N/A' },
    { timestamp: '16 May 2026 10:00', action: isReducedGrant ? 'Prior authority granted' : 'Prior authority refused', caseworker: 'Caseworker name', justification: isReducedGrant ? review.reviewDetails.decisionReason : refusalReason },
    ...(review.previousReviews || []).flatMap((previous, index) => [
      { timestamp: previous.submitted + ' 09:00', action: 'Prior authority review ' + (index + 1) + ' received', caseworker: 'N/A', justification: previous.reason },
      { timestamp: previous.decisionDate + ' 10:00', action: 'Prior authority review ' + (index + 1) + ' ' + previous.status.toLowerCase(), caseworker: 'Caseworker name', justification: previous.decisionExplanation }
    ]),
    { timestamp: scenario.submitted + ' 09:00', action: 'Prior authority review received', caseworker: 'N/A', justification: review.reviewDetails.reason }
  ];
  history.unshift(...events.filter(event => !history.some(existing => existing.action === event.action)));
}

function randomizeReviewReason(data, requestedReference) {
  const review = findReview(data, requestedReference);
  if (!review || review.decisionType) return;
  const reasons = review.reducedRate ? reducedRateReviewReasons : review.reviewDetails.previousDecision === 'Granted' ? reducedGrantReviewReasons : reviewReasons;
  const alternatives = reasons.filter(reason => reason !== review.reviewDetails.reason);
  const reason = alternatives[Math.floor(Math.random() * alternatives.length)];
  for (const key of collectionKeys) {
    for (const application of data[key] || []) {
      if (application.ref === requestedReference && application.isPriorAuthorityReview) {
        application.reviewDetails.reason = reason;
      }
    }
  }
  const received = data['app-history'][requestedReference].find(event => event.action === 'Prior authority review received');
  if (received) received.justification = reason;
}

function validateReviewDecisionChoice(decision) {
  const errors = {};
  if (!['Grant', 'Refuse'].includes(decision)) {
    errors.decision = 'Select grant or refuse to continue';
  }
  return errors;
}

function validateReviewDecision(decision, explanation) {
  const errors = validateReviewDecisionChoice(decision);
  if (errors.decision) return errors;
  if (typeof explanation !== 'string' || !explanation.trim()) {
    errors.explanation = 'Explain your decision';
  } else if (explanation.length > 10000) {
    errors.explanation = 'Your explanation must be 10,000 characters or fewer';
  }
  return errors;
}

function parseGrantAmount(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^£?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return null;
  const match = text.replace(/[£,]/g, '').match(/^(\d+)(?:\.(\d{1,2}))?$/);
  const amount = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

function validateReviewGrantAmount(value, outstanding) {
  if (typeof value !== 'string' || !value.trim()) return 'Enter the additional amount to grant';
  const amount = parseGrantAmount(value);
  if (amount === null || amount <= 0) return 'Enter an amount greater than £0 with no more than 2 decimal places';
  if (amount > parseGrantAmount(outstanding)) return 'The additional amount cannot be more than the remaining amount';
  return null;
}

function getRemainingRequestedTime(review) {
  function toMinutes(hours, minutes) {
    if (!/^\d{1,6}$/.test(String(hours ?? '')) || !/^\d{1,2}$/.test(String(minutes ?? ''))) return null;
    const minuteValue = Number(minutes);
    return minuteValue < 60 ? Number(hours) * 60 + minuteValue : null;
  }
  const requested = toMinutes(review.expertHours, review.expertMinutes ?? '00');
  const previous = review.reviewDetails?.previousDecision === 'Refused'
    ? 0
    : toMinutes(review.reviewDetails?.grantedHours, review.reviewDetails?.grantedMinutes ?? '00');
  if (requested === null || previous === null) return 'Not available';
  const difference = requested - previous;
  if (difference < 0) return 'Previously granted hours exceed the hours requested';
  return Math.floor(difference / 60) + ' hours ' + String(difference % 60).padStart(2, '0') + ' minutes';
}

function calculateReviewGrant(review, additionalAmount) {
  function pence(value, label) {
    const match = String(value ?? '').match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!match) throw new Error('Invalid ' + label + ' for prior authority review');
    const amount = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    if (!Number.isSafeInteger(amount)) throw new Error('Invalid ' + label + ' for prior authority review');
    return amount;
  }
  const previousDecision = review.reviewDetails?.previousDecision;
  if (!['Refused', 'Granted'].includes(previousDecision)) throw new Error('Invalid original prior authority decision');
  const requested = pence(review.expertRequestedAmount, 'requested amount');
  const previouslyGranted = previousDecision === 'Granted' ? pence(review.reviewDetails.grantedAmount, 'previously granted amount') : 0;
  const claimed = review.apportioned ? pence(review.amountClaimedForPriorAuthority, 'amount claimed for this prior authority') : requested;
  const previouslyGrantedShare = review.apportioned && previousDecision === 'Granted'
    ? pence(review.reviewDetails.grantedAmountForPriorAuthority, 'previously granted amount for this prior authority')
    : previouslyGranted;
  if (requested === 0 || claimed === 0 || requested < previouslyGranted || claimed < previouslyGrantedShare || claimed > requested || previouslyGrantedShare > previouslyGranted) {
    throw new Error('Invalid outstanding amount for prior authority review');
  }
  const money = amount => (amount / 100).toFixed(2);
  const details = {
    requested: money(requested),
    previouslyGranted: money(previouslyGranted),
    claimed: money(claimed),
    previouslyGrantedShare: money(previouslyGrantedShare),
    outstanding: money(claimed - previouslyGrantedShare)
  };
  if (additionalAmount !== undefined) {
    const error = validateReviewGrantAmount(additionalAmount, details.outstanding);
    if (error) throw new Error(error);
    const additional = parseGrantAmount(additionalAmount);
    details.additionalShare = money(additional);
    details.totalShareAfterReview = money(previouslyGrantedShare + additional);
  }
  return details;
}

function calculateRevisedReviewGrant(review, input, { allowUnchanged = false, additionalAmount } = {}) {
  const original = calculateReviewGrant(review);
  if (original.outstanding === '0.00') {
    return { errors: { amount: 'The full amount has already been granted. There is no remaining amount to grant' } };
  }
  const errors = {};
  const hoursText = typeof input.hours === 'string' ? input.hours.trim() : '';
  const minutesText = typeof input.minutes === 'string' ? input.minutes.trim() : '';
  const rateText = typeof input.rate === 'string' ? input.rate.trim() : '';
  const hours = /^\d{1,6}$/.test(hoursText) ? Number(hoursText) : null;
  const minutes = minutesText === '' ? 0 : (/^\d{1,2}$/.test(minutesText) ? Number(minutesText) : null);
  const rate = parseGrantAmount(rateText);
  if (hours === null) errors.hours = 'Enter the total approved hours as a whole number';
  if (minutes === null || minutes > 59) errors.minutes = 'Enter minutes between 0 and 59';
  if (!rateText) errors.rate = 'Enter the approved hourly rate';
  else if (rate === null || rate <= 0) errors.rate = 'Enter an hourly rate greater than £0 with no more than 2 decimal places';
  if (additionalAmount !== undefined) {
    const additionalError = validateReviewGrantAmount(additionalAmount, original.outstanding);
    if (additionalError) errors.additional = additionalError;
  }
  if (Object.keys(errors).length) return { errors };
  if (hours === 0 && minutes === 0 && !allowUnchanged) return { errors: { hours: 'Enter approved hours or minutes greater than 0' } };

  const product = (hours * 60 + minutes) * rate;
  if (!Number.isSafeInteger(product)) return { errors: { amount: 'The revised amount is too large' } };
  const total = Math.round(product / 60);
  if (total > parseGrantAmount(original.requested)) {
    return { errors: { amount: 'The revised total amount cannot be more than the total amount requested' } };
  }
  if (total < parseGrantAmount(original.previouslyGranted)) {
    return { errors: { amount: 'The revised total amount cannot be less than the total amount previously granted' } };
  }
  let approvedShare = total;
  if (additionalAmount !== undefined) {
    approvedShare = parseGrantAmount(original.previouslyGrantedShare) + parseGrantAmount(additionalAmount);
  } else if (review.apportioned && total === parseGrantAmount(original.requested)) {
    approvedShare = parseGrantAmount(original.claimed);
  } else if (review.apportioned) {
    const parties = Number(review.numberOfParties);
    if (!Number.isSafeInteger(parties) || parties < 2 ||
        Math.round(parseGrantAmount(original.requested) / parties) !== parseGrantAmount(original.claimed) ||
        Math.round(parseGrantAmount(original.previouslyGranted) / parties) !== parseGrantAmount(original.previouslyGrantedShare)) {
      return { errors: { amount: 'The share for this prior authority cannot be calculated from the original application' } };
    }
    approvedShare = Math.round(total / parties);
  }
  const additional = approvedShare - parseGrantAmount(original.previouslyGrantedShare);
  if (additional < 0) {
    return { errors: { amount: 'The amount for this prior authority cannot be less than the amount previously granted' } };
  }
  if (additional === 0 && !allowUnchanged) {
    return { errors: { amount: 'The revised amount must be greater than the amount previously granted for this prior authority' } };
  }
  if (additional > parseGrantAmount(original.outstanding)) {
    return { errors: { amount: 'The additional amount cannot be more than the remaining amount' } };
  }
  const previousHours = review.reviewDetails.previousDecision === 'Granted' ? review.reviewDetails.grantedHours : '0';
  const previousMinutes = review.reviewDetails.previousDecision === 'Granted' ? (review.reviewDetails.grantedMinutes || '0') : '0';
  const previousRate = review.reviewDetails.previousDecision === 'Granted' ? parseGrantAmount(review.reviewDetails.grantedRate) : 0;
  if (!/^\d+$/.test(String(previousHours)) || !/^\d+$/.test(String(previousMinutes)) ||
      Number(previousMinutes) > 59 || !Number.isSafeInteger(Number(previousHours) * 60 + Number(previousMinutes)) ||
      previousRate === null) {
    throw new Error('Invalid previously granted hours or hourly rate for prior authority review');
  }
  const previousTime = Number(previousHours) * 60 + Number(previousMinutes);
  const changeMinutes = hours * 60 + minutes - previousTime;
  const formatMoney = amount => (amount / 100).toFixed(2);
  const remainingHours = getRemainingRequestedTime({
    ...review,
    reviewDetails: { previousDecision: 'Granted', grantedHours: String(hours), grantedMinutes: String(minutes) }
  });
  return {
    errors: {},
    details: {
      ...original,
      additionalShare: formatMoney(additional),
      totalShareAfterReview: formatMoney(approvedShare),
      approvedHours: String(hours),
      approvedMinutes: String(minutes).padStart(2, '0'),
      approvedRate: formatMoney(rate),
      approvedTotal: formatMoney(total),
      remainingAmount: formatMoney(parseGrantAmount(original.outstanding) - additional),
      remainingHours: remainingHours === 'Previously granted hours exceed the hours requested'
        ? 'Approved hours exceed the hours requested' : remainingHours,
      hoursChange: (changeMinutes < 0 ? '-' : '+') + Math.floor(Math.abs(changeMinutes) / 60) + ' hours ' + String(Math.abs(changeMinutes) % 60).padStart(2, '0') + ' minutes',
      rateChange: (rate < previousRate ? '-£' : '+£') + formatMoney(Math.abs(rate - previousRate))
    }
  };
}

module.exports = { reference, documents, findReview, ensurePriorAuthorityReview, ensureOpenPriorAuthorityReviews, randomizeReviewReason, validateReviewDecisionChoice, validateReviewDecision, calculateReviewGrant, validateReviewGrantAmount, calculateRevisedReviewGrant, getRemainingRequestedTime };
