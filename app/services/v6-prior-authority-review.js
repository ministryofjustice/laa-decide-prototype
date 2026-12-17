const reference = 'L-HMOR-MRS1';
const collectionKeys = ['assigned-applications', 'completed-applications', 'open-applications-all', 'open-applications'];
const refusalReasons = [
  'There is little justification within the application regarding the amount of preparation requested, as this is much higher than we would expect for a report from this type of expert. Please provide detailed justification why this work requires such a lengthy amount of time.',
  'The application does not explain why the volume of records requires the preparation time requested. Please provide a breakdown of the records to be reviewed and the time needed for each part of the assessment.',
  'The information provided does not sufficiently explain why the requested interview and preparation hours are necessary for this assessment. Please provide an itemised estimate and explain any factors that would extend the work.',
  'The request does not provide enough detail about the questions the psychiatrist has been asked to address or why they require the preparation time claimed. Please provide the instructions and a breakdown of the proposed work.',
  'The preparation time requested is substantially higher than expected, but the application does not describe the complexity of the case in enough detail to justify it. Please explain the additional work required and the time needed.',
  'The estimate does not separate the time needed to review records, assess the client and prepare the report. Please provide an itemised breakdown and explain why the proposed hours are reasonable.'
];
const scenarios = [
  { ref: reference, firstName: 'Hannah', lastName: 'Morris', dob: '12 Jan 1980', submitted: '15 Dec 2026' },
  { ref: 'L-APAT-PAT1', firstName: 'Amira', lastName: 'Patel', dob: '08 Apr 1987', submitted: '15 Dec 2026' },
  { ref: 'L-JWIL-WLS1', firstName: 'James', lastName: 'Wilson', dob: '22 Sep 1979', submitted: '16 Dec 2026' },
  { ref: 'L-EBRO-BRW1', firstName: 'Ellie', lastName: 'Brown', dob: '05 Jun 1992', submitted: '17 Dec 2026' }
];
const reviewReasons = [
  'I disagree with the refusal of my application and have provided further evidence to prove the need for the expert.',
  'The refusal does not take account of the volume of medical and social care records the psychiatrist must review. I have provided a detailed breakdown explaining the preparation time requested.',
  'The client needs an interpreter during the psychiatric assessment. I have provided further information explaining why the interviews and preparation will take longer than usual.',
  'The court has asked the psychiatrist to consider several complex questions about the client. I have supplied further information explaining the work needed to answer each question.',
  'The original request did not clearly separate the time needed to review records, interview the client and prepare the report. I have provided a revised breakdown to justify the requested hours.',
  'I believe relevant information about the complexity of the case was overlooked in the original assessment. I have highlighted this information and explained how it affects the preparation time.'
];
const documents = {
  'new-evidence': {
    title: 'New evidence report',
    date: '14 December 2026',
    paragraphs: [
      'The provider has supplied further information in support of the request for a psychiatric assessment.',
      'The expert estimates 68 hours of work, including reviewing case records, interviewing the client and preparing a report. The provider asks for the original refusal to be reconsidered in light of this breakdown.'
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
  if (index !== -1) return refusalReasons[index];
  const hash = [...requestedReference].reduce((value, character) => (value * 31 + character.charCodeAt(0)) >>> 0, 0);
  return refusalReasons[hash % refusalReasons.length];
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
  scenarios.forEach((scenario, index) => ensureReviewScenario(data, scenario, reviewReasons[index]));
  const reviews = collectionKeys.flatMap(key => data[key] || []).filter(application => application.isPriorAuthorityReview);
  const decidedReferences = new Set(reviews.filter(review =>
    review.decisionType || ['Granted', 'Refused'].includes(review.status)).map(review => review.ref));
  for (const review of reviews) {
    if (decidedReferences.has(review.ref) || review.reviewDetails?.refusalReason !== refusalReasons[0]) continue;
    const updatedReason = refusalReasonForReference(review.ref);
    review.reviewDetails.refusalReason = updatedReason;
    for (const original of data['completed-applications']) {
      if (original.ref === review.ref && original.isPriorAuthority && original.refusalReason === refusalReasons[0]) {
        original.refusalReason = updatedReason;
      }
    }
    const history = data['app-history']?.[review.ref] || [];
    for (const event of history) {
      if (event.action === 'Prior authority refused' && event.justification === refusalReasons[0]) {
        event.justification = updatedReason;
      }
    }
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
    const reason = reviewReasons[Math.floor(Math.random() * reviewReasons.length)];
    ensureReviewScenario(data, { ...scenario, ref: reference }, reason);
    availableReferences.add(reference);
    usedReferences.add(reference);
  }
}

function ensureReviewScenario(data, scenario, reason) {
  const refusalReason = refusalReasonForReference(scenario.ref);
  const expert = {
    priorAuthorityType: 'Expert - Psychiatrist',
    expertName: 'Marley Calzoni',
    expertType: 'Psychiatrist',
    expertLocation: 'SW2 1YA',
    expertHours: '68',
    expertMinutes: '00',
    expertRate: '100.80',
    expertRequestedAmount: '6854.40',
    apportioned: true,
    numberOfParties: '3',
    amountClaimedForPriorAuthority: '2284.80',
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
  let review = findReview(data, reference);
  if (!review) {
    review = { ...client, type: 'Prior authority review', isPriorAuthorityReview: true, isPriorAuthority: false, isRedetermination: false };
    data['open-applications-all'].push(review);
  }
  Object.assign(review, expert, {
    submitted: scenario.submitted,
    reviewDetails: {
      reason,
      previousDecision: 'Refused',
      previousDecisionDate: '16 May 2026',
      refusalReason,
      evidenceName: 'New_evidence_report.pdf',
      evidenceDate: '14 Dec 2026',
      ...review.reviewDetails
    }
  });
  if (!data['completed-applications'].some(application => application.ref === reference && application.isPriorAuthority)) {
    data['completed-applications'].push({
      ...client, ...expert, type: 'Prior authority', isPriorAuthority: true,
      submitted: '15 Feb 2026', status: 'Refused', decisionType: 'Refuse',
      decisionDate: '16 May 2026', refusalReason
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
    { timestamp: '16 May 2026 10:00', action: 'Prior authority refused', caseworker: 'Caseworker name', justification: refusalReason },
    { timestamp: scenario.submitted + ' 09:00', action: 'Prior authority review received', caseworker: 'N/A', justification: review.reviewDetails.reason }
  ];
  history.unshift(...events.filter(event => !history.some(existing => existing.action === event.action)));
}

function randomizeReviewReason(data, requestedReference) {
  const review = findReview(data, requestedReference);
  if (!review || review.decisionType) return;
  const alternatives = reviewReasons.filter(reason => reason !== review.reviewDetails.reason);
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

function validateReviewDecision(decision, explanation) {
  const errors = {};
  if (!['Grant', 'Refuse'].includes(decision)) {
    errors.decision = 'Select grant or refuse to continue';
  } else if (typeof explanation !== 'string' || !explanation.trim()) {
    errors.explanation = 'Explain your decision';
  } else if (explanation.length > 10000) {
    errors.explanation = 'Your explanation must be 10,000 characters or fewer';
  }
  return errors;
}

module.exports = { reference, documents, findReview, ensurePriorAuthorityReview, ensureOpenPriorAuthorityReviews, randomizeReviewReason, validateReviewDecision };
