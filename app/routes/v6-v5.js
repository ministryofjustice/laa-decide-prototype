//
// For guidance on how to create routes see:
// https://prototype-kit.service.gov.uk/docs/create-routes
//

const govukPrototypeKit = require('govuk-prototype-kit')
const { sortApplicationsBySubmittedDate } = require('../services/application.service')
const { ensureTestingScenarios, resetCompletedLouiseScenario, documents: testingScenarioDocuments, references: testingScenarioReferences } = require('../services/v5-testing-scenarios')
const { groupRedeterminationApplications, getRedeterminationsForReference: getRedeterminationsFromData } = require('../services/group-redetermination-applications')
const { ensurePriorAuthorityReview, ensureOpenPriorAuthorityReviews, findReview, randomizeReviewReason, validateReviewDecisionChoice, validateReviewDecision, calculateReviewGrant, validateReviewGrantAmount, calculateRevisedReviewGrant, getRemainingRequestedTime } = require('../services/v6-prior-authority-review')
const { currentCaseworker, colleagues, ensureColleagueLists, findColleague } = require('../services/consolidated-colleague-lists')

function createRouter({ versionKey = 'v6-v5', basePath = '/v6-v5', includePriorAuthorityReview = false } = {}) {
const router = govukPrototypeKit.requests.setupRouter()
const isStandalonePrototype = versionKey !== 'consolidated-proceedings-v6';

router.use(function(req, res, next) {
  req.session.data = req.session.data || {};
  const versionData = req.session.data[versionKey] || (req.session.data[versionKey] = {});
  ensureTestingScenarios(versionData);
  if (includePriorAuthorityReview) {
    ensurePriorAuthorityReview(versionData);
    ensureColleagueLists(versionData);
  }
  if (req.method === 'GET' && req.accepts('html')) {
    const journey = req.path.match(/^\/application\/([^/]+)\/redeterminations(?:\/|$)/);
    const application = req.path.match(/^\/application\/([^/]+)\/?$/);
    const reference = journey?.[1] || application?.[1];
    for (const key of ['grouped-redetermination-drafts', 'grouped-redetermination-edits', 'grouped-redetermination-update-success']) {
      const entries = versionData[key];
      if (!entries) continue;
      for (const storedReference of Object.keys(entries)) {
        if (encodeURIComponent(storedReference) !== reference) delete entries[storedReference];
      }
    }
    if (journey) res.set('Cache-Control', 'no-store');
  }
  Object.assign(versionData, req.body || {});
  res.locals.data = versionData;
  res.locals.journeyBase = basePath;
  res.locals.navigationBase = isStandalonePrototype ? basePath : '/v6';
  res.locals.isStandalonePrototype = isStandalonePrototype;
  res.locals.includePriorAuthorityReview = includePriorAuthorityReview;
  if (includePriorAuthorityReview) {
    const initialDecisionPaths = [
      '/decision-start', '/overall-decision', '/overall-decision-error', '/decision-check',
      '/grant-certificate-date', '/grant-date-submit', '/refuse-reason', '/refuse-submit',
      '/refuse-decision-submit', '/check-answers', '/check-answers-submit'
    ];
    if (initialDecisionPaths.includes(req.path)) {
      const reference = req.path === '/decision-start' ? req.query.ref : versionData['decision-reference'];
      const colleagueApplication = versionData['consolidated-colleague-applications-v6'].find(app =>
        app.ref === reference && !app.isPriorAuthority && !app.isRedetermination && !app.isPriorAuthorityReview);
      if (colleagueApplication) {
        return res.status(403).render('v6/colleague-decision-blocked.njk', {
          reference, colleague: colleagueApplication.caseworker,
          colleagueListLayout: 'v6-v5/my-applications.html', colleagueJourneyBase: basePath
        });
      }
    }
  }
  if (includePriorAuthorityReview && req.path.startsWith('/expert-assessment/')) {
    const assessmentRoutes = [
      '/expert-assessment/decision', '/expert-assessment/decision-handler',
      '/expert-assessment/review-grant-details', '/expert-assessment/review-grant-details-handler',
      '/expert-assessment/review-refusal-explanation', '/expert-assessment/review-refusal-explanation-handler',
      '/expert-assessment/check-your-answers', '/expert-assessment/submit-assessment',
      '/expert-assessment/confirmation'
    ];
    const startingAssessment = req.method === 'GET' && req.path === '/expert-assessment/decision' && req.query.reference;
    if (assessmentRoutes.includes(req.path) && !versionData['expert-assessment-reference'] && !startingAssessment) {
      return res.status(400).render('v6-v6/assessment-unavailable.njk');
    }
    const reference = req.query.reference || versionData['expert-assessment-reference'];
    const review = findReview(versionData, reference);
    if (review && req.path !== '/expert-assessment/confirmation') {
      const assigned = (versionData['assigned-applications'] || [])
        .some(application => application.ref === reference && application.isPriorAuthorityReview);
      if (!assigned || review.decisionType) {
        return res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '#prior-authority');
      }
      if (!['/expert-assessment/decision', '/expert-assessment/decision-handler',
        '/expert-assessment/review-grant-details', '/expert-assessment/review-grant-details-handler',
        '/expert-assessment/review-refusal-explanation', '/expert-assessment/review-refusal-explanation-handler',
        '/expert-assessment/check-your-answers', '/expert-assessment/submit-assessment'].includes(req.path)
        && !req.path.startsWith('/expert-assessment/review-grant-preview/')) {
        return res.redirect(basePath + '/expert-assessment/decision?reference=' + encodeURIComponent(reference));
      }
    }
  }
  const decisionJourney = req.path.match(/^\/application\/([^/]+)\/redeterminations?(?:\/|$)/);
  if (decisionJourney && versionData['mock-request-types']?.[decodeURIComponent(decisionJourney[1])]) {
    res.redirect(basePath + '/application/' + decisionJourney[1] + '?isRedetermination=true');
    return;
  }
  next();
});

if (!isStandalonePrototype) {
  router.get('/add-application/:reference', function(req, res, next) {
    const data = req.session.data[versionKey];
    const reference = req.params.reference;
    const requests = (data['open-applications-all'] || []).filter(application =>
      application.ref === reference && application.isRedetermination);
    if (!requests.length) {
      return res.status(404).json({ success: false, error: 'Application is not available for assignment' });
    }

    data['assigned-applications'] = data['assigned-applications'] || [];
    const assignedIds = new Set(data['assigned-applications'].map(application => application.redeterminationId));
    const pending = requests.filter(application => !assignedIds.has(application.redeterminationId)
      && !data['redetermination-decision-store']?.[`${reference}|${application.redeterminationOrder}`]);
    if (!pending.length) {
      return res.status(409).json({ success: false, error: 'Application is already assigned or decided' });
    }

    const addedDate = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    pending.forEach(application => data['assigned-applications'].push({
      ...application, caseworker: 'Caseworker name', addedDate, lastUpdated: addedDate
    }));
    const assignedRequestIds = new Set(pending.map(application => application.redeterminationId));
    data['open-applications-all'] = data['open-applications-all'].filter(application =>
      !assignedRequestIds.has(application.redeterminationId));
    data['open-applications'] = (data['open-applications'] || []).filter(application =>
      !assignedRequestIds.has(application.redeterminationId));
    addHistoryEvent(req, reference, 'Add proceedings assigned to your list', 'Caseworker name');
    req.session.save(error => {
      if (error) return next(error);
      if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest') {
        return res.json({ success: true, ref: reference, addedCount: 1, linkedAddedCount: 0 });
      }
      res.redirect('/v6/open-applications');
    });
  });
}

// Helper function to restore decision data to an application
function restoreDecisionData(application, decisionStore) {
  if (!application || !decisionStore) return;
  const ref = application.ref;
  if (decisionStore[ref]) {
    const stored = decisionStore[ref];
    application.status = stored.status;
    application.decisionDate = stored.decisionDate;
    application.decisionType = stored.decisionType;
    if (stored.certDate) application.certDate = stored.certDate;
    if (stored.refusalReason) application.refusalReason = stored.refusalReason;
  }
}

// Helper function to reconstruct application state at a specific version
function reconstructApplicationAtVersion(application, history, versionIndex) {
  if (!application || !history || versionIndex === undefined) {
    return application;
  }

  // Clone the application to avoid mutating the original
  const reconstructed = JSON.parse(JSON.stringify(application));

  // Apply all events up to and including the specified version
  for (let i = 0; i <= versionIndex && i < history.length; i++) {
    const event = history[i];

    // Handle status changes (for main application or PA decisions)
    if (event.statusAfter) {
      if (event.type === 'pa_decision') {
        reconstructed.priorAuthorityStatus = event.statusAfter;
      } else {
        reconstructed.status = event.statusAfter;
        reconstructed.decisionType = event.statusAfter === 'Granted' ? 'Grant' :
                                     event.statusAfter === 'Refused' ? 'Refuse' : null;
      }
    }

    // Handle data changes (name, address, etc.)
    if (event.fieldChanged) {
      switch (event.fieldChanged) {
        case 'firstName':
          reconstructed.firstName = event.newValue;
          break;
        case 'address':
          reconstructed.address = event.newValue;
          break;
        case 'correspondenceAddress':
          reconstructed.correspondenceAddress = event.newValue;
          break;
        case 'priorAuthorityType':
          reconstructed.priorAuthorityType = event.newValue;
          break;
      }
    }
  }

  return reconstructed;
}

// add an item to the application history

router.post('/send-back-check', function(request, response) {

    var sendbackCheck = request.session.data[versionKey]['rejection-reason']
    if (sendbackCheck == "rfi") {
        response.redirect(basePath + "/my-applications-rfi")
    }  else if (sendbackCheck == "withdraw") {
      response.redirect(basePath + "/my-applications-withdraw")
    }  else {
      response.redirect(basePath + "/my-applications-rejected")
    }
});

router.post('/merits-check', function(request, response) {

    var meritsCheck = request.session.data[versionKey]['application_2_proceeding_1_certificate_1']
    if (meritsCheck == "granted") {
        response.redirect(basePath + "/merits-assessment-emergency-costs")
    } else {
      response.redirect(basePath + "/merits-assessment-substantive")
    }
});

router.post('/merits-check2', function(request, response) {

    var meritsCheck2 = request.session.data[versionKey]['application_1_proceeding_1_certificate_2']
    if (meritsCheck2 == "granted") {
        response.redirect(basePath + "/merits-assessment-substantive-costs")
    } else {
      response.redirect(basePath + "/decision-communication")
    }
});

router.get('/decision-start', function(req, res) {
  const reference = req.query.ref;
  const isAssigned = reference && (req.session.data[versionKey]['assigned-applications'] || [])
    .some(application => application.ref === reference);

  if (!isAssigned) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference || ''));
    return;
  }

  const currentReference = req.session.data[versionKey]['decision-reference'];

  if (reference && reference !== currentReference) {
    delete req.session.data[versionKey]['overall-decision'];
    delete req.session.data[versionKey]['overall-decision-errors'];
    delete req.session.data[versionKey]['cert-date-type'];
    delete req.session.data[versionKey]['cert-date-day'];
    delete req.session.data[versionKey]['cert-date-month'];
    delete req.session.data[versionKey]['cert-date-year'];
    delete req.session.data[versionKey]['cert-date-display'];
    delete req.session.data[versionKey]['refusal-reason'];
    delete req.session.data[versionKey]['refuse-justification'];
    delete req.session.data[versionKey]['refuse-reason-errors'];
  }

  if (reference) {
    req.session.data[versionKey]['decision-reference'] = reference;
  }
  res.redirect(basePath + '/overall-decision');
});

router.post('/decision-check', function(request, response) {
  var decisionCheck = request.body['overall-decision']
  var errors = {}

  if (!decisionCheck) {
    errors.overallDecision = 'Select grant or refuse to continue'
  }

  if (Object.keys(errors).length > 0) {
    request.session.data[versionKey]['overall-decision-errors'] = errors
    response.redirect(basePath + '/overall-decision')
    return
  }

  if (decisionCheck == "refuse") {
    response.redirect(basePath + "/refuse-reason")
  } else {
    response.redirect(basePath + "/grant-certificate-date")
  }
});

router.post('/grant-date-submit', function(request, response) {
  var certDateType = request.body['cert-date-type']
  var certDateDay = (request.body['cert-date-day'] || '').trim()
  var certDateMonth = (request.body['cert-date-month'] || '').trim()
  var certDateYear = (request.body['cert-date-year'] || '').trim()
  var errors = {}

  if (!certDateType) {
    errors.certDateType = 'Select when the substantive certificate should be granted from'
  }

  if (certDateType === 'another-date') {
    if (!certDateDay || !certDateMonth || !certDateYear) {
      errors.certDate = 'Enter the date the substantive certificate should be granted from'
    }
  }

  if (Object.keys(errors).length > 0) {
    request.session.data[versionKey]['grant-certificate-date-errors'] = errors
    response.redirect(basePath + '/grant-certificate-date')
    return
  }

    // Certificate date data stored in session from form
    var displayDate = "12 June 2026" // Default

    // Get the application to find its submitted date
    var decisionReference = request.session.data[versionKey]['decision-reference']
    var application = null

    // Search for application in assigned or open applications
    if (request.session.data[versionKey]['assigned-applications']) {
        application = request.session.data[versionKey]['assigned-applications'].find(app => app.ref === decisionReference)
    }
    if (!application && request.session.data[versionKey]['open-applications']) {
        application = request.session.data[versionKey]['open-applications'].find(app => app.ref === decisionReference)
    }

    if (certDateType === 'another-date') {
        // Format the entered date
        var day = request.session.data[versionKey]['cert-date-day']
        var month = request.session.data[versionKey]['cert-date-month']
        var year = request.session.data[versionKey]['cert-date-year']
        if (day && month && year) {
            // Format as "DD Mon YYYY"
            var monthNames = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
            displayDate = parseInt(day) + ' ' + monthNames[parseInt(month)] + ' ' + year
        }
    } else if (certDateType === 'today') {
        displayDate = "27 Jun 2026"
    } else if (certDateType === 'delegated-date') {
        // Use the application's submitted date if available
        if (application && application.submitted) {
            displayDate = application.submitted
        } else {
            displayDate = "27 Jun 2026"
        }
    }

    request.session.data[versionKey]['cert-date-display'] = displayDate
    response.redirect(basePath + "/check-answers")
});

router.post('/refuse-submit', function(request, response) {
  var refusalReason = request.body['refusal-reason']
  var refuseJustification = (request.body['refuse-justification'] || '').trim()
  var errors = {}

  if (!refusalReason) {
    errors.refusalReason = 'You must select a refusal reason to continue'
  }

  if (!refuseJustification) {
    errors.refuseJustification = 'A justification reason must be entered'
  }

  if (Object.keys(errors).length > 0) {
    request.session.data[versionKey]['refuse-reason-errors'] = errors
    response.redirect(basePath + '/refuse-reason')
    return
  }

  request.session.data[versionKey]['refuse-justification'] = refuseJustification

  // Refusal reason and justification stored in session from form
  response.redirect(basePath + "/check-answers")
});

router.post('/refuse-decision-submit', function(request, response) {
    // Handle refuse decision from error page
    var decisionReference = request.session.data[versionKey]['decision-reference']
    var application = null

    // Search for application in assigned or open applications
    if (request.session.data[versionKey]['assigned-applications']) {
        application = request.session.data[versionKey]['assigned-applications'].find(app => app.ref === decisionReference)
    }
    if (!application && request.session.data[versionKey]['open-applications']) {
        application = request.session.data[versionKey]['open-applications'].find(app => app.ref === decisionReference)
    }

    if (application) {
        // Initialize decision store if needed
        if (!request.session.data[versionKey]['decision-store']) {
            request.session.data[versionKey]['decision-store'] = {};
        }

        // Update application with refuse decision
        application.status = 'Refused'
        application.decisionDate = '27 Jun 2026'
        application.decisionType = 'Refuse'
        application.refusalReason = request.session.data[versionKey]['refusal-reason'] || 'Applicant does not meet the merits test'

        // Save decision to persistent store
        request.session.data[versionKey]['decision-store'][decisionReference] = {
            status: 'Refused',
            decisionDate: '27 Jun 2026',
            decisionType: 'Refuse',
            refusalReason: application.refusalReason
        };

        // Add to application history
        if (!request.session.data[versionKey]['app-history']) {
            request.session.data[versionKey]['app-history'] = {}
        }
        if (!request.session.data[versionKey]['app-history'][decisionReference]) {
            request.session.data[versionKey]['app-history'][decisionReference] = []
        }

        // Generate current timestamp
        const now = new Date();
        const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
        const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const datetime = dateStr + ' ' + timeStr;
        const caseworker = application.caseworker || 'Mo Bradshaw';
        const refusalReason = request.session.data[versionKey]['refusal-reason'] || 'Not specified';
        const justification = request.session.data[versionKey]['refuse-justification'] || '';

        request.session.data[versionKey]['app-history'][decisionReference].push({
            timestamp: datetime,
            action: 'Initial application refused',
            caseworker: caseworker,
            changes: {
              From: 'In progress',
              To: 'Refused'
            },
            details: justification || null,
            versionLink: basePath + '/application/' + decisionReference
        })

        // Move application from assigned to completed (decided) list
        if (request.session.data[versionKey]['assigned-applications']) {
            const decidedApp = request.session.data[versionKey]['assigned-applications'].find(app => app.ref === decisionReference)
            if (decidedApp) {
                if (!request.session.data[versionKey]['completed-applications']) {
                    request.session.data[versionKey]['completed-applications'] = []
                }
                request.session.data[versionKey]['completed-applications'].push(decidedApp)
                request.session.data[versionKey]['assigned-applications'] = request.session.data[versionKey]['assigned-applications'].filter(app => app.ref !== decisionReference)
            }
        }
    }

    response.redirect(basePath + "/confirmation-screen")
});

router.post('/check-answers-submit', function(request, response) {
    var overallDecision = request.session.data[versionKey]['overall-decision']
    var decisionReference = request.session.data[versionKey]['decision-reference']

    if (overallDecision == "refuse") {
        response.redirect(basePath + "/overall-decision-error")
    } else {
      // Store the decision on the application
      var application = null

      // Search for application in assigned or open applications
      if (request.session.data[versionKey]['assigned-applications']) {
          application = request.session.data[versionKey]['assigned-applications'].find(app => app.ref === decisionReference)
      }
      if (!application && request.session.data[versionKey]['open-applications']) {
          application = request.session.data[versionKey]['open-applications'].find(app => app.ref === decisionReference)
      }

      if (application) {
          // Initialize decision store if needed
          if (!request.session.data[versionKey]['decision-store']) {
              request.session.data[versionKey]['decision-store'] = {};
          }

          // Update application with decision
          application.status = 'Granted'
          application.decisionDate = '27 Jun 2026'
          application.decisionType = 'Grant'
          application.certDate = request.session.data[versionKey]['cert-date-display']

          // Save decision to persistent store
          request.session.data[versionKey]['decision-store'][decisionReference] = {
              status: 'Granted',
              decisionDate: '27 Jun 2026',
              decisionType: 'Grant',
              certDate: request.session.data[versionKey]['cert-date-display']
          };

          // Add to application history
          if (!request.session.data[versionKey]['app-history']) {
              request.session.data[versionKey]['app-history'] = {}
          }
          if (!request.session.data[versionKey]['app-history'][decisionReference]) {
              request.session.data[versionKey]['app-history'][decisionReference] = []
          }

          // Generate current timestamp
          const now = new Date();
          const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
          const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
          const datetime = dateStr + ' ' + timeStr;
          const caseworker = application.caseworker || 'Mo Bradshaw';
          const certDate = request.session.data[versionKey]['cert-date-display'] || '';

          request.session.data[versionKey]['app-history'][decisionReference].push({
              timestamp: datetime,
              action: 'Initial application granted',
              caseworker: caseworker,
              changes: {
                From: 'In progress',
                To: 'Granted'
              },
              versionLink: basePath + '/application/' + decisionReference
          })

          // Move application from assigned to completed (decided) list
          if (request.session.data[versionKey]['assigned-applications']) {
              const decidedApp = request.session.data[versionKey]['assigned-applications'].find(app => app.ref === decisionReference)
              if (decidedApp) {
                  if (!request.session.data[versionKey]['completed-applications']) {
                      request.session.data[versionKey]['completed-applications'] = []
                  }
                  request.session.data[versionKey]['completed-applications'].push(decidedApp)
                  request.session.data[versionKey]['assigned-applications'] = request.session.data[versionKey]['assigned-applications'].filter(app => app.ref !== decisionReference)
              }
          }
      }

      response.redirect(basePath + "/confirmation-screen")
    }
});

// Routes from personal prototype
const mockResults = [
  { ref: 'L-W1X-Y2Z', firstName: 'Cheyenne George', lastName: 'Press', dob: '12 Jan 1979', submitted: '19 Jun 2022', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Refused', outcomeClass: 'red' },
  { ref: 'L-W1X-Y2Z', firstName: 'Makenna Septimus', lastName: 'Culhane', dob: '12 Jan 1979', submitted: '19 Jun 2022', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Submitted', outcomeClass: 'purple' },
  { ref: 'L-W1X-Y2Z', firstName: 'Talan Baptista', lastName: 'Philips', dob: '12 Jan 1979', submitted: '19 Jun 2022', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Returned', outcomeClass: 'turquoise' },
  { ref: 'L-W1X-Y2Z', firstName: 'Alena Ekstrom Rothman', lastName: 'Ryan Passaquindici Arcand', dob: '12 Jan 1979', submitted: '19 Jun 2022', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Refused', outcomeClass: 'red' },
  { ref: 'L-W1X-Y2Z', firstName: 'Carla Schleifer', lastName: 'Dokidis', dob: '12 Jan 1979', submitted: '19 Jun 2022', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Refused', outcomeClass: 'red' },
  { ref: 'L-12Z-13P', firstName: 'John', lastName: 'Doe', dob: '10 May 1980', submitted: '14 May 2026', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'In progress', outcomeClass: 'light-blue' },
  { ref: 'L-12Z-13P', firstName: 'Jane', lastName: 'Smith', dob: '22 Aug 1990', submitted: '10 Sep 2024', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Submitted', outcomeClass: 'purple' },
  { ref: 'F-V5D-D20', firstName: 'Sam', lastName: 'Johnson', dob: '05 Nov 1985', submitted: '10 Sep 2024', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Granted', outcomeClass: 'green' },
  { ref: 'N-J5S-B10', firstName: 'Alice', lastName: 'Williams', dob: '12 Feb 1975', submitted: '10 Sep 2024', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Returned', outcomeClass: 'turquoise' },
  { ref: 'E-A6H-Q09', firstName: 'Michael', lastName: 'Brown', dob: '30 Mar 1992', submitted: '14 May 2026', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Refused', outcomeClass: 'red' },
  { ref: 'D-X6B-A85', firstName: 'Emma', lastName: 'Jones', dob: '18 Jul 1988', submitted: '10 Sep 2024', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'In progress', outcomeClass: 'light-blue' },
  { ref: 'Y-J5S-C40', firstName: 'David', lastName: 'Garcia', dob: '25 Dec 1982', submitted: '14 May 2026', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Granted', outcomeClass: 'green' },
  { ref: 'W-I3C-A93', firstName: 'Sophia', lastName: 'Martinez', dob: '09 Sep 1995', submitted: '14 May 2026', firm: 'WATKINS SOLICITORS INC BRAIN SINNOTT & CO<br>OK514R', outcome: 'Submitted', outcomeClass: 'purple' }
];

router.get('/grant-certificate-date', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  const errors = req.session.data[versionKey]['grant-certificate-date-errors'] || null;
  delete req.session.data[versionKey]['grant-certificate-date-errors'];

  res.render('v6-v5/grant-certificate-date.html', {
    pageTitle: 'Make a decision',
    decisionReference: decisionReference,
    errors: errors
  });
});

router.get('/refuse-reason', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  const errors = req.session.data[versionKey]['refuse-reason-errors'] || null;
  delete req.session.data[versionKey]['refuse-reason-errors'];

  res.render('v6-v5/refuse-reason.html', {
    pageTitle: 'Make a decision',
    decisionReference: decisionReference,
    errors: errors
  });
});

router.get('/check-answers', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  res.render('v6-v5/check-answers.html', {
    pageTitle: 'Check your answers',
    decisionReference: decisionReference,
    data: req.session.data[versionKey]
  });
});

router.get('/overall-decision', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  const errors = req.session.data[versionKey]['overall-decision-errors'] || null;
  delete req.session.data[versionKey]['overall-decision-errors'];

  res.render('v6-v5/overall-decision.html', {
    pageTitle: 'Make a decision',
    decisionReference: decisionReference,
    errors: errors
  });
});

router.get('/confirmation-screen', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  res.render('v6-v5/confirmation-screen.html', { pageTitle: 'Confirmation', decisionReference: decisionReference });
});

router.get('/overall-decision-error', function(req, res) {
  const decisionReference = req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  res.render('v6-v5/overall-decision-error.html', { pageTitle: 'Error', decisionReference: decisionReference });
});

// Redirect old password form links to the versions page.
router.all('/password-submit', function(req, res) {
  res.redirect('/');
});

router.get('/sign-out', function(req, res) {
  if (req.session.data[versionKey]) {
    delete req.session.data[versionKey]['v6-authenticated'];
  }
  delete req.session.data['v6-authenticated'];
  res.clearCookie('authentication', { path: '/' });
  res.redirect('/manage-prototype/password?returnURL=%2F');
});

function initializeAppHistory(req, ref) {
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }

  if (!req.session.data[versionKey]['app-history'][ref]) {
    req.session.data[versionKey]['app-history'][ref] = [];
  }
}

function addHistoryEvent(req, ref, action, caseworker, details = null, changes = null) {
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }

  if (!req.session.data[versionKey]['app-history'][ref]) {
    req.session.data[versionKey]['app-history'][ref] = [];
  }

  const now = new Date();
  const timestamp = now.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }) + ' ' + now.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit'
  });

  req.session.data[versionKey]['app-history'][ref].push({
    timestamp: timestamp,
    action: action,
    caseworker: caseworker,
    details: details,
    changes: changes
  });
}

function recordApplicationReceived(req, application) {
  if (!application || application.isRedetermination) return;
  initializeAppHistory(req, application.ref);
  const history = req.session.data[versionKey]['app-history'][application.ref];
  const action = application.isPriorAuthorityReview ? 'Prior authority review received' : 'Initial application received';
  if (!history.some(event => event.action === action)) {
    addHistoryEvent(req, application.ref, action, 'N/A');
  }
}

function recordRedeterminationSubmitted(req, application) {
  if (!application || !application.isRedetermination) return;
  initializeAppHistory(req, application.ref);
  const history = req.session.data[versionKey]['app-history'][application.ref];
  if (application.groupedRedeterminationFlow) {
    const groupedRequests = getRedeterminationsForReference(req, application.ref)
      .filter(request => request.groupedRedeterminationFlow);
    const groupKey = application.ref + '-grouped-redetermination-received';
    const groupedRequestIds = new Set(groupedRequests.map(request => request.redeterminationId));
    const matchingEvents = history.filter(event => event.action === 'Redetermination request received'
      && (event.redeterminationId === groupKey || groupedRequestIds.has(event.redeterminationId)));
    if (matchingEvents.length === 0) {
      addHistoryEvent(req, application.ref, 'Redetermination request received', 'N/A', null, null);
      matchingEvents.push(history[history.length - 1]);
    }
    const groupEvent = matchingEvents.find(event => event.redeterminationId === groupKey) || matchingEvents[0];
    groupEvent.redeterminationId = groupKey;
    groupEvent.redeterminationCount = groupedRequests.length;
    groupEvent.redeterminationType = application.redeterminationType;
    matchingEvents.slice(1).forEach(duplicate => history.splice(history.indexOf(duplicate), 1));
    return;
  }
  const requestId = application.redeterminationId || `${application.redeterminationProceeding}|${application.submitted}`;
  if (!history.some(event => event.action === 'Redetermination request received' && event.redeterminationId === requestId)) {
    addHistoryEvent(req, application.ref, 'Redetermination request received', 'N/A', application.redeterminationJustification || null, null);
    history[history.length - 1].redeterminationType = application.redeterminationType || 'Add a proceeding';
    history[history.length - 1].redeterminationId = requestId;
    history[history.length - 1].proceeding = application.redeterminationProceeding;
  }
}


function ensureGeneratedRedeterminationHistory(req, reference) {
  const sessionData = req.session.data[versionKey];
  const seeded = sessionData['generated-redetermination-history'] || (sessionData['generated-redetermination-history'] = {});
  const requests = getRedeterminationsForReference(req, reference).filter(request => request.groupedRedeterminationFlow);
  if (!requests.length) return;
  requests.forEach(request => recordRedeterminationSubmitted(req, request));
  if (seeded[reference]) return;
  const parent = (sessionData['completed-applications'] || []).find(application => application.ref === reference
    && !application.isPriorAuthority && !application.isRedetermination);
  if (!parent) return;

  const caseworkerIndex = Array.from(reference).reduce((sum, character) => sum + character.charCodeAt(0), 0);
  const caseworker = caseworkers[caseworkerIndex % caseworkers.length];
  const noteOptions = [
    'Provider called to confirm the hearing date. The updated date has been added to the case record.',
    'Reviewed the latest assessment and flagged the new evidence for the caseworker handling the hearing.',
    'Provider called to check which documents are required. Explained what is needed before the next hearing.'
  ];
  const note = noteOptions[caseworkerIndex % noteOptions.length];
  initializeAppHistory(req, reference);
  const history = sessionData['app-history'][reference];

  recordApplicationReceived(req, parent);
  if (!history.some(event => event.action === 'Initial application assigned to ' + caseworker)) {
    addHistoryEvent(req, reference, 'Initial application assigned to ' + caseworker, caseworker);
  }
  if (!history.some(event => event.action === 'Initial application granted')) {
    addHistoryEvent(req, reference, 'Initial application granted', caseworker,
      ['Initial application approved following merits assessment.', 'The application was granted after reviewing the available evidence.', 'Grant approved; the provider was notified of the decision.'][caseworkerIndex % 3],
      { From: 'In progress', To: 'Granted' });
  }

  if (!history.some(event => event.action === 'Prior authority granted')) {
    const priorAuthorityType = caseworkerIndex % 2 === 0 ? 'Expert - Psychiatrist' : 'Expert - Medical examiner';
    addHistoryEvent(req, reference, 'Prior authority request received', 'N/A', `Previous ${priorAuthorityType.toLowerCase()} request received.`);
    addHistoryEvent(req, reference, 'Prior authority assigned to ' + caseworker, caseworker);
    addHistoryEvent(req, reference, 'Prior authority granted', caseworker,
      ['Prior authority approved for the requested expert evidence.', 'The requested expert evidence was considered necessary for the proceedings.', 'Prior authority granted following review of the expert request.'][caseworkerIndex % 3],
      { From: 'In progress', To: 'Granted' });
  }
  if (!history.some(event => event.action === 'Note added' && event.type === 'note')) {
    addHistoryEvent(req, reference, 'Caseworker note added', caseworker, note);
    history[history.length - 1].type = 'note';
  }
  seeded[reference] = true;
}

function hasGrantedInitialApplication(req, reference) {
  const applications = [
    ...(req.session.data[versionKey]['completed-applications'] || []),
    ...(req.session.data[versionKey]['assigned-applications'] || []),
    ...(req.session.data[versionKey]['open-applications-all'] || []),
    ...(req.session.data[versionKey]['open-applications'] || [])
  ];
  const initialApplication = applications.find(application =>
    application.ref === reference && !application.isPriorAuthority && !application.isRedetermination
  );
  if (!initialApplication) return false;
  const storedDecision = req.session.data[versionKey]['decision-store'] && req.session.data[versionKey]['decision-store'][reference];
  return (storedDecision && storedDecision.status === 'Granted') || initialApplication.status === 'Granted' || initialApplication.decisionType === 'Grant';
}

const caseworkers = [
  'Sarah Johnson',
  'Mike Chen',
  'Emma Wilson',
  'David Brown'
];

// Pre-seeded scenario applications (always available via search)
const SEEDED_APPLICATIONS = [
  {
    ref: 'L-FHGR-MNT7',
    firstName: 'Thomas',
    lastName: 'Hartley',
    dob: '12 Mar 1985',
    submitted: '03 Jan 2026',
    firm: 'Pemberton & Co Solicitors<br>OK514R',
    status: 'Granted',
    decisionType: 'Grant',
    type: 'Initial application',
    delegatedFunctions: 'Used',
    matterType: { title: 'Family', subtext: "Special Children Act" },
    isPriorAuthority: false
  },
  {
    ref: 'L-FHGR-MNT7',
    firstName: 'Thomas',
    lastName: 'Hartley',
    dob: '12 Mar 1985',
    submitted: '18 Jan 2026',
    firm: 'Pemberton & Co Solicitors<br>OK514R',
    status: 'Granted',
    decisionType: 'Grant',
    type: 'Prior authority',
    delegatedFunctions: 'N/A',
    matterType: { title: 'Family', subtext: "Special Children Act" },
    isPriorAuthority: true,
    priorAuthorityType: 'Expert - Psychiatrist',
    expertName: 'Dr Morley Calzoni',
    expertType: 'Psychiatrist',
    expertLocation: 'London',
    expertHours: '60',
    expertMinutes: '00',
    expertRate: '100.80',
    expertRequestedAmount: '6048.00',
    expertJustification: 'Expert required to undertake psychiatric assessment on client, ordered by the court'
  },
  {
    ref: 'L-AUTO-GR4N',
    firstName: 'Rebecca',
    lastName: 'Okafor',
    dob: '27 Sep 1990',
    submitted: '10 Feb 2026',
    firm: 'Whitfield Legal Services<br>OK782T',
    status: 'Granted',
    decisionType: 'Grant',
    type: 'Initial application',
    delegatedFunctions: 'Used',
    matterType: { title: 'Family', subtext: "Special Children Act" },
    isPriorAuthority: false
  },
  {
    ref: 'L-AUTO-GR4N',
    firstName: 'Rebecca',
    lastName: 'Okafor',
    dob: '27 Sep 1990',
    submitted: '21 Feb 2026',
    firm: 'Whitfield Legal Services<br>OK782T',
    status: 'Granted',
    decisionType: 'Grant',
    type: 'Prior authority',
    delegatedFunctions: 'N/A',
    matterType: { title: 'Family', subtext: "Special Children Act" },
    isPriorAuthority: true,
    priorAuthorityType: 'Expert - Psychiatrist',
    expertName: 'Dr Morley Calzoni',
    expertType: 'Psychiatrist',
    expertLocation: 'London',
    expertHours: '60',
    expertMinutes: '00',
    expertRate: '100.80',
    expertRequestedAmount: '6048.00',
    expertJustification: 'Expert required to undertake psychiatric assessment on client, ordered by the court'
  },
  {
    ref: 'L-REFUS-ED1A',
    firstName: 'Patricia',
    lastName: 'Lynch',
    dob: '15 May 1987',
    submitted: '15 Feb 2026',
    firm: 'Morrison & Associates<br>OK234T',
    status: 'Refused',
    decisionType: 'Refuse',
    type: 'Initial application',
    delegatedFunctions: 'N/A',
    matterType: { title: 'Family', subtext: 'Divorce' },
    isPriorAuthority: false,
    homeAddress: '16 Knightsbridge place<br>117A Russell Square<br>London<br>NW3 6BD',
    correspondenceAddress: '6 Armitage house<br>108 petty France<br>London<br>SW2 8QT'
  }
];

const SEEDED_HISTORY = {
  'L-FHGR-MNT7': [
    // Version 0: Application received
    { timestamp: '03 Jan 2026 09:14', action: 'Application received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Submitted', justification: 'Initial application submitted by provider.' },
    // Version 1: Note added
    { timestamp: '05 Jan 2026 10:32', action: 'Note Added', caseworker: 'Sarah Johnson', type: 'note', details: 'Client called to ask what would happen next. Advised on the process and expected timescales.' },
    // Version 2: Assigned
    { timestamp: '06 Jan 2026 11:05', action: 'Application assigned to Sarah Johnson', caseworker: 'Sarah Johnson', type: 'assignment', details: null },
    // Version 3: Decision to Grant
    { timestamp: '14 Jan 2026 14:22', action: 'Decision to Grant application', caseworker: 'Sarah Johnson', type: 'decision', statusAfter: 'Granted', justification: 'The application meets the merits and means criteria for civil legal aid. The client has a strong arguable case with prospects of success above 50%. Delegated functions were used appropriately given the urgency of the proceedings involving the welfare of children. All supporting evidence has been reviewed and found sufficient.' },
    // Version 4: Prior Authority 1 Received
    { timestamp: '18 Jan 2026 09:47', action: 'Prior authority request received', caseworker: 'N/A', type: 'pa_status_change', paStatusAfter: 'Awaiting', details: null, justification: 'Prior authority requested for a psychiatric expert (Dr Morley Calzoni) to prepare a report for use in proceedings.' },
    // Version 5: PA 1 Assigned
    { timestamp: '20 Jan 2026 10:15', action: 'Prior authority assigned to Mike Chen', caseworker: 'Mike Chen', type: 'pa_assignment', details: null },
    // Version 6: PA 1 Granted
    { timestamp: '27 Jan 2026 15:33', action: 'Prior authority granted', caseworker: 'Mike Chen', type: 'pa_decision', paStatusAfter: 'Granted', justification: 'The prior authority request has been approved. Authority granted for up to 60 hours.' },
    // Version 7: Prior Authority 2 Received
    { timestamp: '02 Feb 2026 08:55', action: 'Prior authority request received', caseworker: 'N/A', type: 'pa_status_change', paStatusAfter: 'Awaiting', justification: 'Second prior authority requested for additional expert report.' },
    // Version 8: PA 2 Assigned
    { timestamp: '04 Feb 2026 09:20', action: 'Prior authority assigned to Emma Wilson', caseworker: 'Emma Wilson', type: 'pa_assignment', details: null },
    // Version 9: PA 2 Refused
    { timestamp: '12 Feb 2026 16:44', action: 'Prior authority refused', caseworker: 'Emma Wilson', type: 'pa_decision', paStatusAfter: 'Refused', justification: 'The prior authority request has been refused. The requested expert report is not considered necessary at this stage.' },
    // Version 10: Review Request Received
    { timestamp: '19 Feb 2026 11:10', action: 'Review request received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Under Review', justification: 'Client has submitted a review request following the PA refusal decision.' }
  ],
  'L-AUTO-GR4N': [
    // Version 0: Application received
    { timestamp: '10 Feb 2026 08:30', action: 'Application received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Submitted', justification: 'Initial application submitted by provider.' },
    // Version 1: Auto-granted
    { timestamp: '10 Feb 2026 08:31', action: 'Decision to Grant application', caseworker: 'System', type: 'decision', statusAfter: 'Granted', justification: 'Application automatically granted by the system. The application met all required merits and means criteria and was eligible for automated processing under delegated functions.' },
    // Version 2: PA 1 Received
    { timestamp: '21 Feb 2026 11:22', action: 'Prior authority request received', caseworker: 'N/A', type: 'pa_status_change', paStatusAfter: 'Awaiting', justification: 'Prior authority requested for a psychiatric expert to prepare a report.' },
    // Version 3: PA 1 Assigned
    { timestamp: '24 Feb 2026 09:40', action: 'Prior authority assigned to David Brown', caseworker: 'David Brown', type: 'pa_assignment', details: null },
    // Version 4: PA 1 Granted
    { timestamp: '03 Mar 2026 14:55', action: 'Prior authority granted', caseworker: 'David Brown', type: 'pa_decision', paStatusAfter: 'Granted', justification: 'The prior authority request has been approved. Authority granted for up to 60 hours.' },
    // Version 5: PA 2 Received
    { timestamp: '12 Mar 2026 10:05', action: 'Prior authority request received', caseworker: 'N/A', type: 'pa_status_change', paStatusAfter: 'Awaiting', justification: 'Second prior authority requested for additional expert report.' },
    // Version 6: PA 2 Assigned
    { timestamp: '14 Mar 2026 09:15', action: 'Prior authority assigned to Emma Wilson', caseworker: 'Emma Wilson', type: 'pa_assignment', details: null },
    // Version 7: PA 2 Refused
    { timestamp: '22 Mar 2026 16:30', action: 'Prior authority refused', caseworker: 'Emma Wilson', type: 'pa_decision', paStatusAfter: 'Refused', justification: 'The prior authority request has been refused. The requested expert report is not considered necessary at this stage.' },
    // Version 8: Review Request Received
    { timestamp: '01 Apr 2026 11:45', action: 'Review request received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Under Review', justification: 'Client has submitted a review request following the PA refusal decision.' }
  ],
  'L-REFUS-ED1A': [
    // Version 0: Application received
    { timestamp: '15 Feb 2026 10:05', action: 'Application received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Submitted', justification: 'Initial application submitted by provider.' },
    // Version 1: Note added
    { timestamp: '15 Feb 2026 10:06', action: 'Note Added', caseworker: 'Client Services', type: 'note', details: 'Client called to ask what would happen next. Advised on the process and expected timescales.' },
    // Version 2: Assigned
    { timestamp: '16 Feb 2026 11:30', action: 'Application assigned to Jonathan Lee', caseworker: 'Jonathan Lee', type: 'assignment', details: null },
    // Version 3: Name change
    { timestamp: '20 Feb 2026 09:15', action: 'Client name updated', caseworker: 'Jonathan Lee', type: 'data_change', fieldChanged: 'firstName', oldValue: 'Patriciase', newValue: 'Patricia', justification: 'Name updated following request to correct spelling mistake. Verification of legal documentation completed.' },
    // Version 4: Address change
    { timestamp: '20 Feb 2026 14:30', action: 'Client correspondence address updated', caseworker: 'Jonathan Lee', type: 'data_change', fieldChanged: 'correspondenceAddress', oldValue: '6 Armitage house, 108 petty France, London, SW2 8QT', newValue: '2 Highfield Lane, Sheffield, South Yorkshire, S10 2AB, United Kingdom', justification: 'Correspondence address updated as per client request.' },
    // Version 5: Decision to Refuse
    { timestamp: '24 Feb 2026 14:15', action: 'Decision to Refuse application', caseworker: 'Jonathan Lee', type: 'decision', statusAfter: 'Refused', justification: 'The application does not meet the merits criteria required for civil legal aid. The client\'s prospects of success have been assessed as below 50%. While the client\'s financial circumstances fall within the means assessment criteria, the weakness of the legal case prevents grant at this stage.' },
    // Version 6: Appeal received
    { timestamp: '28 Feb 2026 09:20', action: 'Appeal received', caseworker: 'N/A', type: 'status_change', statusAfter: 'Under Appeal', justification: 'Client has submitted an appeal against the refusal decision.' },
    // Version 7: Appeal assigned
    { timestamp: '01 Mar 2026 10:00', action: 'Appeal assigned to Michelle Foster', caseworker: 'Michelle Foster', type: 'assignment', details: null },
    // Version 8: Appeal granted
    { timestamp: '12 Mar 2026 16:45', action: 'Appeal granted', caseworker: 'Michelle Foster', type: 'decision', statusAfter: 'Granted', justification: 'The appeal has been allowed. Upon reconsideration of the evidence provided, the prospects of success have been reassessed as exceeding 50%. The client\'s legal position is stronger than initially assessed. Certificate issued for the scope of proceedings relating to the divorce and ancillary relief.' },
    // Version 9: Prior Authority Received
    { timestamp: '18 Mar 2026 11:10', action: 'Prior authority request received', caseworker: 'N/A', type: 'pa_status_change', paStatusAfter: 'Awaiting', justification: 'Prior authority requested for expert report to support proceedings.' },
    // Version 10: PA assigned
    { timestamp: '20 Mar 2026 09:30', action: 'Prior authority assigned to Sophie Harris', caseworker: 'Sophie Harris', type: 'pa_assignment', details: null },
    // Version 11: PA granted
    { timestamp: '28 Mar 2026 15:20', action: 'Prior authority granted', caseworker: 'Sophie Harris', type: 'pa_decision', paStatusAfter: 'Granted', justification: 'The prior authority request has been approved. Authority granted for the expert report.' }
  ]
};

const firstNames = ['John', 'Jane', 'Michael', 'Emma', 'David', 'Sarah', 'James', 'Mary', 'Robert', 'Patricia', 'Samuel', 'Jennifer', 'William', 'Linda', 'Christopher'];
const lastNames = ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson'];

function generateRandomRef() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const numbers = '0123456789';
  let ref = '';
  ref += letters.charAt(Math.floor(Math.random() * letters.length));
  ref += '-';
  for (let i = 0; i < 4; i++) {
    ref += letters.charAt(Math.floor(Math.random() * letters.length));
  }
  ref += '-';
  for (let i = 0; i < 4; i++) {
    ref += letters.charAt(Math.floor(Math.random() * letters.length));
  }
  return ref;
}

function generateRandomDate() {
  // Generate random date from January to June 2026
  const year = 2026;
  const month = Math.floor(Math.random() * 6); // 0-5 for Jan-Jun
  const day = Math.floor(Math.random() * 28) + 1; // 1-28 to avoid month-specific issues

  const date = new Date(year, month, day);
  const formatted = date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
  return formatted;
}

const expertProfiles = {
  Psychiatrist: [
    { name: 'Dr Morley Calzoni',    type: 'Psychiatrist',    location: 'London',     hours: '60', minutes: '00', rate: '100.80', requestedAmount: '6048.00', justification: 'Expert required to undertake psychiatric assessment on client, ordered by the court' },
    { name: 'Dr Sarah Whitfield',   type: 'Psychiatrist',    location: 'Manchester', hours: '50', minutes: '00', rate: '98.00',  requestedAmount: '4900.00', justification: 'Psychiatric assessment required to establish mental capacity for proceedings' },
    { name: 'Dr James Okonkwo',     type: 'Psychiatrist',    location: 'Leeds',      hours: '55', minutes: '00', rate: '95.50', requestedAmount: '5252.50', justification: 'Court-ordered psychiatric report to assess client welfare and risk' },
    { name: 'Dr Fiona Baxter',      type: 'Psychiatrist',    location: 'Bristol',    hours: '45', minutes: '00', rate: '102.00', requestedAmount: '4590.00', justification: 'Psychiatric evaluation needed to support evidence in care proceedings' }
  ],
  Physiotherapist: [
    { name: 'Dr Rachel Thompson',   type: 'Physiotherapist', location: 'Manchester', hours: '40', minutes: '00', rate: '85.50',  requestedAmount: '3420.00', justification: "Expert physiotherapy assessment needed to establish client's functional capacity" },
    { name: 'Ms Linda Patel',       type: 'Physiotherapist', location: 'Leeds',      hours: '35', minutes: '00', rate: '80.00',  requestedAmount: '2800.00', justification: 'Physiotherapy assessment required to support evidence in proceedings' },
    { name: 'Mr David Crane',       type: 'Physiotherapist', location: 'Birmingham', hours: '30', minutes: '00', rate: '88.00',  requestedAmount: '2640.00', justification: 'Independent physiotherapy review required for injury assessment' }
  ],
  'Medical examiner': [
    { name: 'Dr Andrew Wilson',     type: 'Medical examiner', location: 'Birmingham', hours: '50', minutes: '00', rate: '95.00', requestedAmount: '4750.00', justification: 'Expert medical assessment required for case preparation' },
    { name: 'Dr Priya Nair',        type: 'Medical examiner', location: 'Bristol',    hours: '45', minutes: '00', rate: '90.00', requestedAmount: '4050.00', justification: 'Medical examination required to support evidence for proceedings' },
    { name: 'Dr Thomas Ellery',     type: 'Medical examiner', location: 'London',     hours: '55', minutes: '00', rate: '97.00', requestedAmount: '5335.00', justification: 'Independent medical report needed to assess client condition and capacity' }
  ]
};

function pickExpertProfile(priorAuthorityType) {
  let pool;
  if (priorAuthorityType.includes('Psychiatrist')) pool = expertProfiles.Psychiatrist;
  else if (priorAuthorityType.includes('Physiotherapist')) pool = expertProfiles.Physiotherapist;
  else pool = expertProfiles['Medical examiner'];
  return pool[Math.floor(Math.random() * pool.length)];
}

const redeterminationJustificationTemplates = {
  'Emergency protection order': [
    "On {submitted}, the Local Authority issued a formal application for an Emergency Protection Order under s.44 of the Children Act 1989 due to immediate and serious concerns for the child's safety following a referral from the school. The court has listed an urgent hearing to determine whether the child should be removed to a place of safety. Representation is urgently required to prepare the client's response and represent them at the emergency hearing.",
    "On {submitted}, concerns were escalated to the Local Authority regarding the child's immediate welfare after a home visit identified a significant risk of harm. An Emergency Protection Order application has been lodged under s.44 of the Children Act 1989, and an expedited hearing has been listed. Representation is urgently required to safeguard the client's position at short notice."
  ],
  'Recovery of children order': [
    "On {submitted}, the Local Authority made an application for a Recovery of Children Order under s.50 of the Children Act 1989 after the child was removed from their placement without authorisation. The court has listed a hearing to determine the appropriate steps to recover the child and ensure their safe return. Representation is urgently required to prepare the client's response and represent them at the hearing.",
    "On {submitted}, it came to light that the child subject to these proceedings had been unlawfully removed from their placement. A Recovery of Children Order application under s.50 of the Children Act 1989 has been issued, with an expedited hearing listed. Representation is required to protect the client's interests and secure the child's safe return."
  ],
  'Child arrangement order': [
    "On {submitted}, an application was made for a Child Arrangement Order under s.8 of the Children Act 1989 following a breakdown in agreed contact and living arrangements for the child. The court has listed a hearing to determine appropriate living and contact arrangements going forward. Representation is required to prepare the client's response and represent their interests at the hearing.",
    "On {submitted}, a dispute arose between the parties regarding where the child should live and the contact arrangements with the non-resident parent. An application for a Child Arrangement Order under s.8 of the Children Act 1989 has been issued, with a hearing listed to resolve the matter. Representation is required to advocate for the client's proposed arrangements."
  ],
  'Placement order': [
    "On {submitted}, following the making of a care order, the Local Authority applied for a Placement Order under s.21 of the Adoption and Children Act 2002 to authorise placing the child for adoption. The court has listed a hearing to consider whether adoption is in the child's best interests. Representation is urgently required to prepare the client's response to the adoption plan.",
    "On {submitted}, the Local Authority's care plan was amended to recommend adoption, resulting in an application for a Placement Order under s.21 of the Adoption and Children Act 2002. An expedited hearing has been listed to consider the plan. Representation is required to challenge or support the proposed placement for adoption."
  ],
  'Care order': [
    "On {submitted}, the Local Authority issued a formal application for a Care Order under s.31 of the Children Act 1989 due to ongoing concerns regarding the child's welfare and the ability of the parents to meet their needs. The court has listed a hearing to determine whether a care order should be made. Representation is urgently required to prepare the client's response and represent them at the hearing.",
    "On {submitted}, concerns regarding the child's welfare escalated following repeated missed appointments and safeguarding referrals. The Local Authority has issued a Care Order application under s.31 of the Children Act 1989, and a hearing has been listed. Representation is required to prepare the client's case and represent them at the final hearing."
  ],
  'SCA supervision order': [
    "On {submitted}, the Local Authority issued a formal application for a Supervision Order under the Special Children Act provisions due to ongoing concerns regarding the child's developmental progress and missed appointments. The court has listed a hearing to determine whether a supervision order should be made. Representation is urgently required to prepare the client's response and represent them at the hearing.",
    "On {submitted}, the Local Authority proposed a period of supervision under the Special Children Act following concerns raised at a recent review meeting. An application for an SCA Supervision Order has been issued, with a hearing listed to consider the proposal. Representation is required to represent the client's position at the hearing."
  ]
};

function generateRedeterminationJustification(proceeding, submittedDate) {
  const templates = redeterminationJustificationTemplates[proceeding];
  if (!templates) {
    return `On ${submittedDate}, a request was made in relation to the ${proceeding} under the Special Children Act. Representation is required to prepare the client's response and represent them at the hearing.`;
  }
  const template = templates[Math.floor(Math.random() * templates.length)];
  return template.replace('{submitted}', submittedDate);
}

const REDETERMINATION_PROCEEDINGS = [
  'Child assessment order',
  'Emergency protection order - extend',
  'Emergency protection order - discharge',
  'Secure accommodation order',
  'SCA supervision order',
  'Contact with a child in care',
  'Recovery of children order',
  'End contact with a child in care',
  'Prohibited steps order',
  'Specific issue order',
  'Contact order - vary or discharge',
  'Residence - vary or discharge',
  'Prohibited steps order - vary or discharge',
  'Specific issue order - vary or discharge',
  'Emergency protection order',
  'Parental responsibility',
  'Child arrangements order - contact',
  'Child arrangements order - residence',
  'Placement order',
  'Special guardianship order'
];
const REDETERMINATION_CLIENT_ROLES = ['Applicant', 'Respondent', 'Intervenor', 'Subject of proceeding (Child)', 'Joined party'];
const MOCK_EDIT_CLIENT_ROLES = ['Applicant', 'Respondent', 'A child subject of the proceeding', 'Intervenor', 'Joined party'];
// Illustrative UR round 2 options only; these are not legal eligibility rules.
const MOCK_EDIT_PROCEEDINGS = REDETERMINATION_PROCEEDINGS.map(name => ({
  name,
  roles: MOCK_EDIT_CLIENT_ROLES
}));
// Illustrative user-research categories only, not legal proceeding classifications.
const MOCK_STANDALONE_PROCEEDINGS = new Set([
  'Child assessment order',
  'Emergency protection order - extend',
  'Emergency protection order - discharge',
  'Secure accommodation order',
  'SCA supervision order',
  'Contact with a child in care',
  'Recovery of children order',
  'Emergency protection order',
  'Placement order',
  'Special guardianship order'
]);
const MOCK_CHILD_NAMES = ['Alex Smith', 'Jamie Smith', 'Taylor Smith'];
const MOCK_SPECIAL_PROCEEDING_CODES = {
  'Secure accommodation order': 'P006',
  'SCA supervision order': 'P059'
};
const MOCK_NOT_ISSUED_REASONS = [
  'The provider is waiting for the court to confirm the next steps before issuing the proceeding.',
  'The application is being prepared and will be issued once the supporting evidence is ready.',
  'The provider is waiting for further information before issuing the proceeding.'
];

function randomMockAnswer(values) {
  return values[Math.floor(Math.random() * values.length)];
}

function createMockRequestJustification(redeterminations, scenario) {
  const topics = {
    'Child assessment order': ['an updated assessment request', 'whether the proposed assessment is necessary', 'an assessment that addresses the concerns about the child'],
    'Emergency protection order - extend': ['a request to extend the emergency protection arrangements', 'whether emergency protection needs to continue', 'a decision on the duration of emergency protection'],
    'Emergency protection order - discharge': ['a request to discharge the emergency protection order', 'whether the emergency protection order should remain in place', 'a review of whether the order is still needed'],
    'Secure accommodation order': ['an updated assessment of the proposed secure accommodation', 'whether secure accommodation is necessary and appropriate', 'a safe arrangement that takes account of alternatives to secure accommodation'],
    'SCA supervision order': ['an updated supervision proposal', 'the proposed supervision arrangements and support', 'supervision arrangements that address the child’s needs'],
    'Contact with a child in care': ['a revised proposal for contact with the child in care', 'the frequency and arrangements for contact', 'safe and regular contact with the child'],
    'Recovery of children order': ['new information about the child’s whereabouts', 'the arrangements for locating and returning the child safely', 'a safe return for the child'],
    'End contact with a child in care': ['a proposal to end contact with the child in care', 'whether contact should end or continue with safeguards', 'a decision that addresses the child’s safety and family relationships'],
    'Prohibited steps order': ['a proposal concerning a specific action affecting the child', 'whether the proposed action should be prevented', 'clear restrictions on the disputed action'],
    'Specific issue order': ['new information about a decision affecting the child', 'how the specific decision about the child should be resolved', 'a clear decision on the disputed issue'],
    'Contact order - vary or discharge': ['a request to change or discharge the existing contact order', 'whether the existing contact arrangements should change', 'contact arrangements that reflect the child’s current needs'],
    'Residence - vary or discharge': ['a request to change or discharge the existing residence arrangements', 'where the child should live under the revised arrangements', 'a stable living arrangement for the child'],
    'Prohibited steps order - vary or discharge': ['a request to change or discharge the existing restrictions', 'whether the restrictions should be varied or removed', 'restrictions that reflect the child’s current circumstances'],
    'Specific issue order - vary or discharge': ['a request to change or discharge the existing specific issue order', 'whether the earlier decision should be changed', 'an updated decision that addresses the disputed issue'],
    'Emergency protection order': ['new safeguarding information relevant to emergency protection', 'whether emergency protection is necessary', 'a timely decision on safe arrangements for the child'],
    'Parental responsibility': ['new information about the proposed parental responsibility arrangements', 'who should hold and exercise parental responsibility', 'clear arrangements for parental responsibility'],
    'Child arrangements order - contact': ['an updated proposal for contact arrangements', 'when and how the child should spend time with family members', 'safe and workable contact arrangements'],
    'Child arrangements order - residence': ['an updated proposal for the child’s living arrangements', 'where the child should live', 'a safe and stable home arrangement'],
    'Placement order': ['an updated proposal for the child’s placement', 'whether the proposed placement should be authorised', 'a decision that considers the proposed placement and available alternatives'],
    'Special guardianship order': ['an updated assessment of the proposed special guardian', 'the proposed special guardianship arrangements and support', 'a stable arrangement with appropriate support for the child'],
    'Care order': ['an updated care plan', 'the proposed care arrangements', 'a care plan that meets the child’s needs'],
    'Supervision order': ['an updated supervision plan', 'the proposed supervision and support', 'appropriate supervision and support for the child']
  };
  const proceedings = [...new Set(redeterminations.map(request => request.redeterminationProceeding))];
  const descriptions = proceedings.map(name => ({
    name,
    topic: topics[name] || [
      'updated information about the requested proceeding',
      'the proposed arrangements in this proceeding',
      'a decision that addresses the client’s proposals and the child’s needs'
    ]
  }));
  return {
    changesSinceDecision: [
      'Since the previous legal aid decision, the provider has received:',
      'The request now includes the following developments:',
      'The provider has identified the following changes since the earlier decision:'
    ][scenario] + ' ' + descriptions.map(({ name, topic }) => name + ': ' + topic[0] + '.').join(' '),
    dispute: [
      'The following issues remain disputed:',
      'The court still needs to resolve the following issues:',
      'The parties have not agreed on the following matters:'
    ][scenario] + ' ' + descriptions.map(({ name, topic }) => name + ': ' + topic[1] + '.').join(' ')
      + ' The client needs representation to respond to the evidence and present their position in these proceedings.',
    clientSeeking: [
      'The client is asking the court to consider:',
      'The client seeks the following outcomes:',
      'The client wants their proposals considered in relation to:'
    ][scenario] + ' ' + descriptions.map(({ name, topic }) => name + ': ' + topic[2] + '.').join(' ')
  };
}

function createMockProceedingAnswers(redeterminations) {
  const standaloneNames = redeterminations
    .map(request => request.redeterminationProceeding)
    .filter(name => MOCK_STANDALONE_PROCEEDINGS.has(name));
  const existingStandaloneNames = standaloneNames.length ? standaloneNames : ['Care order', 'Supervision order'];

  return redeterminations.map(request => {
    const proceedingName = request.redeterminationProceeding;
    const isStandalone = MOCK_STANDALONE_PROCEEDINGS.has(proceedingName);
    const proceedingCode = MOCK_SPECIAL_PROCEEDING_CODES[proceedingName];
    const hasSecureAccommodationQuestion = proceedingCode === 'P006';
    const hasSupervisionOrderQuestion = proceedingCode === 'P059';
    const proceedingIssued = isStandalone ? randomMockAnswer(['Yes', 'No']) : null;
    const heardTogether = isStandalone ? null : randomMockAnswer(['Yes', 'No']);
    const childrenCovered = MOCK_CHILD_NAMES.filter(() => Math.random() < 0.5);

    return {
      redeterminationId: request.redeterminationId,
      proceedingName,
      proceedingType: isStandalone ? 'Standalone' : 'Related',
      childSubjectOfSecureAccommodation: hasSecureAccommodationQuestion ? randomMockAnswer(['Yes', 'No']) : null,
      existingSupervisionOrder: hasSupervisionOrderQuestion ? randomMockAnswer(['Yes', 'No']) : null,
      proceedingIssued,
      notIssuedReason: proceedingIssued === 'No' ? randomMockAnswer(MOCK_NOT_ISSUED_REASONS) : null,
      heardTogether,
      heardTogetherWith: heardTogether === 'Yes' ? randomMockAnswer(existingStandaloneNames) : null,
      heardAsAlternative: heardTogether === 'No' ? randomMockAnswer(['Yes', 'No']) : null,
      childrenCovered: childrenCovered.length ? childrenCovered : [randomMockAnswer(MOCK_CHILD_NAMES)]
    };
  });
}
const REDETERMINATION_REFUSAL_REASONS = ['Not in scope', 'Insufficient Information', 'Duplicate Case'];

// L-12Z-13P is the default/most commonly viewed demo application across the
// prototype, so it must always have a redetermination example to view —
// otherwise the feature appears missing whenever it's reached without first
// visiting Open applications to generate a random redetermination reference.
function ensureDefaultDemoRedetermination(sessionData) {
  if (!sessionData['open-applications-all']) {
    sessionData['open-applications-all'] = [];
  }
  if (!sessionData['completed-applications']) {
    sessionData['completed-applications'] = [];
  }

  // A redetermination can only exist against an initial application that has
  // already been granted, so guarantee that granted record exists too —
  // otherwise the application details page shows an incorrect Submitted status.
  const hasGrantedInitialApplication = sessionData['completed-applications']
    .some(app => app.ref === 'L-12Z-13P' && !app.isPriorAuthority && !app.isRedetermination);
  if (!hasGrantedInitialApplication) {
    sessionData['completed-applications'].push({
      ref: 'L-12Z-13P',
      reference: 'L-12Z-13P',
      firstName: 'John',
      lastName: 'Doe',
      dob: '10 May 1980',
      submitted: '19 May 2023',
      firm: 'WATKINS SOLICITORS INC<br>OK514R',
      type: 'Initial application',
      delegatedFunctions: 'Used',
      matterType: { title: 'Family', subtext: "Special Children Act" },
      isPriorAuthority: false,
      status: 'Granted',
      decisionType: 'Grant'
    });
  }

  const existingRequestsById = new Map();
  [
    sessionData['open-applications-all'],
    sessionData['open-applications'],
    sessionData['assigned-applications'],
    sessionData['completed-applications']
  ].filter(Array.isArray).flat().forEach(app => {
    if (app.ref !== 'L-12Z-13P' || !app.isRedetermination) return;
    const key = app.redeterminationId || [app.redeterminationProceeding, app.redeterminationClientRole, app.submitted, app.redeterminationJustification].join('|');
    if (!existingRequestsById.has(key)) existingRequestsById.set(key, app);
  });
  const existingRequests = Array.from(existingRequestsById.values())
    .sort((left, right) => (left.redeterminationOrder ?? Number.MAX_SAFE_INTEGER) - (right.redeterminationOrder ?? Number.MAX_SAFE_INTEGER));
  existingRequests.splice(2);
  const sampleProceedings = ['Child assessment order', 'Emergency protection order - extend'];
  while (existingRequests.length < 2) {
    const proceeding = sampleProceedings.find(value => !existingRequests.some(app => app.redeterminationProceeding === value)) || REDETERMINATION_PROCEEDINGS[existingRequests.length];
    const index = existingRequests.length;
    const submitted = generateRandomDate();
    const request = {
      ref: 'L-12Z-13P',
      reference: 'L-12Z-13P',
      firstName: 'John',
      lastName: 'Doe',
      dob: '10 May 1980',
      submitted: submitted,
      firm: 'WATKINS SOLICITORS INC<br>OK514R',
      type: 'Redetermination',
      redeterminationType: 'Add a proceeding',
      redeterminationId: `L-12Z-13P-redetermination-${index + 1}`,
      redeterminationOrder: index,
      redeterminationProceeding: proceeding,
      redeterminationClientRole: REDETERMINATION_CLIENT_ROLES[Math.floor(Math.random() * REDETERMINATION_CLIENT_ROLES.length)],
      redeterminationJustification: generateRedeterminationJustification(proceeding, submitted),
      delegatedFunctions: 'N/A',
      matterType: { title: 'Family', subtext: "Special Children Act" },
      isPriorAuthority: false,
      isRedetermination: true
    };
    sessionData['open-applications-all'].push(request);
    existingRequests.push(request);
  }

  const retainedRequestKeys = new Set(existingRequests.map(app => app.redeterminationId || [app.redeterminationProceeding, app.redeterminationClientRole, app.submitted, app.redeterminationJustification].join('|')));
  [
    sessionData['open-applications-all'],
    sessionData['open-applications'],
    sessionData['assigned-applications'],
    sessionData['completed-applications']
  ].filter(Array.isArray).forEach(applications => {
    for (let index = applications.length - 1; index >= 0; index -= 1) {
      const app = applications[index];
      if (app.ref !== 'L-12Z-13P' || !app.isRedetermination) continue;
      const key = app.redeterminationId || [app.redeterminationProceeding, app.redeterminationClientRole, app.submitted, app.redeterminationJustification].join('|');
      if (!retainedRequestKeys.has(key)) applications.splice(index, 1);
    }
  });
}

function ensureRedeterminationScenarioVariety(req) {
  ensureTestingScenarios(req.session.data[versionKey]);
  ensureRedeterminationRequestIds(req);
  const openApplications = req.session.data[versionKey]['open-applications-all'] || [];
  const assignedApplications = req.session.data[versionKey]['assigned-applications'] || [];
  const completedApplications = req.session.data[versionKey]['completed-applications'] || (req.session.data[versionKey]['completed-applications'] = []);
  const decisionStore = req.session.data[versionKey]['redetermination-decision-store'] || {};
  const uniqueReferences = [...new Set(openApplications.filter(app => app.isRedetermination).map(app => app.ref))];

  uniqueReferences.forEach((reference, scenarioIndex) => {
    const requests = openApplications
      .filter(app => app.ref === reference && app.isRedetermination)
      .sort((left, right) => left.redeterminationOrder - right.redeterminationOrder);
    const alreadyAssigned = assignedApplications.some(app => app.ref === reference && app.isRedetermination);
    const hasDecision = requests.some(app => {
      const stored = decisionStore[reference + '|' + app.redeterminationOrder];
      return ['Granted', 'Refused'].includes((stored && stored.status) || app.status);
    });
    if (alreadyAssigned || hasDecision || requests.length === 0 || requests[0].groupedRedeterminationFlow) return;

    if (requests.length > 3) {
      const retainedIds = new Set(requests.slice(0, 3).map(request => request.redeterminationId));
      for (let index = openApplications.length - 1; index >= 0; index -= 1) {
        const application = openApplications[index];
        if (application.ref === reference && application.isRedetermination && !retainedIds.has(application.redeterminationId)) {
          openApplications.splice(index, 1);
        }
      }
      requests.splice(3);
    }

    const initialApplicationExists = completedApplications.some(app => app.ref === reference && !app.isPriorAuthority && !app.isRedetermination);
    if (!initialApplicationExists) {
      const parent = requests[0];
      completedApplications.push({
        ref: reference,
        reference: reference,
        firstName: parent.firstName,
        lastName: parent.lastName,
        dob: parent.dob,
        submitted: parent.submitted,
        firm: parent.firm,
        type: 'Initial application',
        delegatedFunctions: 'Used',
        matterType: parent.matterType,
        isPriorAuthority: false,
        status: 'Granted',
        decisionType: 'Grant'
      });
    }

    const targetCount = (scenarioIndex % 3) + 1;
    const usedProceedings = new Set(requests.map(app => app.redeterminationProceeding));
    while (requests.length < targetCount) {
      const source = requests[0];
      const proceeding = REDETERMINATION_PROCEEDINGS.find(value => !usedProceedings.has(value))
        || REDETERMINATION_PROCEEDINGS[requests.length % REDETERMINATION_PROCEEDINGS.length];
      const order = Math.max(...requests.map(app => app.redeterminationOrder)) + 1;
      const submitted = generateRandomDate();
      const additionalRequest = {
        ...source,
        submitted: submitted,
        redeterminationId: `${reference}-redetermination-${order + 1}`,
        redeterminationOrder: order,
        redeterminationProceeding: proceeding,
        redeterminationClientRole: REDETERMINATION_CLIENT_ROLES[Math.floor(Math.random() * REDETERMINATION_CLIENT_ROLES.length)],
        redeterminationJustification: generateRedeterminationJustification(proceeding, submitted),
        status: undefined
      };
      delete additionalRequest.grantedProceeding;
      delete additionalRequest.grantJustification;
      delete additionalRequest.newProceedingDetails;
      delete additionalRequest.certificateGrantDate;
      openApplications.push(additionalRequest);
      requests.push(additionalRequest);
      usedProceedings.add(proceeding);
    }
  });
}

function ensureGroupedRedeterminationExamples(req) {
  const data = req.session.data[versionKey];
  const collections = ['open-applications-all', 'open-applications', 'assigned-applications', 'completed-applications'];
  const applications = collections.flatMap(key => data[key] || []);
  const activeReferences = new Set(applications.filter(app => app.groupedRedeterminationFlow
    && !data['grouped-redetermination-completed']?.[app.ref]).map(app => app.ref));
  const usedReferences = new Set(applications.map(app => app.ref));
  data['open-applications-all'] = data['open-applications-all'] || [];
  data['completed-applications'] = data['completed-applications'] || [];

  while (activeReferences.size < (includePriorAuthorityReview ? 12 : 8)) {
    const mock = generateMockApplications(3);
    const scenarioIndex = data['redetermination-replacement-index'] || 0;
    const reference = mock.completed[scenarioIndex % 3].ref;
    if (usedReferences.has(reference)) continue;
    data['redetermination-replacement-index'] = scenarioIndex + 1;
    const sourceReference = reference;
    const parent = mock.completed.find(app => app.ref === sourceReference);
    data['completed-applications'].push({ ...parent, ref: reference, reference });
    mock.open.filter(app => app.ref === sourceReference && app.isRedetermination).forEach(app => {
      data['open-applications-all'].push({
        ...app,
        ref: reference,
        reference,
        redeterminationId: `${reference}-redetermination-${app.redeterminationOrder + 1}`,
        groupedRedeterminationFlow: true
      });
    });
    activeReferences.add(reference);
    usedReferences.add(reference);
  }
}

function ensureOtherApplicationExamples(req) {
  const data = req.session.data[versionKey];
  const applications = ['open-applications-all', 'assigned-applications', 'completed-applications']
    .flatMap(key => data[key] || []);
  const usedReferences = new Set(applications.map(application => application.ref));
  const decisionStore = data['decision-store'] || {};

  for (const exampleType of ['initial', 'prior-authority']) {
    const activeReferences = new Set(applications.filter(application => application.comparisonExampleType === exampleType
      && !['Granted', 'Refused'].includes(decisionStore[application.ref]?.status || application.status))
      .map(application => application.ref));
    while (activeReferences.size < (includePriorAuthorityReview ? 5 : 2)) {
      let reference;
      do {
        reference = generateRandomRef();
      } while (usedReferences.has(reference));
      const application = {
        ref: reference,
        reference,
        firstName: firstNames[Math.floor(Math.random() * firstNames.length)],
        lastName: lastNames[Math.floor(Math.random() * lastNames.length)],
        dob: '12 Jan 1980',
        submitted: generateRandomDate(),
        firm: 'WATKINS SOLICITORS INC<br>OK514R',
        type: exampleType === 'initial' ? 'Initial application' : 'Prior authority',
        delegatedFunctions: exampleType === 'initial' ? 'Used' : 'N/A',
        matterType: { title: 'Family', subtext: "Special Children Act" },
        isPriorAuthority: exampleType === 'prior-authority',
        isRedetermination: false,
        comparisonExampleType: exampleType
      };
      if (application.isPriorAuthority) {
        const priorAuthorityType = activeReferences.size % 2 === 0 ? 'Expert - Psychiatrist' : 'Expert - Physiotherapist';
        const profile = pickExpertProfile(priorAuthorityType);
        Object.assign(application, {
          priorAuthorityType,
          expertName: profile.name,
          expertType: profile.type,
          expertLocation: profile.location,
          expertHours: profile.hours,
          expertMinutes: profile.minutes,
          expertRate: profile.rate,
          expertRequestedAmount: profile.requestedAmount,
          expertJustification: profile.justification
        });
        data['completed-applications'].push({
          ...application,
          type: 'Initial application',
          isPriorAuthority: false,
          comparisonExampleType: undefined,
          status: 'Granted',
          decisionType: 'Grant'
        });
      }
      data['open-applications-all'].push(application);
      usedReferences.add(reference);
      activeReferences.add(reference);
    }
  }
}

function generateMockApplications(count = 8) {
  const openApplications = [];
  const completedApplications = [];
  const generatedRefs = new Set();
  const redeterminationProceedings = REDETERMINATION_PROCEEDINGS;
  const redeterminationClientRoles = REDETERMINATION_CLIENT_ROLES;

  function uniqueRef() {
    let ref = generateRandomRef();
    while (generatedRefs.has(ref)) ref = generateRandomRef();
    generatedRefs.add(ref);
    return ref;
  }

  // Open rows are redeterminations; their granted initial applications stay completed.
  for (let i = 0; i < count; i++) {
    const ref = uniqueRef();
    const firstName = firstNames[Math.floor(Math.random() * firstNames.length)];
    const lastName  = lastNames[Math.floor(Math.random() * lastNames.length)];
    const initialSubmitted = generateRandomDate();

    // Granted initial application — goes into completed, not open
    completedApplications.push({
      ref,
      reference: ref,
      firstName,
      lastName,
      dob: '12 Jan 1980',
      submitted: initialSubmitted,
      firm: 'WATKINS SOLICITORS INC<br>OK514R',
      type: 'Initial application',
      delegatedFunctions: 'Used',
      matterType: { title: 'Family', subtext: "Special Children Act" },
      isPriorAuthority: false,
      status: 'Granted',
      decisionType: 'Grant'
    });

    const requestCount = (i % 3) + 1;

    for (let r = 0; r < requestCount; r++) {
      const redeterminationSubmitted = generateRandomDate();
      const redeterminationProceeding = redeterminationProceedings[(i + r) % redeterminationProceedings.length];
      const redeterminationType = 'Add a proceeding';

      openApplications.push({
        ref,
        reference: ref,
        firstName,
        lastName,
        dob: '12 Jan 1980',
        submitted: redeterminationSubmitted,
        firm: 'WATKINS SOLICITORS INC<br>OK514R',
        type: 'Redetermination',
        redeterminationType: redeterminationType,
        redeterminationId: `${ref}-redetermination-${r + 1}`,
        redeterminationOrder: r,
        redeterminationProceeding: redeterminationProceeding,
        redeterminationClientRole: redeterminationClientRoles[Math.floor(Math.random() * redeterminationClientRoles.length)],
        redeterminationJustification: generateRedeterminationJustification(redeterminationProceeding, redeterminationSubmitted),
        delegatedFunctions: 'N/A',
        matterType: { title: 'Family', subtext: "Special Children Act" },
        isPriorAuthority: false,
        isRedetermination: true,
        groupedRedeterminationFlow: true
      });
    }

  }

  return { open: openApplications, completed: completedApplications };
}

const LINKED_CASE_COUNT_PATTERN = [1, 2, 3, 4, 2];
const STANDALONE_CASE_INTERVAL = 4;
const DEMO_REPLACEMENT_SCENARIOS = ['linked-initial', 'late-linked-initial', 'prior-authority'];

function assignLinkedCaseMetadata(openApplications) {
  if (!Array.isArray(openApplications) || openApplications.length === 0) {
    return {};
  }

  const usedRefs = new Set(openApplications.map(app => app.ref));
  const linkedCasesByReference = {};
  const metadataByRef = {};
  const linkedRows = openApplications.length;

  function uniqueSyntheticRef() {
    let synthetic = generateRandomRef();
    while (usedRefs.has(synthetic)) {
      synthetic = generateRandomRef();
    }
    usedRefs.add(synthetic);
    return synthetic;
  }

  for (let i = 0; i < linkedRows; i++) {
    const app = openApplications[i];
    if (!app || !app.ref) continue;

    if (app.isRedetermination || app.isPriorAuthorityReview) {
      delete app.linkedCaseGroupId;
      delete app.linkedCaseCount;
      delete app.linkedCaseRole;
      delete app.linkedCaseRefs;
      continue;
    }

    if (typeof app.isStandaloneLinkedCase === 'undefined') {
      app.isStandaloneLinkedCase = !app.isPriorAuthority && !app.isRedetermination && (i + 1) % STANDALONE_CASE_INTERVAL === 0;
    }

    if (app.isStandaloneLinkedCase) {
      if (!app.lateLinkedCaseRows) {
        const leadReference = uniqueSyntheticRef();
        const existingAssociatedReference = uniqueSyntheticRef();
        app.linkedCaseGroupId = `LG-LATE-${i + 1}-${app.ref}`;
        app.linkedCaseRole = 'Associated';
        app.lateLinkedCaseRows = [
          {
            role: 'Lead',
            firstName: firstNames[(i + 1) % firstNames.length],
            middleName: '',
            lastName: lastNames[(i + 1) % lastNames.length],
            reference: leadReference,
            status: 'Granted',
            statusClass: 'govuk-tag--green'
          },
          {
            role: 'Associated',
            firstName: firstNames[(i + 3) % firstNames.length],
            middleName: '',
            lastName: lastNames[(i + 3) % lastNames.length],
            reference: existingAssociatedReference,
            status: 'Refused',
            statusClass: 'govuk-tag--red'
          },
          {
            role: 'Associated',
            firstName: app.firstName || 'Unknown',
            middleName: '',
            lastName: app.lastName || 'Unknown',
            reference: app.ref,
            status: 'Submitted',
            statusClass: 'govuk-tag--pink'
          }
        ];
      }

      app.linkedCaseCount = app.lateLinkedCaseRows.length - 1;
      app.linkedCaseRefs = app.lateLinkedCaseRows.map(row => row.reference);
      app.lateLinkedCaseRows.forEach(row => {
        linkedCasesByReference[row.reference] = app.lateLinkedCaseRows;
      });
      continue;
    }

    if (!metadataByRef[app.ref]) {
      const linkedCaseCount = LINKED_CASE_COUNT_PATTERN[i % LINKED_CASE_COUNT_PATTERN.length];
      const associatedRefs = [];

      for (let j = 0; j < linkedCaseCount; j++) {
        associatedRefs.push(uniqueSyntheticRef());
      }

      metadataByRef[app.ref] = {
        groupId: `LG-${i + 1}-${app.ref}`,
        linkedCaseCount: linkedCaseCount,
        associatedRefs: associatedRefs,
        leadFirstName: app.firstName || 'Unknown',
        leadLastName: app.lastName || 'Unknown'
      };
    }
  }

  openApplications.forEach(app => {
    if (app && app.isRedetermination) {
      delete app.linkedCaseGroupId;
      delete app.linkedCaseCount;
      delete app.linkedCaseRole;
      delete app.linkedCaseRefs;
      return;
    }
    const metadata = app && app.ref ? metadataByRef[app.ref] : null;

    if (!metadata) {
      if (app && app.isStandaloneLinkedCase && app.lateLinkedCaseRows) {
        return;
      }
      delete app.linkedCaseGroupId;
      delete app.linkedCaseCount;
      delete app.linkedCaseRole;
      delete app.linkedCaseRefs;
      return;
    }

    app.linkedCaseGroupId = metadata.groupId;
    app.linkedCaseCount = metadata.linkedCaseCount;
    app.linkedCaseRole = 'Lead';
    app.linkedCaseRefs = [app.ref, ...metadata.associatedRefs];

    if (!linkedCasesByReference[app.ref]) {
      const groupedRows = [
        {
          role: 'Lead',
          firstName: metadata.leadFirstName,
          middleName: '',
          lastName: metadata.leadLastName,
          reference: app.ref,
          status: 'Submitted',
          statusClass: 'govuk-tag--pink'
        },
        ...metadata.associatedRefs.map((ref, index) => ({
          role: 'Associated',
          firstName: firstNames[(index + 2) % firstNames.length],
          middleName: '',
          lastName: lastNames[(index + 4) % lastNames.length],
          reference: ref,
          status: 'Submitted',
          statusClass: 'govuk-tag--pink'
        }))
      ];

      // Persist lookups for both lead and associated references so details pages
      // can show linked cases regardless of which ref is opened.
      linkedCasesByReference[app.ref] = groupedRows;
      metadata.associatedRefs.forEach(associatedRef => {
        linkedCasesByReference[associatedRef] = groupedRows;
      });
    }
  });

  return linkedCasesByReference;
}

function applicationVariantKey(app) {
  if (app.isPriorAuthorityReview) return `${app.ref}|prior-authority-review`;
  if (app.isPriorAuthority) return `${app.ref}|prior-authority`;
  if (app.isRedetermination) return `${app.ref}|redetermination|${app.redeterminationId || app.redeterminationOrder || 0}`;
  return `${app.ref}|initial`;
}

function ensureRedeterminationRequestIds(req) {
  const collections = [
    req.session.data[versionKey]['open-applications-all'] || [],
    req.session.data[versionKey]['open-applications'] || [],
    req.session.data[versionKey]['assigned-applications'] || [],
    req.session.data[versionKey]['completed-applications'] || []
  ];
  const requestBySignature = new Map();
  const nextOrderByReference = new Map();
  const usedOrdersByReference = new Map();
  const requestTypes = req.session.data[versionKey]['mock-request-types']
    || (req.session.data[versionKey]['mock-request-types'] = {});
  for (const reference of Object.keys(requestTypes)) {
    if (requestTypes[reference] === 'Increase scope limitations') requestTypes[reference] = 'Increase scope limitation';
  }
  const assignedReferences = new Set((req.session.data[versionKey]['assigned-applications'] || []).map(application => application.ref));
  const decidedReferences = new Set(Object.keys(req.session.data[versionKey]['redetermination-decision-store'] || {}).map(key => key.split('|')[0]));
  const availableReferences = [...new Set((req.session.data[versionKey]['open-applications-all'] || [])
    .filter(application => application.isRedetermination && application.ref !== 'L-12Z-13P'
      && !testingScenarioReferences.includes(application.ref)
      && !assignedReferences.has(application.ref) && !decidedReferences.has(application.ref))
    .map(application => application.ref))];
  for (const type of ['Increase cost limit', 'Increase scope limitation']) {
    let count = availableReferences.filter(reference => requestTypes[reference] === type).length;
    const candidates = [...availableReferences].reverse().filter(reference => !requestTypes[reference]);
    while (count < 2 && candidates.length > 2) {
      requestTypes[candidates.shift()] = type;
      count += 1;
    }
  }

  collections.flat().forEach(application => {
    if (!application.isRedetermination || !Number.isInteger(application.redeterminationOrder)) return;
    if (!usedOrdersByReference.has(application.ref)) usedOrdersByReference.set(application.ref, new Set());
    usedOrdersByReference.get(application.ref).add(application.redeterminationOrder);
  });

  collections.forEach(collection => {
    collection.forEach(application => {
      if (!application.isRedetermination) return;
      application.redeterminationType = requestTypes[application.ref] || 'Add proceedings';
      const signature = [
        application.ref,
        application.redeterminationProceeding,
        application.redeterminationClientRole,
        application.submitted,
        application.redeterminationJustification
      ].join('|');
      const existing = requestBySignature.get(signature);
      let order = Number.isInteger(application.redeterminationOrder)
        ? application.redeterminationOrder
        : existing && existing.order;
      if (!Number.isInteger(order)) {
        order = nextOrderByReference.get(application.ref) || 0;
        const usedOrders = usedOrdersByReference.get(application.ref) || new Set();
        while (usedOrders.has(order)) order += 1;
        usedOrders.add(order);
        usedOrdersByReference.set(application.ref, usedOrders);
        nextOrderByReference.set(application.ref, order + 1);
      }
      const id = application.redeterminationId || (existing && existing.id) || `${application.ref}-redetermination-${order + 1}`;

      application.redeterminationId = id;
      application.redeterminationOrder = order;
      requestBySignature.set(signature, { id, order });
    });
  });
}

function getRedeterminationsForReference(req, reference) {
  ensureRedeterminationRequestIds(req);
  return getRedeterminationsFromData(req.session.data[versionKey], reference);
}

function removeResolvedRedeterminationGroupFromList(req, reference) {
  const redeterminations = getRedeterminationsForReference(req, reference);
  if (redeterminations.length === 0 || redeterminations.some(request => !['Granted', 'Refused'].includes(request.status))) return;

  const assignedApplications = req.session.data[versionKey]['assigned-applications'] || [];
  const resolvedAssignedRequests = assignedApplications.filter(application => application.ref === reference && application.isRedetermination);
  if (resolvedAssignedRequests.length === 0) return;

  if (!req.session.data[versionKey]['completed-applications']) req.session.data[versionKey]['completed-applications'] = [];
  const completedRequestIds = new Set(req.session.data[versionKey]['completed-applications']
    .filter(application => application.isRedetermination)
    .map(application => application.redeterminationId));
  resolvedAssignedRequests.forEach(application => {
    if (!completedRequestIds.has(application.redeterminationId)) {
      req.session.data[versionKey]['completed-applications'].push({ ...application });
    }
  });
  req.session.data[versionKey]['assigned-applications'] = assignedApplications.filter(application => !(application.ref === reference && application.isRedetermination));
}

function groupAssignedRedeterminations(req, applications) {
  const decisionStore = req.session.data[versionKey]['redetermination-decision-store'] || {};
  applications.forEach(application => {
    if (!application.isRedetermination) return;
    const storedDecision = decisionStore[application.ref + '|' + application.redeterminationOrder];
    if (storedDecision && storedDecision.status) application.status = storedDecision.status;
  });
  return groupRedeterminationApplications(applications);
}

function generateReplacementOpenApplication(preferredType, existingVariantKeys = new Set(), scenario = 'linked-initial') {
  const maxAttempts = 8;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const refillData = generateMockApplications(6);
    let candidates = refillData.open;

    if (scenario === 'prior-authority') {
      candidates = candidates.filter(app => app.isPriorAuthority);
    } else {
      candidates = candidates.filter(app => !app.isPriorAuthority);
    }

    candidates = candidates.filter(app => !existingVariantKeys.has(applicationVariantKey(app)));

    if (candidates.length > 0) {
      const replacement = candidates[Math.floor(Math.random() * candidates.length)];
      if (scenario === 'late-linked-initial') {
        replacement.isStandaloneLinkedCase = true;
      }
      return {
        replacement: replacement,
        completed: refillData.completed
      };
    }
  }

  const fallback = generateMockApplications(6);
  const fallbackCandidates = scenario === 'prior-authority'
    ? fallback.open.filter(app => app.isPriorAuthority)
    : fallback.open.filter(app => !app.isPriorAuthority);
  const fallbackReplacement = fallbackCandidates.find(app => !existingVariantKeys.has(applicationVariantKey(app))) || fallbackCandidates[0] || fallback.open[0];
  if (scenario === 'late-linked-initial') {
    fallbackReplacement.isStandaloneLinkedCase = true;
  }
  return {
    replacement: fallbackReplacement,
    completed: fallback.completed
  };
}

router.get('/open-applications', function(req, res) {
  resetCompletedLouiseScenario(req.session.data[versionKey]);
  if (!req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = [];
  }

  // Keep a stable open-applications source for the session so references remain searchable.
  if (!req.session.data[versionKey]['open-applications-all'] || !req.session.data[versionKey]['open-applications-all'].some(app => app.isRedetermination)) {
    const mockData = generateMockApplications(8);
    const reviews = (req.session.data[versionKey]['open-applications-all'] || []).filter(application => application.isPriorAuthorityReview);
    req.session.data[versionKey]['open-applications-all'] = [...mockData.open, ...reviews];
    const generatedLinkedCases = assignLinkedCaseMetadata(req.session.data[versionKey]['open-applications-all']);
    req.session.data[versionKey]['linked-cases-by-reference-v4'] = {
      ...(req.session.data[versionKey]['linked-cases-by-reference-v4'] || {}),
      ...generatedLinkedCases
    };
    req.session.data[versionKey]['open-applications'] = null; // reset derived copy
    // Seed completed-applications with the granted initial apps linked to PA requests
    if (!req.session.data[versionKey]['completed-applications']) {
      req.session.data[versionKey]['completed-applications'] = [];
    }
    // Remove any previously seeded mock completed entries and re-add fresh ones
    req.session.data[versionKey]['completed-applications'] = req.session.data[versionKey]['completed-applications']
      .filter(a => a._mockGenerated !== true);
    mockData.completed.forEach(a => {
      a._mockGenerated = true;
      req.session.data[versionKey]['completed-applications'].push(a);
    });
  }
  ensureRedeterminationScenarioVariety(req);
  if (isStandalonePrototype) ensureGroupedRedeterminationExamples(req);
  ensureOtherApplicationExamples(req);
  ensureRedeterminationRequestIds(req);
  [...(req.session.data[versionKey]['open-applications-all'] || []), ...(req.session.data[versionKey]['completed-applications'] || [])]
    .forEach(application => {
      recordApplicationReceived(req, application);
      recordRedeterminationSubmitted(req, application);
    });
  [...new Set((req.session.data[versionKey]['open-applications-all'] || [])
    .filter(application => application.groupedRedeterminationFlow)
    .map(application => application.ref))]
    .forEach(reference => ensureGeneratedRedeterminationHistory(req, reference));
  const priorAuthorityReferences = [...new Set((req.session.data[versionKey]['open-applications-all'] || [])
    .filter(application => application.isPriorAuthority)
    .map(application => application.ref))];
  const retainedPriorAuthorityReferences = new Set(priorAuthorityReferences.slice(0, includePriorAuthorityReview ? 5 : 2));
  req.session.data[versionKey]['open-applications-all'] = (req.session.data[versionKey]['open-applications-all'] || [])
    .filter(application => !application.isPriorAuthority || retainedPriorAuthorityReferences.has(application.ref));
  if (includePriorAuthorityReview) ensureOpenPriorAuthorityReviews(req.session.data[versionKey], generateRandomRef);
  let applications = [...req.session.data[versionKey]['open-applications-all']];

  const decisionStore = req.session.data[versionKey]['decision-store'] || {};
  const redeterminationDecisionStore = req.session.data[versionKey]['redetermination-decision-store'] || {};
  applications = applications.filter(app => {
    if (app.isRedetermination) {
      const storedDecision = redeterminationDecisionStore[app.ref + '|' + app.redeterminationOrder];
      const status = (storedDecision && storedDecision.status) || app.status;
      return !['Granted', 'Refused'].includes(status);
    }
    if (app.isPriorAuthority) return true;
    const storedDecision = decisionStore[app.ref];
    const status = (storedDecision && storedDecision.status) || app.status;
    return !['Granted', 'Refused'].includes(status);
  });

  // Remove applications already in a caseworker's list from open applications.
  const assignedKeys = new Set((req.session.data[versionKey]['assigned-applications'] || []).map(applicationVariantKey));
  applications = applications.filter(app => !assignedKeys.has(applicationVariantKey(app)));
  const generatedLinkedCases = assignLinkedCaseMetadata(applications);
  req.session.data[versionKey]['linked-cases-by-reference-v4'] = {
    ...(req.session.data[versionKey]['linked-cases-by-reference-v4'] || {}),
    ...generatedLinkedCases
  };

  // Restore any stored decisions from decision-store
  if (req.session.data[versionKey]['decision-store']) {
    applications.forEach(app => {
      restoreDecisionData(app, req.session.data[versionKey]['decision-store']);
    });
  }

  // Apply filters based on query parameters
  const { applicationType, matterType, categories } = req.query;

  let filteredApps = applications;

  console.log('Query params:', req.query);

  // Filter by application type
  if (applicationType) {
    console.log('Filtering by applicationType');
    let selectedTypes = Array.isArray(applicationType) ? applicationType : [applicationType];
    // Remove _unchecked values
    selectedTypes = selectedTypes.filter(t => t !== '_unchecked');
    console.log('selectedTypes after filter:', selectedTypes);

    if (selectedTypes.length > 0) {
      filteredApps = filteredApps.filter(app => {
        for (let type of selectedTypes) {
          if (type === 'initial' && !app.isPriorAuthority && !app.isRedetermination && !app.isPriorAuthorityReview) return true;
          if (type === 'prior-authority-review' && app.isPriorAuthorityReview) return true;
          if (type === 'prior' && app.isPriorAuthority) return true;
          if (type === 'add-proceedings' && app.isRedetermination && app.redeterminationType === 'Add proceedings') return true;
          if (type === 'increase-cost-limit' && app.redeterminationType === 'Increase cost limit') return true;
          if (type === 'increase-scope-limitations' && app.redeterminationType === 'Increase scope limitation') return true;
          if (type === 'redetermination' && app.isRedetermination) return true;
        }
        return false;
      });
      console.log('After applicationType filter:', filteredApps.length);
    }
  }

  // Filter by matter type
  if (matterType) {
    console.log('Filtering by matterType');
    let selectedMatters = Array.isArray(matterType) ? matterType : [matterType];
    // Remove _unchecked values
    selectedMatters = selectedMatters.filter(m => m !== '_unchecked');
    console.log('selectedMatters after filter:', selectedMatters);

    if (selectedMatters.length > 0) {
      filteredApps = filteredApps.filter(app => {
        for (let matter of selectedMatters) {
          if (matter === 'sca' && app.matterType.title === 'Family') return true;
        }
        return false;
      });
      console.log('After matterType filter:', filteredApps.length);
    }
  }

  // Filter by categories (for prior authority applications only)
  if (categories) {
    console.log('Filtering by categories');
    let selectedCategories = Array.isArray(categories) ? categories : [categories];
    // Remove _unchecked values
    selectedCategories = selectedCategories.filter(c => c !== '_unchecked');
    console.log('selectedCategories after filter:', selectedCategories);

    if (selectedCategories.length > 0) {
      filteredApps = filteredApps.filter(app => {
        if (!app.isPriorAuthority && !app.isPriorAuthorityReview) return true; // Pass through non-prior-authority apps

        for (let cat of selectedCategories) {
          if (cat === 'expert' && app.priorAuthorityType && app.priorAuthorityType.includes('Expert')) return true;
          if (cat === 'junior-counsel' && app.priorAuthorityType && app.priorAuthorityType.includes('Counsel')) return true;
          if (cat === 'expenses' && app.priorAuthorityType && app.priorAuthorityType.includes('expenses')) return true;
        }
        return false;
      });
      console.log('After categories filter:', filteredApps.length);
    }
  }

  console.log('Final filtered apps:', filteredApps.length);

  filteredApps = groupRedeterminationApplications(filteredApps);
  filteredApps = sortApplicationsBySubmittedDate(filteredApps);

  // Keep full, unfiltered open applications in session for routes like search and add-by-reference.
  req.session.data[versionKey]['open-applications'] = applications;

  res.render('v6-v5/open-applications.njk', {
    pageTitle: 'Open applications',
    applications: filteredApps,
    selectedApplicationTypes: [].concat(req.query.applicationType || []),
    query: req.query
  });
});

// Isolated reassignment prototype flow (uses auto-stored form data)
router.get('/your-list', function(req, res) {
  if (!req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = [];
  }

  const reassigned = req.session.data[versionKey]['reassigned'];
  const reassignedTo = req.session.data[versionKey]['reassign-to'];
  const reassignedCaseCount = Number(req.session.data[versionKey]['reassigned-case-count'] || 0);
  req.session.data[versionKey]['reassigned'] = null;
  req.session.data[versionKey]['reassign-to'] = null;
  req.session.data[versionKey]['reassigned-case-count'] = null;

  res.render('v6-v5/your-list.html', {
    pageTitle: 'Your list',
    applications: req.session.data[versionKey]['assigned-applications'],
    reassigned: reassigned,
    reassignedTo: reassignedTo,
    reassignedCaseCount: reassignedCaseCount
  });
});

router.get('/reassign', function(req, res) {
  const ref = req.query.reference || req.session.data[versionKey]['reassign-reference'] || null;
  const queryIsPriorAuthority = req.query.isPriorAuthority;
  const requestedIsPriorAuthority = queryIsPriorAuthority === 'true';
  const hasVariantQuery = typeof queryIsPriorAuthority !== 'undefined';
  if (req.query.reference) {
    req.session.data[versionKey]['reassign-reference'] = req.query.reference;
  }
  if (hasVariantQuery) {
    req.session.data[versionKey]['reassign-is-prior-authority'] = requestedIsPriorAuthority;
  }

  let application = null;
  if (ref && req.session.data[versionKey]['assigned-applications']) {
    if (hasVariantQuery) {
      application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref && Boolean(app.isPriorAuthority) === requestedIsPriorAuthority) || null;
    }
    if (!application && typeof req.session.data[versionKey]['reassign-is-prior-authority'] !== 'undefined') {
      application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref && Boolean(app.isPriorAuthority) === Boolean(req.session.data[versionKey]['reassign-is-prior-authority'])) || null;
    }
    if (!application) {
      application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref) || null;
    }
  }

  const isPriorAuthority = application ? Boolean(application.isPriorAuthority) : requestedIsPriorAuthority;
  req.session.data[versionKey]['reassign-is-prior-authority'] = isPriorAuthority;

  res.render('v6-v5/reassign.html', {
    pageTitle: 'Select who you want to reassign this case to',
    reference: ref,
    application: application,
    isPriorAuthority: isPriorAuthority
  });
});

router.post('/confirm-reassign', function(req, res) {
  if (req.body.reference) {
    req.session.data[versionKey]['reassign-reference'] = req.body.reference;
  }
  if (typeof req.body.isPriorAuthority !== 'undefined') {
    req.session.data[versionKey]['reassign-is-prior-authority'] = req.body.isPriorAuthority === 'true';
  }
  res.redirect(basePath + '/confirm-reassign');
});

router.get('/confirm-reassign', function(req, res) {
  const ref = req.session.data[versionKey]['reassign-reference'] || null;
  const isPriorAuthority = Boolean(req.session.data[versionKey]['reassign-is-prior-authority']);
  let application = null;

  if (ref && req.session.data[versionKey]['assigned-applications']) {
    application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref && Boolean(app.isPriorAuthority) === isPriorAuthority) || null;
    if (!application) {
      application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref) || null;
    }
  }

  res.render('v6-v5/confirm-reassign.html', {
    pageTitle: 'Confirm you want to reassign this case?',
    reference: ref,
    application: application,
    isPriorAuthority: application ? Boolean(application.isPriorAuthority) : isPriorAuthority
  });
});

router.post('/your-list', function(req, res) {
  const ref = req.body.reference || req.session.data[versionKey]['reassign-reference'];
  const isPriorAuthority = (typeof req.body.isPriorAuthority !== 'undefined')
    ? req.body.isPriorAuthority === 'true'
    : Boolean(req.session.data[versionKey]['reassign-is-prior-authority']);

  const assignedApplications = req.session.data[versionKey]['assigned-applications'] || [];
  const beforeCount = assignedApplications.length;

  if (ref && assignedApplications.length > 0) {
    const linkedGroupRows = req.session.data[versionKey]['linked-cases-by-reference-v4'] && req.session.data[versionKey]['linked-cases-by-reference-v4'][ref]
      ? req.session.data[versionKey]['linked-cases-by-reference-v4'][ref]
      : [];
    const linkedGroupRefs = [...new Set(linkedGroupRows.map(row => row.reference).filter(Boolean))];

    req.session.data[versionKey]['assigned-applications'] = assignedApplications.filter(app => {
      if (isPriorAuthority) {
        return !(app.ref === ref && Boolean(app.isPriorAuthority));
      }

      if (Boolean(app.isPriorAuthority)) {
        return true;
      }

      if (linkedGroupRefs.length > 0) {
        return !linkedGroupRefs.includes(app.ref);
      }

      return app.ref !== ref;
    });
  }

  const afterCount = (req.session.data[versionKey]['assigned-applications'] || []).length;
  req.session.data[versionKey]['reassigned-case-count'] = Math.max(beforeCount - afterCount, 0);

  if (req.body['reassigned']) {
    req.session.data[versionKey]['reassigned'] = req.body['reassigned'];
  }
  if (req.body['reassign-to']) {
    req.session.data[versionKey]['reassign-to'] = req.body['reassign-to'];
  }

  req.session.data[versionKey]['reassign-reference'] = null;
  req.session.data[versionKey]['reassign-is-prior-authority'] = null;

  // If we came from the main v6 journey, return there with a success banner
  if (ref) {
    addHistoryEvent(req, ref, 'Application reassigned', req.body['reassign-to'] || 'Caseworker');
    res.redirect(basePath + '/yourlist');
    return;
  }

  // Keep isolated example journey working
  res.redirect(basePath + '/your-list');
});

router.get('/yourlist', function(req, res) {
  if (!req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = [];
  }
  ensureRedeterminationRequestIds(req);

  const reassigned = req.session.data[versionKey]['reassigned'];
  const reassignedTo = req.session.data[versionKey]['reassign-to'];
  const reassignedCaseCount = Number(req.session.data[versionKey]['reassigned-case-count'] || 0);
  req.session.data[versionKey]['reassigned'] = null;
  req.session.data[versionKey]['reassign-to'] = null;
  req.session.data[versionKey]['reassigned-case-count'] = null;

  // Restore any stored decisions from decision-store
  if (req.session.data[versionKey]['decision-store']) {
    req.session.data[versionKey]['assigned-applications'].forEach(app => {
      restoreDecisionData(app, req.session.data[versionKey]['decision-store']);
    });
  }

  const applications = groupAssignedRedeterminations(req, req.session.data[versionKey]['assigned-applications']);

  res.render('v6-v5/my-applications.html', {
    pageTitle: 'Your list',
    applications: applications,
    reassigned: reassigned,
    reassignedTo: reassignedTo,
    reassignedCaseCount: reassignedCaseCount
  });
});

router.get('/assigned-to-others', function(req, res) {
  if (!includePriorAuthorityReview) return res.status(404).send('Page not found');
  const data = req.session.data[versionKey];
  const query = typeof req.query.caseworker === 'string' ? req.query.caseworker.trim() : '';
  const colleague = findColleague(query);
  const success = data['colleague-assignment-success'];
  delete data['colleague-assignment-success'];
  res.render('v6/assigned-to-others.njk', {
    pageTitle: colleague ? `${colleague.name}'s list` : 'Search other work list',
    colleagueListLayout: 'v6-v5/my-applications.html',
    colleagueJourneyBase: basePath,
    colleagues, colleague, query,
    error: query && !colleague ? 'Select a caseworker from the list' : null,
    applications: colleague ? sortApplicationsBySubmittedDate(data['consolidated-colleague-applications-v6'].filter(app => app.caseworker === colleague.name)) : [],
    success: success && colleague && success.colleague === colleague.name ? success : null
  });
});

router.post('/assigned-to-others/assign', function(req, res) {
  if (!includePriorAuthorityReview) return res.status(404).send('Page not found');
  const data = req.session.data[versionKey];
  const colleague = findColleague(req.body.caseworker);
  if (!colleague) return res.status(400).send('Select a valid caseworker');
  const applications = data['consolidated-colleague-applications-v6'];
  const index = applications.findIndex(app => app.ref === req.body.reference
    && Boolean(app.isPriorAuthority) === (req.body.isPriorAuthority === 'true')
    && app.caseworker === colleague.name);
  if (index === -1) return res.status(404).send('Application is not in this caseworker’s list');
  const application = applications[index];
  const assigned = data['assigned-applications'] || (data['assigned-applications'] = []);
  const variant = applicationVariantKey(application);
  if (assigned.some(app => applicationVariantKey(app) === variant)) {
    return res.status(409).send('Application is already in your list');
  }
  applications.splice(index, 1);
  application.caseworker = currentCaseworker;
  application.assignedFromColleague = colleague.name;
  assigned.push(application);
  for (const key of ['open-applications-all', 'open-applications']) {
    if (data[key]) data[key] = data[key].filter(app => applicationVariantKey(app) !== variant);
  }
  recordApplicationReceived(req, application);
  addHistoryEvent(req, application.ref, 'Application assigned to ' + currentCaseworker, currentCaseworker,
    `Assigned from ${colleague.name}'s list.`);
  data['colleague-assignment-success'] = { reference: application.ref, colleague: colleague.name };
  res.redirect(basePath + '/assigned-to-others?caseworker=' + encodeURIComponent(colleague.name));
});

router.get('/add-application/:reference', function(req, res) {
  if (includePriorAuthorityReview && req.session.data[versionKey]['consolidated-colleague-applications-v6'].some(app =>
    app.ref === req.params.reference && (!req.query.isPriorAuthority || Boolean(app.isPriorAuthority) === (req.query.isPriorAuthority === 'true')))) {
    return res.status(409).send('This application is assigned to another caseworker. Use Assigned to others to assign it to your list.');
  }
  if (!req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = [];
  }

  const ref = req.params.reference;
  const isPriorAuthorityRequested = req.query.isPriorAuthority === 'true';
  const hasPriorAuthorityParam = typeof req.query.isPriorAuthority !== 'undefined';
  const isRedeterminationRequested = req.query.isRedetermination === 'true';
  const hasRedeterminationParam = typeof req.query.isRedetermination !== 'undefined';
  const assignedCaseworker = caseworkers[Math.floor(Math.random() * caseworkers.length)];

  // Regenerate open applications to ensure we have current data
  if (!req.session.data[versionKey]['open-applications']) {
    req.session.data[versionKey]['open-applications'] = req.session.data[versionKey]['open-applications-all'] || [];
  }

  if (!req.session.data[versionKey]['open-applications-all']) {
    req.session.data[versionKey]['open-applications-all'] = [];
  }
  ensureRedeterminationRequestIds(req);

  // Get the full application data from open applications, matching requested variant when provided.
  let openApp = null;
  if (req.session.data[versionKey]['open-applications']) {
    if (hasRedeterminationParam) {
      const requestedOrder = Number(req.query.redeterminationIndex);
      openApp = req.session.data[versionKey]['open-applications'].find(app => app.ref === ref
        && Boolean(app.isRedetermination) === isRedeterminationRequested
        && (!isRedeterminationRequested || app.redeterminationOrder === requestedOrder)) || null;
    } else if (hasPriorAuthorityParam) {
      openApp = req.session.data[versionKey]['open-applications'].find(app => app.ref === ref && app.isPriorAuthority === isPriorAuthorityRequested) || null;
    }
    if (!openApp && !hasRedeterminationParam) {
      openApp = req.session.data[versionKey]['open-applications'].find(app => app.ref === ref) || null;
    }
  }

  const linkedGroupRows = req.session.data[versionKey]['linked-cases-by-reference-v4'] && req.session.data[versionKey]['linked-cases-by-reference-v4'][ref]
    ? req.session.data[versionKey]['linked-cases-by-reference-v4'][ref]
    : [];
  const targetRefs = openApp && (openApp.isRedetermination || openApp.isPriorAuthorityReview || openApp.comparisonExampleType)
    ? [ref]
    : openApp && openApp.isStandaloneLinkedCase
    ? [ref]
    : linkedGroupRows.length > 0
    ? [...new Set(linkedGroupRows.map(item => item.reference).filter(Boolean))]
    : [ref];

  const linkedRowByRef = {};
  linkedGroupRows.forEach(row => {
    if (row && row.reference) linkedRowByRef[row.reference] = row;
  });

  const addedDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  const addedRefs = [];

  function isAlreadyAssigned(targetRef, application) {
    const targetApplication = application ? { ...application, ref: targetRef } : { ref: targetRef };
    return req.session.data[versionKey]['assigned-applications'].some(app => applicationVariantKey(app) === applicationVariantKey(targetApplication));
  }

  function buildAssignedApp(targetRef, sourceApplication) {
    const isPrimaryRef = targetRef === ref;
    const linkedRow = linkedRowByRef[targetRef] || null;

    const firstName = isPrimaryRef
      ? (sourceApplication ? sourceApplication.firstName : 'Unknown')
      : (linkedRow ? linkedRow.firstName : 'Unknown');
    const lastName = isPrimaryRef
      ? (sourceApplication ? sourceApplication.lastName : 'Unknown')
      : (linkedRow ? linkedRow.lastName : 'Unknown');

    return {
      ...(isPrimaryRef && sourceApplication ? sourceApplication : {}),
      ref: targetRef,
      reference: targetRef,
      firstName: firstName,
      lastName: lastName,
      dob: sourceApplication ? sourceApplication.dob : 'N/A',
      submitted: sourceApplication ? sourceApplication.submitted : 'N/A',
      firm: sourceApplication ? sourceApplication.firm : 'WATKINS SOLICITORS INC<br>OK514R',
      type: isPrimaryRef && sourceApplication ? sourceApplication.type : 'Initial application',
      delegatedFunctions: isPrimaryRef && sourceApplication ? sourceApplication.delegatedFunctions : 'Used',
      matterType: sourceApplication ? sourceApplication.matterType : { title: 'Family', subtext: "Special Children Act" },
      isPriorAuthority: isPrimaryRef && sourceApplication ? Boolean(sourceApplication.isPriorAuthority) : false,
      isRedetermination: isPrimaryRef && sourceApplication ? Boolean(sourceApplication.isRedetermination) : false,
      priorAuthorityType: isPrimaryRef && sourceApplication ? sourceApplication.priorAuthorityType : null,
      redeterminationType: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationType : null,
      redeterminationId: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationId : null,
      redeterminationOrder: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationOrder : null,
      redeterminationProceeding: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationProceeding : null,
      redeterminationClientRole: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationClientRole : null,
      redeterminationJustification: isPrimaryRef && sourceApplication ? sourceApplication.redeterminationJustification : null,
      groupedRedeterminationFlow: isPrimaryRef && sourceApplication ? Boolean(sourceApplication.groupedRedeterminationFlow) : false,
      comparisonExampleType: isPrimaryRef && sourceApplication ? sourceApplication.comparisonExampleType : undefined,
      linkedCaseGroupId: sourceApplication && sourceApplication.linkedCaseGroupId ? sourceApplication.linkedCaseGroupId : null,
      caseworker: assignedCaseworker,
      addedDate: addedDate,
      lastUpdated: addedDate
    };
  }

  const applicationsToAssign = openApp && openApp.isRedetermination
    ? req.session.data[versionKey]['open-applications'].filter(application => application.ref === ref && application.isRedetermination)
      .map(application => ({ reference: ref, application }))
    : targetRefs.map(targetRef => ({ reference: targetRef, application: targetRef === ref ? openApp : null }));

  applicationsToAssign.forEach(({ reference: targetRef, application: targetApplication }) => {

    if (isAlreadyAssigned(targetRef, targetApplication)) {
      return;
    }

    const assignedApp = buildAssignedApp(targetRef, targetApplication);

    if (req.session.data[versionKey]['decision-store'] && req.session.data[versionKey]['decision-store'][targetRef]) {
      const stored = req.session.data[versionKey]['decision-store'][targetRef];
      assignedApp.status = stored.status;
      assignedApp.decisionDate = stored.decisionDate;
      assignedApp.decisionType = stored.decisionType;
      if (stored.certDate) assignedApp.certDate = stored.certDate;
      if (stored.refusalReason) assignedApp.refusalReason = stored.refusalReason;
    }

    req.session.data[versionKey]['assigned-applications'].push(assignedApp);
    if (!addedRefs.includes(targetRef)) addedRefs.push(targetRef);
  });

  req.session.data[versionKey]['open-applications-all'] = req.session.data[versionKey]['open-applications-all'].filter(app => {
    if (app.ref !== ref) return true;
    if (hasRedeterminationParam) {
      if (Boolean(app.isRedetermination) !== isRedeterminationRequested) return true;
      if (isRedeterminationRequested) return false;
      return false;
    }
    if (hasPriorAuthorityParam) return app.isPriorAuthority !== isPriorAuthorityRequested;
    return false;
  });

  const remainingOpenApplications = req.session.data[versionKey]['open-applications-all'];
  const initialCount = remainingOpenApplications.filter(app => !app.isPriorAuthority).length;
  const priorCount = remainingOpenApplications.filter(app => app.isPriorAuthority).length;
  const preferredReplacementType = initialCount > priorCount
    ? 'prior'
    : priorCount > initialCount
      ? 'initial'
      : (Math.random() > 0.5 ? 'initial' : 'prior');

  const existingVariantKeys = new Set();
  (req.session.data[versionKey]['open-applications-all'] || []).forEach(app => {
    existingVariantKeys.add(applicationVariantKey(app));
  });
  (req.session.data[versionKey]['assigned-applications'] || []).forEach(app => {
    existingVariantKeys.add(applicationVariantKey(app));
  });

  const replacementScenarioIndex = req.session.data[versionKey]['demo-replacement-scenario-index'] || 0;
  const replacementScenario = DEMO_REPLACEMENT_SCENARIOS[
    replacementScenarioIndex % DEMO_REPLACEMENT_SCENARIOS.length
  ];
  req.session.data[versionKey]['demo-replacement-scenario-index'] = replacementScenarioIndex + 1;
  const refillData = { completed: [] };
  const refreshedLinkedCases = assignLinkedCaseMetadata(req.session.data[versionKey]['open-applications-all']);
  req.session.data[versionKey]['linked-cases-by-reference-v4'] = {
    ...(req.session.data[versionKey]['linked-cases-by-reference-v4'] || {}),
    ...refreshedLinkedCases
  };

  if (!req.session.data[versionKey]['completed-applications']) {
    req.session.data[versionKey]['completed-applications'] = [];
  }

  refillData.completed.forEach(app => {
    app._mockGenerated = true;
    req.session.data[versionKey]['completed-applications'].push(app);
  });

  // Log assignment to caseworker history when they add it to their list
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }
  if (!req.session.data[versionKey]['app-history'][ref]) {
    req.session.data[versionKey]['app-history'][ref] = [];
  }

  const openAppForHistory = req.session.data[versionKey]['open-applications'] ? req.session.data[versionKey]['open-applications'].find(app => app.ref === ref) : null;
  let datetime;

  if (openAppForHistory) {
    const randomHour = Math.floor(Math.random() * 24);
    const randomMin = Math.floor(Math.random() * 60);
    const timeStr = String(randomHour).padStart(2, '0') + ':' + String(randomMin).padStart(2, '0');
    datetime = openAppForHistory.submitted + ' ' + timeStr;
  } else {
    const now = new Date();
    datetime = now.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }) + ' ' + now.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  req.session.data[versionKey]['app-history'][ref].push({
    timestamp: datetime,
    action: openApp && openApp.isRedetermination ? (openApp.redeterminationType || 'Add proceedings') + ' assigned to your list' : 'Application assigned to ' + assignedCaseworker,
    caseworker: assignedCaseworker,
    details: null
  });
  if (openAppForHistory) {
    recordApplicationReceived(req, openAppForHistory);
    recordRedeterminationSubmitted(req, openAppForHistory);
  }

  // Check if AJAX request (from fetch)
  if (req.headers['x-requested-with'] === 'XMLHttpRequest' || req.xhr) {
    res.status(200).json({
      success: true,
      ref: ref,
      addedCount: addedRefs.length,
      linkedAddedCount: Math.max(0, addedRefs.length - 1)
    });
  } else {
    res.redirect(basePath + '/open-applications');
  }
});

router.get('/remove-application/:reference', function(req, res) {
  const ref = req.params.reference;
  const removedApplication = (req.session.data[versionKey]['assigned-applications'] || []).find(app => app.ref === ref);
  if (req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = req.session.data[versionKey]['assigned-applications'].filter(app => app.ref !== ref);
  }
  if (removedApplication) {
    addHistoryEvent(req, ref, removedApplication.isRedetermination ? (removedApplication.redeterminationType || 'Add proceedings') + ' removed from your list' : 'Application removed from your list', removedApplication.caseworker || 'Caseworker');
  }

  res.redirect(basePath + '/yourlist');
});

router.get('/manage-linked-cases/:reference', function(req, res) {
  const reference = req.params.reference;
  const linkedCasesByReference = req.session.data[versionKey]['linked-cases-by-reference-v4'] || {};
  const linkedCases = linkedCasesByReference[reference] || [];
  const applications = [
    ...(req.session.data[versionKey]['open-applications-all'] || []),
    ...(req.session.data[versionKey]['assigned-applications'] || [])
  ];
  const caseRows = linkedCases.map(linkedCase => {
    const application = applications.find(item => item.ref === linkedCase.reference);

    return {
      ...linkedCase,
      dob: application && application.dob ? application.dob : '12 Jan 1980',
      submitted: application && application.submitted ? application.submitted : '14 Jan 2026',
      firm: application && application.firm ? application.firm : 'Not available'
    };
  });
  const candidates = (req.session.data[versionKey]['open-applications-all'] || [])
    .filter(application => application.isStandaloneLinkedCase && !application.isPriorAuthority)
    .map(application => ({
      reference: application.ref,
      firstName: application.firstName,
      lastName: application.lastName,
      submitted: application.submitted
    }));

  res.render('v6-v5/manage-linked-cases.njk', {
    pageTitle: 'Manage linked cases',
    reference: reference,
    leadCase: caseRows.find(linkedCase => linkedCase.role === 'Lead'),
    associatedCases: caseRows.filter(linkedCase => linkedCase.role !== 'Lead'),
    candidates: candidates,
    showLinkForm: req.query.add === 'true'
  });
});

router.get('/manage-linked-cases/:reference/unlink/:caseReference', function(req, res) {
  const reference = req.params.reference;
  const caseReference = req.params.caseReference;
  const linkedCasesByReference = req.session.data[versionKey]['linked-cases-by-reference-v4'] || {};
  const linkedCases = linkedCasesByReference[reference] || [];
  const applications = [
    ...(req.session.data[versionKey]['open-applications-all'] || []),
    ...(req.session.data[versionKey]['assigned-applications'] || [])
  ];
  const linkedCase = linkedCases.find(item => item.reference === caseReference && item.role !== 'Lead');

  if (!linkedCase) {
    res.redirect(basePath + '/manage-linked-cases/' + encodeURIComponent(reference));
    return;
  }

  const application = applications.find(item => item.ref === caseReference);
  res.render('v6-v5/unlink-case.njk', {
    pageTitle: 'Unlink case',
    reference: reference,
    linkedCase: {
      ...linkedCase,
      dob: application && application.dob ? application.dob : '12 Jan 1980',
      submitted: application && application.submitted ? application.submitted : '14 Jan 2026',
      firm: application && application.firm ? application.firm : 'WATKINS SOLICITORS INC<br>OK514R'
    }
  });
});

router.post('/manage-linked-cases/:reference/unlink/:caseReference', function(req, res) {
  const reference = req.params.reference;
  const caseReference = req.params.caseReference;
  const linkedCasesByReference = req.session.data[versionKey]['linked-cases-by-reference-v4'] || {};
  const linkedCases = linkedCasesByReference[reference] || [];
  const remainingCases = linkedCases.filter(item => item.reference !== caseReference);

  if (remainingCases.length !== linkedCases.length) {
    remainingCases.forEach(item => {
      linkedCasesByReference[item.reference] = remainingCases;
    });
    delete linkedCasesByReference[caseReference];
    req.session.data[versionKey]['linked-cases-by-reference-v4'] = linkedCasesByReference;
    addHistoryEvent(req, reference, 'Linked case removed', 'Caseworker', 'Removed linked case ' + caseReference);
  }

  res.redirect(basePath + '/manage-linked-cases/' + encodeURIComponent(reference));
});

router.post('/manage-linked-cases/:reference', function(req, res) {
  const reference = req.params.reference;
  const newLinkedReference = req.body['new-linked-reference'];
  const linkedCasesByReference = req.session.data[versionKey]['linked-cases-by-reference-v4'] || {};
  const linkedCases = linkedCasesByReference[reference] || [];
  const newLinkedApplication = (req.session.data[versionKey]['open-applications-all'] || [])
    .find(application => application.ref === newLinkedReference && application.isStandaloneLinkedCase && !application.isPriorAuthority);

  if (!newLinkedApplication || linkedCases.length === 0) {
    res.redirect(basePath + '/manage-linked-cases/' + encodeURIComponent(reference));
    return;
  }

  const existingReferences = new Set(linkedCases.map(linkedCase => linkedCase.reference));
  if (!existingReferences.has(newLinkedReference)) {
    linkedCases.push({
      role: 'New link',
      firstName: newLinkedApplication.firstName,
      middleName: '',
      lastName: newLinkedApplication.lastName,
      reference: newLinkedReference,
      status: 'In progress',
      statusClass: 'govuk-tag--light-blue'
    });
  }

  linkedCases.forEach(linkedCase => {
    linkedCasesByReference[linkedCase.reference] = linkedCases;
  });
  req.session.data[versionKey]['linked-cases-by-reference-v4'] = linkedCasesByReference;
  addHistoryEvent(req, reference, 'Linked case added', 'Caseworker', 'Added linked case ' + newLinkedReference);

  const leadCase = linkedCases.find(linkedCase => linkedCase.role === 'Lead');
  const leadApplication = (req.session.data[versionKey]['assigned-applications'] || [])
    .find(application => application.ref === (leadCase && leadCase.reference));
  const assignedDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  if (!req.session.data[versionKey]['assigned-applications']) {
    req.session.data[versionKey]['assigned-applications'] = [];
  }
  if (!req.session.data[versionKey]['assigned-applications'].some(application => application.ref === newLinkedReference)) {
    req.session.data[versionKey]['assigned-applications'].push({
      ...newLinkedApplication,
      linkedCaseGroupId: leadApplication && leadApplication.linkedCaseGroupId,
      linkedCaseRole: 'New link',
      linkedCaseRefs: linkedCases.map(linkedCase => linkedCase.reference),
      caseworker: leadApplication && leadApplication.caseworker ? leadApplication.caseworker : 'Caseworker name',
      addedDate: assignedDate,
      lastUpdated: assignedDate
    });
  }

  req.session.data[versionKey]['open-applications-all'] = req.session.data[versionKey]['open-applications-all']
    .filter(application => application.ref !== newLinkedReference);
  req.session.data[versionKey]['open-applications'] = (req.session.data[versionKey]['open-applications'] || [])
    .filter(application => application.ref !== newLinkedReference);

  res.redirect(basePath + '/application/' + encodeURIComponent(reference));
});

router.get('/testing-scenario/:document', function(req, res) {
  const document = testingScenarioDocuments[req.params.document];
  if (!Object.hasOwn(testingScenarioDocuments, req.params.document)) {
    res.status(404).send('Testing document not found');
    return;
  }
  res.render('v6-v5/testing-scenario-document.njk', { document });
});

router.get('/application/:reference/history', function(req, res) {
  const ref = req.params.reference;

  // Ensure seeded applications and history are always available
  if (!req.session.data[versionKey]['completed-applications']) {
    req.session.data[versionKey]['completed-applications'] = [];
  }
  const seededRefsHistory = [...new Set(SEEDED_APPLICATIONS.map(a => a.ref))];
  req.session.data[versionKey]['completed-applications'] = req.session.data[versionKey]['completed-applications'].filter(a => !seededRefsHistory.includes(a.ref));
  SEEDED_APPLICATIONS.forEach(seeded => {
    req.session.data[versionKey]['completed-applications'].push(seeded);
  });

  // Always ensure seeded history is available
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }

  // Only initialize seeded history if not already set (preserve user-added notes)
  Object.keys(SEEDED_HISTORY).forEach(r => {
    if (!req.session.data[versionKey]['app-history'][r]) {
      req.session.data[versionKey]['app-history'][r] = SEEDED_HISTORY[r];
    }
  });
  if (!req.session.data[versionKey]['app-history'][ref] || req.session.data[versionKey]['app-history'][ref].length === 0 ||
      (req.session.data[versionKey]['app-history'][ref].length > 0 && !req.session.data[versionKey]['app-history'][ref][0].action)) {

    req.session.data[versionKey]['app-history'][ref] = [];

    // Add initial application received entry
    let submittedDate = 'N/A';

    if (req.session.data[versionKey]['open-applications']) {
      const openApp = req.session.data[versionKey]['open-applications'].find(app => app.ref === ref);
      if (openApp && openApp.submitted) {
        submittedDate = openApp.submitted;
      }
    }

    if (submittedDate === 'N/A') {
      const now = new Date();
      submittedDate = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    }

    const randomHour = Math.floor(Math.random() * 24);
    const randomMin = Math.floor(Math.random() * 60);
    const timeStr = String(randomHour).padStart(2, '0') + ':' + String(randomMin).padStart(2, '0');
    const datetime = submittedDate + ' ' + timeStr;

    req.session.data[versionKey]['app-history'][ref].push({
      timestamp: datetime,
      action: 'Initial application received',
      caseworker: 'N/A',
      details: null
    });
  }

  const assignedApp = req.session.data[versionKey]['assigned-applications'] ? req.session.data[versionKey]['assigned-applications'].find(app => app.ref === ref) : null;
  const history = req.session.data[versionKey]['app-history'][ref] || [];

  res.render('v6-v5/application-history-modern.html', {
    reference: ref,
    assignedCaseworker: assignedApp ? assignedApp.caseworker : 'Unassigned',
    history: history
  });
});

router.post('/application/:reference/add-note', function(req, res) {
  const ref = req.params.reference;
  const note = req.body.historyNote; // Form field is named "historyNote"
  const caseworkerName = 'Caseworker'; // In real scenario, get from session/auth

  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }
  if (!req.session.data[versionKey]['app-history'][ref]) {
    req.session.data[versionKey]['app-history'][ref] = [];
  }

  const now = new Date();
  const timestamp = now.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }) + ' ' + now.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit'
  });

  // Add note using new versioned event structure (append to end maintains version indices)
  req.session.data[versionKey]['app-history'][ref].push({
    timestamp: timestamp,
    action: 'Note Added',
    caseworker: caseworkerName,
    type: 'note',
    details: note
  });

  // Set toast message for success notification
  req.session.data[versionKey].toast = {
    show: true,
    message: 'Your notes have been successfully added',
    type: 'success'
  };

  res.redirect(basePath + '/application/' + encodeURIComponent(ref)
    + (isStandalonePrototype ? '' : '?isRedetermination=true') + '#application-history');
});

router.get('/search', function(req, res) {
  const showResults = Object.keys(req.query).length > 0;
  let results = [];

  // Always ensure seeded applications are in completed-applications
  if (!req.session.data[versionKey]['completed-applications']) {
    req.session.data[versionKey]['completed-applications'] = [];
  }
  // Remove stale seeded entries and re-inject fresh ones
  const seededRefs = [...new Set(SEEDED_APPLICATIONS.map(a => a.ref))];
  req.session.data[versionKey]['completed-applications'] = req.session.data[versionKey]['completed-applications'].filter(a => !seededRefs.includes(a.ref));
  SEEDED_APPLICATIONS.forEach(seeded => {
    req.session.data[versionKey]['completed-applications'].push(seeded);
  });

  // Always ensure seeded history is available (but don't overwrite existing)
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }
  Object.keys(SEEDED_HISTORY).forEach(ref => {
    // Only initialize if not already set (preserves added notes)
    if (!req.session.data[versionKey]['app-history'][ref]) {
      req.session.data[versionKey]['app-history'][ref] = SEEDED_HISTORY[ref];
    }
  });

  if (showResults) {
    // Create a map to track unique references (prefer assigned-applications, then completed, then open).
    // Pending redetermination requests are excluded here: they must never mask the
    // status of the initial application that shares the same reference. Decided
    // redeterminations are surfaced separately via redetermination-decision-store below.
    const uniqueApps = {};
    if (req.session.data[versionKey]['assigned-applications']) {
      req.session.data[versionKey]['assigned-applications'].forEach(app => {
        if (app.isRedetermination) return;
        uniqueApps[app.ref] = app;
      });
    }
    if (req.session.data[versionKey]['completed-applications']) {
      req.session.data[versionKey]['completed-applications'].forEach(app => {
        if (app.isRedetermination) return;
        if (!uniqueApps[app.ref]) {
          uniqueApps[app.ref] = app;
        }
      });
    }
    if (req.session.data[versionKey]['open-applications']) {
      req.session.data[versionKey]['open-applications'].forEach(app => {
        if (app.isRedetermination) return;
        if (!uniqueApps[app.ref]) {
          uniqueApps[app.ref] = app;
        }
      });
    }
    if (includePriorAuthorityReview) {
      for (const application of req.session.data[versionKey]['consolidated-colleague-applications-v6']) {
        if (!uniqueApps[application.ref]) uniqueApps[application.ref] = application;
      }
      for (const application of [
        ...(req.session.data[versionKey]['open-applications-all'] || []),
        ...(req.session.data[versionKey]['completed-applications'] || []),
        ...(req.session.data[versionKey]['assigned-applications'] || [])
      ]) {
        if (application.isPriorAuthorityReview) uniqueApps[application.ref] = application;
      }
    }

    // Restore any stored decisions from decision-store
    if (req.session.data[versionKey]['decision-store']) {
      Object.values(uniqueApps).forEach(app => {
        restoreDecisionData(app, req.session.data[versionKey]['decision-store']);
      });
    }

    // Filter applications based on search criteria
    results = Object.values(uniqueApps).filter(app => {
      let match = true;
      if (req.query.reference && !app.ref.toLowerCase().includes(req.query.reference.toLowerCase())) match = false;
      if (req.query.firstName && !app.firstName.toLowerCase().includes(req.query.firstName.toLowerCase())) match = false;
      if (req.query.lastName && !app.lastName.toLowerCase().includes(req.query.lastName.toLowerCase())) match = false;
      return match;
    }).map(app => {
      // Determine outcome based on decision status
      let outcome = 'In progress';
      let outcomeClass = 'light-blue';

      if (app.status === 'Granted') {
        outcome = 'Granted';
        outcomeClass = 'green';
      } else if (app.status === 'Refused') {
        outcome = 'Refused';
        outcomeClass = 'red';
      } else if (app.status === 'Under Review') {
        outcome = 'Under Review';
        outcomeClass = 'yellow';
      }

      return {
        ref: app.ref,
        firstName: app.firstName,
        lastName: app.lastName,
        dob: app.dob,
        submitted: app.submitted,
        firm: app.firm || 'Not available',
        type: app.isPriorAuthorityReview ? 'Prior authority review'
          : app.isPriorAuthority ? ('Prior authority<br><strong>' + (app.priorAuthorityType || '') + '</strong>') : 'Initial application',
        outcome: outcome,
        outcomeClass: outcomeClass
      };
    });

    // Redetermination decisions are stored separately so they remain searchable
    // with their own status even when a same-reference application already exists.
    const redeterminationStore = req.session.data[versionKey]['redetermination-decision-store'] || {};
    const referencesWithInitialRow = new Set(results.map(row => row.ref));
    const referencesWithRedeterminationRow = new Set();
    Object.values(redeterminationStore).filter(entry => {
      if (entry.replacedByNewProceedings) return false;
      let match = true;
      if (req.query.reference && !entry.reference.toLowerCase().includes(req.query.reference.toLowerCase())) match = false;
      if (req.query.firstName && !(entry.firstName || '').toLowerCase().includes(req.query.firstName.toLowerCase())) match = false;
      if (req.query.lastName && !(entry.lastName || '').toLowerCase().includes(req.query.lastName.toLowerCase())) match = false;
      return match;
    }).forEach(entry => {
      if (referencesWithRedeterminationRow.has(entry.reference)) return;
      referencesWithRedeterminationRow.add(entry.reference);
      const requests = getRedeterminationsForReference(req, entry.reference);
      const requestStatuses = requests.length
        ? requests.map(request => request.status)
        : Object.values(redeterminationStore)
          .filter(request => request.reference === entry.reference && !request.replacedByNewProceedings)
          .map(request => request.status);
      const hasPendingRequests = requestStatuses.some(status => !['Granted', 'Refused'].includes(status));
      const outcome = requestStatuses.includes('Granted')
        ? 'Granted'
        : hasPendingRequests ? requestStatuses.includes('In progress') ? 'In progress' : 'Submitted' : 'Refused';
      const outcomeClasses = { Granted: 'green', Refused: 'red', 'In progress': 'light-blue', Submitted: 'pink' };
      const linkedRequest = requests.find(request => !['Granted', 'Refused'].includes(request.status)) || requests[0];
      // A redetermination can only be submitted against an initial application that
      // has already been granted, so guarantee that companion row appears in results
      // even if the original mock record is no longer present in session data.
      if (!referencesWithInitialRow.has(entry.reference)) {
        results.push({
          ref: entry.reference,
          firstName: entry.firstName,
          lastName: entry.lastName,
          dob: entry.dob,
          submitted: entry.submitted,
          firm: entry.firm || 'Not available',
          type: 'Initial application',
          outcome: 'Granted',
          outcomeClass: 'green'
        });
        referencesWithInitialRow.add(entry.reference);
      }

      results.push({
        ref: entry.reference,
        firstName: entry.firstName,
        lastName: entry.lastName,
        dob: entry.dob,
        submitted: entry.submitted,
        firm: entry.firm || 'Not available',
        type: '<strong>' + (entry.redeterminationType === 'Add a proceeding' ? 'Add proceedings' : entry.redeterminationType || 'Add proceedings') + '</strong>',
        isRedetermination: true,
        redeterminationIndex: linkedRequest ? linkedRequest.index : entry.index,
        outcome: outcome,
        outcomeClass: outcomeClasses[outcome]
      });
    });
  }

  res.render('v6-v5/search.njk', {
    pageTitle: 'Search for a case',
    showResults: showResults,
    results: results,
    resultCount: results.length,
    query: req.query
  });
});

router.get('/application-details', function(req, res) {
  const reference = req.query.reference || req.query.ref || req.session.data[versionKey]['decision-reference'] || 'L-12Z-13P';
  res.redirect(basePath + '/application/' + encodeURIComponent(reference));
});

router.use('/application/:reference/redeterminations', function(req, res, next) {
  const requests = getRedeterminationsForReference(req, req.params.reference);
  if (!requests.some(request => request.groupedRedeterminationFlow) || !hasGrantedInitialApplication(req, req.params.reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(req.params.reference));
    return;
  }
  if (!isStandalonePrototype && req.path !== '/confirmation'
      && !(req.session.data[versionKey]['assigned-applications'] || [])
        .some(application => application.ref === req.params.reference && application.isRedetermination)) {
    return res.redirect(basePath + '/application/' + encodeURIComponent(req.params.reference) + '?isRedetermination=true');
  }
  res.locals.groupedRequests = requests;
  next();
});

router.post('/application/:reference/redeterminations/proceeding/:index/start-edit', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const requests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  if (!requests.some(request => request.index === index)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }

  const drafts = req.session.data[versionKey]['grouped-redetermination-drafts'] || (req.session.data[versionKey]['grouped-redetermination-drafts'] = {});
  const previousDraft = drafts[reference] || {};
  drafts[reference] = {
    ...previousDraft,
    proceedingMode: 'existing',
    additions: [],
    decisions: requests.map(request => ({
      ...(previousDraft.decisions?.find(answer => answer.index === request.index) || {}),
      index: request.index,
      decision: req.body['decision-' + request.index] || '',
      refusalReason: req.body['refusal-' + request.index] || '',
      explanation: (req.body['explanation-' + request.index] || '').trim(),
      explanationError: '',
      ...getGroupedCertificateGrantDate(req.body, request.index, req, reference).values
    })),
    errors: []
  };
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/proceeding/' + index + '/edit');
});

router.get('/application/:reference/redeterminations/proceeding/:index/edit', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const requests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  const request = requests.find(item => item.index === index);
  if (!request) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }

  const edits = req.session.data[versionKey]['grouped-redetermination-edits']?.[reference] || {};
  const savedEdit = edits[index] || {};
  const reviewAnswer = req.query.from === 'check-answers'
    ? req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference]?.decisions?.find(answer => answer.index === index)
    : null;
  res.render('v6-v5/redetermination-edit-proceeding.njk', {
    reference,
    index,
    proceedingNumber: index + 1,
    request,
    proceedingOptions: MOCK_EDIT_PROCEEDINGS,
    values: {
      proceedingName: savedEdit.proceedingName || reviewAnswer?.proceedingName || '',
      clientRole: savedEdit.clientRole || reviewAnswer?.clientRole || '',
      changeExplanation: savedEdit.changeExplanation || '',
      scopeLimitations: savedEdit.scopeLimitations || request.newProceedingDetails?.scopeLimitations || request.scopeLimitations || 'Final Hearing\n\nTo be represented on all steps up to and including a final hearing.',
      levelOfService: savedEdit.levelOfService || request.newProceedingDetails?.levelOfService || request.levelOfService || 'Full representation'
    },
    errors: []
  });
});

router.post('/application/:reference/redeterminations/proceeding/:index/edit', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const requests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  const request = requests.find(item => item.index === index);
  if (!request) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }

  const savedEdit = req.session.data[versionKey]['grouped-redetermination-edits']?.[reference]?.[index] || {};
  const values = {
    proceedingName: String(req.body.proceedingName || '').trim(),
    clientRole: String(req.body.clientRole || '').trim(),
    changeExplanation: String(req.body.changeExplanation || '').trim(),
    scopeLimitations: String(req.body.scopeLimitations ?? savedEdit.scopeLimitations ?? request.newProceedingDetails?.scopeLimitations ?? request.scopeLimitations ?? 'Final Hearing\n\nTo be represented on all steps up to and including a final hearing.').trim(),
    levelOfService: String(req.body.levelOfService ?? savedEdit.levelOfService ?? request.newProceedingDetails?.levelOfService ?? request.levelOfService ?? 'Full representation').trim()
  };
  const errors = Object.entries({
    proceedingName: 'Enter the proceeding',
    clientRole: 'Enter the client role'
  }).filter(([field]) => !values[field]).map(([field, text]) => ({
    text,
    href: '#' + ({ proceedingName: 'proceeding-name', clientRole: 'client-role', scopeLimitations: 'scope-limitations', levelOfService: 'level-of-service' })[field]
  }));
  const selectedProceeding = MOCK_EDIT_PROCEEDINGS.find(item => item.name === values.proceedingName);
  if (!values.changeExplanation) {
    errors.push({ text: 'Explain your decision', href: '#change-explanation' });
  } else if (values.changeExplanation.length > 250) {
    errors.push({ text: 'Your explanation must be 250 characters or fewer', href: '#change-explanation' });
  }
  if (values.proceedingName && !selectedProceeding) {
    errors.push({ text: 'Select a proceeding from the list', href: '#proceeding-name' });
  }
  if (values.clientRole && selectedProceeding && !MOCK_EDIT_CLIENT_ROLES.includes(values.clientRole)) {
    errors.push({ text: 'Select a client role from the list', href: '#client-role' });
  }

  if (errors.length) {
    res.render('v6-v5/redetermination-edit-proceeding.njk', {
      reference,
      index,
      proceedingNumber: index + 1,
      request,
      proceedingOptions: MOCK_EDIT_PROCEEDINGS,
      values,
      errors
    });
    return;
  }

  const edits = req.session.data[versionKey]['grouped-redetermination-edits'] || (req.session.data[versionKey]['grouped-redetermination-edits'] = {});
  edits[reference] = edits[reference] || {};
  edits[reference][index] = values;
  const updateSuccess = req.session.data[versionKey]['grouped-redetermination-update-success']
    || (req.session.data[versionKey]['grouped-redetermination-update-success'] = {});
  updateSuccess[reference] = true;
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference];
  if (draft) {
    draft.decisions = (draft.decisions || []).map(answer => answer.index === index ? {
      ...answer,
      ...values,
      decision: '',
      refusalReason: '',
      explanation: '',
      explanationError: '',
      ...getGroupedCertificateGrantDate({}, index, req, reference).values
    } : answer);
    draft.errors = [];
  }
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
});

router.get('/application/:reference/redeterminations/decision', function(req, res) {
  const reference = req.params.reference;
  const requests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  if (!requests.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true');
    return;
  }
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference] || {};
  const proceedingEdits = req.session.data[versionKey]['grouped-redetermination-edits']?.[reference] || {};
  const requestsWithAnswers = requests.map(request => ({
    ...request,
    answer: {
      ...(draft.decisions?.find(answer => answer.index === request.index) || {}),
      ...(proceedingEdits[request.index] || {})
    }
  }));
  const proceedingUpdated = req.session.data[versionKey]['grouped-redetermination-update-success']?.[reference];
  delete req.session.data[versionKey]['grouped-redetermination-update-success']?.[reference];
  res.render('v6-v5/grouped-redetermination-decision.njk', { reference, requests: requestsWithAnswers, draft, proceedingUpdated });
});

function getProceedingExplanation(body, index, decision, proceedingName, errors) {
  const explanation = (body['explanation-' + index] || '').trim();
  let explanationError = '';
  if (decision === 'refuse') {
    if (!explanation) {
      explanationError = 'Explain your decision';
    } else if (explanation.length > 250) {
      explanationError = 'Your explanation must be 250 characters or fewer';
    }
    if (explanationError) {
      errors.push({ text: explanationError + ' for ' + proceedingName, href: '#explanation-' + index });
    }
  }
  return { explanation, explanationError };
}

function getApplicationSubmittedDate(req, reference) {
  const applicationSources = [
    req.session.data[versionKey]['open-applications-all'],
    req.session.data[versionKey]['assigned-applications'],
    req.session.data[versionKey]['completed-applications'],
    req.session.data[versionKey]['open-applications']
  ];
  const application = applicationSources
    .flat()
    .find(item => item && item.ref === reference && !item.isRedetermination && !item.isPriorAuthority && (item.submitted || item.dateSubmitted));

  return application ? (application.submitted || application.dateSubmitted) : null;
}

function getGroupedCertificateGrantDate(body, index, req, reference) {
  const dateType = body['certificate-grant-date-type-' + index];
  const day = String(body['certificate-grant-date-' + index + '-day'] || '').trim();
  const month = String(body['certificate-grant-date-' + index + '-month'] || '').trim();
  const year = String(body['certificate-grant-date-' + index + '-year'] || '').trim();
  let certificateGrantDate;

  if (dateType === 'current-date') {
    certificateGrantDate = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  } else if (dateType === 'today') {
    certificateGrantDate = getApplicationSubmittedDate(req, reference);
  } else if (dateType === 'another-date') {
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    const isValidDate = /^\d{1,2}$/.test(day)
      && /^\d{1,2}$/.test(month)
      && /^\d{4}$/.test(year)
      && Number(year) >= 1000
      && date.getFullYear() === Number(year)
      && date.getMonth() === Number(month) - 1
      && date.getDate() === Number(day);
    if (isValidDate) {
      certificateGrantDate = date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });
    }
  }

  return {
    values: {
      certificateGrantDateType: dateType,
      certificateGrantDateDay: day,
      certificateGrantDateMonth: month,
      certificateGrantDateYear: year,
      certificateGrantDate
    },
    dateTypeMissing: !['current-date', 'today', 'another-date'].includes(dateType),
    dateMissingOrInvalid: dateType === 'another-date' && !certificateGrantDate,
    submittedDateMissing: dateType === 'today' && !certificateGrantDate
  };
}

router.post('/application/:reference/redeterminations/decision', function(req, res) {
  const reference = req.params.reference;
  const requests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  if (!requests.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true');
    return;
  }
  const errors = [];
  const proceedingEdits = req.session.data[versionKey]['grouped-redetermination-edits']?.[reference] || {};
  const decisions = requests.map(request => {
    const decision = req.body['decision-' + request.index];
    const grantDate = decision === 'grant' ? getGroupedCertificateGrantDate(req.body, request.index, req, reference) : null;
    const previousAnswer = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference]?.decisions?.find(answer => answer.index === request.index);
    const proceedingEdit = proceedingEdits[request.index] || {};
    const proceedingName = (req.body['proceeding-' + request.index] ?? proceedingEdit.proceedingName ?? previousAnswer?.proceedingName ?? request.redeterminationProceeding).trim();
    const clientRole = (req.body['role-' + request.index] ?? proceedingEdit.clientRole ?? previousAnswer?.clientRole ?? request.redeterminationClientRole).trim();
    if (!proceedingName || !clientRole) errors.push({ text: 'Enter the proceeding and client role', href: '#request-heading-' + request.index });
    if (!['grant', 'refuse'].includes(decision)) errors.push({ text: 'Select a decision for ' + request.redeterminationProceeding, href: '#decision-' + request.index });
    if (grantDate?.dateTypeMissing) errors.push({ text: 'Select when the certificate should be granted from for ' + request.redeterminationProceeding, href: '#certificate-grant-date-type-' + request.index });
    if (grantDate?.dateMissingOrInvalid) errors.push({ text: 'Enter a real date for when the certificate should be granted from for ' + request.redeterminationProceeding, href: '#certificate-grant-date-' + request.index + '-day' });
    if (grantDate?.submittedDateMissing) errors.push({ text: 'The application submission date is unavailable. Select another date for ' + request.redeterminationProceeding, href: '#certificate-grant-date-type-' + request.index });
    return {
      index: request.index,
      decision,
      proceedingName,
      clientRole,
      changeExplanation: proceedingEdit.changeExplanation || previousAnswer?.changeExplanation || '',
      scopeLimitations: proceedingEdit.scopeLimitations || previousAnswer?.scopeLimitations || request.newProceedingDetails?.scopeLimitations || request.scopeLimitations || 'Final Hearing\n\nTo be represented on all steps up to and including a final hearing.',
      levelOfService: proceedingEdit.levelOfService || previousAnswer?.levelOfService || request.newProceedingDetails?.levelOfService || request.levelOfService || 'Full representation',
      refusalReason: '',
      ...getProceedingExplanation(req.body, request.index, decision, proceedingName, errors),
      ...(grantDate ? grantDate.values : {})
    };
  });
  const draft = { decisions, proceedingMode: 'existing', additions: [], errors };
  req.session.data[versionKey]['grouped-redetermination-drafts'] = req.session.data[versionKey]['grouped-redetermination-drafts'] || {};
  req.session.data[versionKey]['grouped-redetermination-drafts'][reference] = draft;
  const nextStep = errors.length ? 'decision' : 'check-answers';
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/' + nextStep);
});

function hasValidNewProceedingDecisions(draft) {
  return draft.additions?.length > 0 && draft.additions.every(addition => ['grant', 'refuse'].includes(addition.decision)
    && (addition.decision !== 'grant' || Boolean(addition.certificateGrantDate))
    && (addition.decision !== 'refuse' || (Boolean(addition.explanation) && addition.explanation.length <= 250)));
}

router.get('/application/:reference/redeterminations/new-proceedings/decision', function(req, res) {
  const reference = req.params.reference;
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference];
  if (!draft || draft.proceedingMode !== 'new' || draft.errors.length || !draft.additions.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }
  const pendingRequests = res.locals.groupedRequests.filter(request => !['Granted', 'Refused'].includes(request.status));
  if (!pendingRequests.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true');
    return;
  }
  const requests = draft.additions.map((addition, position) => ({
    index: 'new-' + position,
    redeterminationProceeding: addition.proceedingName,
    redeterminationClientRole: addition.clientRole,
    scopeLimitations: addition.scopeLimitations,
    levelOfService: addition.levelOfService,
    answer: {
      decision: addition.decision,
      refusalReason: addition.refusalReason,
      explanation: addition.explanation,
      explanationError: addition.explanationError,
      certificateGrantDateType: addition.certificateGrantDateType,
      certificateGrantDateDay: addition.certificateGrantDateDay,
      certificateGrantDateMonth: addition.certificateGrantDateMonth,
      certificateGrantDateYear: addition.certificateGrantDateYear
    }
  }));
  res.render('v6-v5/grouped-redetermination-decision.njk', {
    reference,
    requests,
    draft: { ...draft, errors: draft.newProceedingErrors || [] },
    assessmentOfNewProceedings: true
  });
});

router.post('/application/:reference/redeterminations/new-proceedings/decision', function(req, res) {
  const reference = req.params.reference;
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference];
  if (!draft || draft.proceedingMode !== 'new' || draft.errors.length || !draft.additions.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }
  const errors = [];
  draft.additions.forEach((addition, position) => {
    addition.decision = req.body['decision-new-' + position];
    addition.refusalReason = '';
    Object.assign(addition, getProceedingExplanation(req.body, 'new-' + position, addition.decision, addition.proceedingName, errors));
    const grantDate = addition.decision === 'grant' ? getGroupedCertificateGrantDate(req.body, 'new-' + position, req, reference) : null;
    if (grantDate) Object.assign(addition, grantDate.values);
    if (!['grant', 'refuse'].includes(addition.decision)) errors.push({ text: 'Select a decision for ' + addition.proceedingName, href: '#decision-new-' + position });
    if (grantDate?.dateTypeMissing) errors.push({ text: 'Select when the certificate should be granted from for ' + addition.proceedingName, href: '#certificate-grant-date-type-new-' + position });
    if (grantDate?.dateMissingOrInvalid) errors.push({ text: 'Enter a real date for when the certificate should be granted from for ' + addition.proceedingName, href: '#certificate-grant-date-new-' + position + '-day' });
    if (grantDate?.submittedDateMissing) errors.push({ text: 'The application submission date is unavailable. Select another date for ' + addition.proceedingName, href: '#certificate-grant-date-type-new-' + position });
  });
  draft.newProceedingErrors = errors;
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/' + (errors.length ? 'new-proceedings/decision' : 'check-answers'));
});

function validateGroupedRefusalExplanations(draft) {
  const errors = [];
  draft.decisions.forEach(answer => {
    Object.assign(answer, getProceedingExplanation(
      { ['explanation-' + answer.index]: answer.explanation },
      answer.index, answer.decision, answer.proceedingName, errors
    ));
  });
  draft.errors = [...draft.errors.filter(error => !error.href.startsWith('#explanation-')), ...errors];
}

router.get('/application/:reference/redeterminations/check-answers', function(req, res) {
  const reference = req.params.reference;
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference];
  if (draft) validateGroupedRefusalExplanations(draft);
  if (!draft || draft.errors.length) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }
  if (draft.proceedingMode === 'new' && (!hasValidNewProceedingDecisions(draft) || draft.newProceedingErrors?.length)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/new-proceedings/decision');
    return;
  }
  const decisions = draft.decisions.map(answer => ({ ...res.locals.groupedRequests.find(request => request.index === answer.index), ...answer }));
  res.render('v6-v5/grouped-redetermination-check-answers.njk', { reference, draft, decisions });
});

router.post('/application/:reference/redeterminations/check-answers', function(req, res, next) {
  const reference = req.params.reference;
  const draft = req.session.data[versionKey]['grouped-redetermination-drafts']?.[reference];
  if (draft) validateGroupedRefusalExplanations(draft);
  const requests = res.locals.groupedRequests;
  const pending = requests.filter(request => !['Granted', 'Refused'].includes(request.status));
  if (!draft || draft.errors.length || !pending.length || (draft.proceedingMode !== 'new' && pending.some(request => !draft.decisions.some(answer => answer.index === request.index)))) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/decision');
    return;
  }
  if (draft.proceedingMode === 'new' && (!hasValidNewProceedingDecisions(draft) || draft.newProceedingErrors?.length)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/new-proceedings/decision');
    return;
  }
  const store = req.session.data[versionKey]['redetermination-decision-store'] || (req.session.data[versionKey]['redetermination-decision-store'] = {});
  if (draft.proceedingMode === 'new') {
    pending.forEach(request => {
      store[reference + '|' + request.index] = { ...request, reference, status: 'Granted', decisionType: 'Grant', replacedByNewProceedings: true, decisionReason: '' };
      addHistoryEvent(req, reference, request.redeterminationProceeding + ': replaced by new proceedings', request.caseworker || 'Caseworker', '');
    });
  }
  draft.decisions.forEach(answer => {
    const request = requests.find(item => item.index === answer.index);
    const status = answer.decision === 'grant' ? 'Granted' : 'Refused';
    const decisionReason = answer.decision === 'refuse' ? answer.explanation : '';
    const proceedingChange = answer.changeExplanation ? {
      From: request.redeterminationProceeding,
      To: answer.proceedingName,
      clientRoleFrom: request.redeterminationClientRole,
      clientRoleTo: answer.clientRole
    } : null;
    store[reference + '|' + answer.index] = { ...request, ...answer, reference, redeterminationProceeding: answer.proceedingName, redeterminationClientRole: answer.clientRole, status, decisionType: answer.decision === 'grant' ? 'Grant' : 'Refuse', refusalReason: answer.refusalReason, decisionReason, proceedingChange };
    if (proceedingChange) {
      addHistoryEvent(req, reference, 'Proceeding changed', request.caseworker || 'Caseworker', answer.changeExplanation, proceedingChange);
    }
    addHistoryEvent(req, reference, answer.proceedingName + ': ' + status, request.caseworker || 'Caseworker', decisionReason, {
      From: request.status,
      To: status,
      ...(answer.decision === 'grant' ? { dateGrantedFrom: answer.certificateGrantDate } : {})
    });
  });
  let nextIndex = Math.max(...requests.map(request => request.index)) + 1;
  draft.additions.forEach(addition => {
    const index = nextIndex++;
    const status = addition.decision === 'grant' ? 'Granted' : 'Refused';
    const request = {
      ...requests[0],
      redeterminationId: `${reference}-redetermination-${index + 1}`,
      redeterminationOrder: index,
      redeterminationProceeding: addition.proceedingName,
      redeterminationClientRole: addition.clientRole,
      newProceedingDetails: addition,
      status,
      decisionType: addition.decision === 'grant' ? 'Grant' : 'Refuse',
      refusalReason: addition.refusalReason,
      certificateGrantDateType: addition.certificateGrantDateType,
      certificateGrantDateDay: addition.certificateGrantDateDay,
      certificateGrantDateMonth: addition.certificateGrantDateMonth,
      certificateGrantDateYear: addition.certificateGrantDateYear,
      certificateGrantDate: addition.certificateGrantDate
    };
    req.session.data[versionKey]['completed-applications'].push(request);
    const decisionReason = addition.decision === 'refuse' ? addition.explanation : '';
    store[reference + '|' + index] = { ...request, reference, index, decisionReason };
    addHistoryEvent(req, reference, addition.proceedingName + ': ' + status, request.caseworker || 'Caseworker', decisionReason);
  });
  removeResolvedRedeterminationGroupFromList(req, reference);
  req.session.data[versionKey]['grouped-redetermination-completed'] = req.session.data[versionKey]['grouped-redetermination-completed'] || {};
  req.session.data[versionKey]['grouped-redetermination-completed'][reference] = true;
  delete req.session.data[versionKey]['grouped-redetermination-drafts'][reference];
  delete req.session.data[versionKey]['grouped-redetermination-edits']?.[reference];
  if (isStandalonePrototype) ensureGroupedRedeterminationExamples(req);
  req.session.save(error => {
    if (error) return next(error);
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redeterminations/confirmation');
  });
});

router.get('/application/:reference/redeterminations/confirmation', function(req, res) {
  if (!req.session.data[versionKey]['grouped-redetermination-completed']?.[req.params.reference]) {
    res.redirect(basePath + '/application/' + encodeURIComponent(req.params.reference) + '/redeterminations/decision');
    return;
  }
  res.render('v6-v5/grouped-redetermination-confirmation.njk', { reference: req.params.reference });
});

router.get('/application/:reference/redetermination/:index/decision', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const redeterminations = getRedeterminationsForReference(req, reference);
  const redetermination = redeterminations[index];

  if (!hasGrantedInitialApplication(req, reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  if (!redetermination) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  const error = req.session.data[versionKey]['redetermination-decision-error'];
  const storedAnswers = req.session.data[versionKey]['redetermination-grant-answers'];
  delete req.session.data[versionKey]['redetermination-decision-error'];
  res.render('v6-v5/redetermination-decision.njk', {
    pageTitle: 'Make a decision',
    reference: reference,
    index: index,
    error: error,
    selectedDecision: storedAnswers ? storedAnswers.decision : null
  });
});

router.post('/application/:reference/redetermination/:index/decision', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const decision = req.body.decision;
  const redeterminations = getRedeterminationsForReference(req, reference);
  const redetermination = redeterminations[index];
  const detailsUrl = basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true&redeterminationIndex=' + index;

  if (!hasGrantedInitialApplication(req, reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  if (!['grant', 'refuse'].includes(decision)) {
    req.session.data[versionKey]['redetermination-decision-error'] = 'Select grant or refuse to continue';
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/decision');
    return;
  }

  if (!redetermination) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  if (decision === 'grant') {
    delete req.session.data[versionKey]['redetermination-grant-answers'];
    addHistoryEvent(req, reference, 'Add proceedings decision started', 'Caseworker');
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant');
    return;
  }

  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/refuse');
});

router.get('/application/:reference/redetermination/:index/refuse', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const redetermination = getRedeterminationsForReference(req, reference)[index];
  const answers = req.session.data[versionKey]['redetermination-grant-answers'] || {};
  const errors = req.session.data[versionKey]['redetermination-refusal-errors'] || {};
  delete req.session.data[versionKey]['redetermination-refusal-errors'];

  if (!hasGrantedInitialApplication(req, reference) || !redetermination) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  res.render('v6-v5/redetermination-refuse.njk', {
    pageTitle: 'Make a decision',
    reference: reference,
    index: index,
    refusalReason: answers.refusalReason,
    decisionReason: answers.decisionReason,
    errors: errors
  });
});

router.post('/application/:reference/redetermination/:index/refuse', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const redetermination = getRedeterminationsForReference(req, reference)[index];
  const refusalReason = (req.body['refusal-reason'] || '').trim();
  const decisionReason = (req.body['decision-reason'] || '').trim();
  const errors = {};

  if (!hasGrantedInitialApplication(req, reference) || !redetermination) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  if (!REDETERMINATION_REFUSAL_REASONS.includes(refusalReason)) {
    errors.refusalReason = 'Select a reason for refusal';
  }
  if (!decisionReason) {
    errors.decisionReason = 'Explain your decision';
  } else if (decisionReason.length > 250) {
    errors.decisionReason = 'Your explanation must be 250 characters or fewer';
  }

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['redetermination-refusal-errors'] = errors;
    req.session.data[versionKey]['redetermination-grant-answers'] = {
      decision: 'refuse',
      refusalReason: refusalReason,
      decisionReason: decisionReason
    };
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/refuse');
    return;
  }

  req.session.data[versionKey]['redetermination-grant-answers'] = {
    decision: 'refuse',
    refusalReason: refusalReason,
    decisionReason: decisionReason
  };
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/check-answers');
});

router.get('/application/:reference/redetermination/:index/grant', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const error = req.session.data[versionKey]['redetermination-grant-error'];
  const errorField = req.session.data[versionKey]['redetermination-grant-error-field'];
  const formState = req.session.data[versionKey]['redetermination-grant-form'] || req.session.data[versionKey]['redetermination-grant-answers'] || {};
  delete req.session.data[versionKey]['redetermination-grant-error'];
  delete req.session.data[versionKey]['redetermination-grant-error-field'];
  delete req.session.data[versionKey]['redetermination-grant-form'];

  const redetermination = getRedeterminationsForReference(req, reference)[index];

  if (!hasGrantedInitialApplication(req, reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  const defaultNewProceeding = {
    proceedingName: redetermination ? redetermination.redeterminationProceeding : 'Child assessment order',
    clientRole: redetermination ? redetermination.redeterminationClientRole : 'Applicant',
    scopeLimitations: 'Final Hearing\n\nTo be represented on all steps up to and including a final hearing.',
    levelOfService: 'Full representation'
  };
  const populatedNewProceeding = {
    ...defaultNewProceeding,
    ...(formState.newProceeding || {})
  };
  const selectedProceeding = req.query.edit === 'new-details'
    ? 'new-proceeding'
    : formState.proceeding;

  res.render('v6-v5/redetermination-grant.njk', {
    pageTitle: selectedProceeding === 'new-proceeding' ? 'Proceeding you are granting' : 'Review details of request',
    reference: reference,
    index: index,
    error: error,
    errorField: errorField,
    selectedProceeding: selectedProceeding,
    justification: formState.justification,
    newProceeding: populatedNewProceeding,
    proceedingName: redetermination ? redetermination.redeterminationProceeding : 'Child assessment order',
    clientRole: redetermination ? redetermination.redeterminationClientRole : 'Applicant'
  });
});

router.post('/application/:reference/redetermination/:index/grant', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const proceeding = req.body.proceeding;
  const justification = (req.body.justification || '').trim();
  const newProceeding = {
    proceedingName: (req.body['new-proceeding-name'] || '').trim(),
    clientRole: (req.body['new-proceeding-client-role'] || '').trim(),
    scopeLimitations: (req.body['new-proceeding-scope-limitations'] || 'Final Hearing\n\nTo be represented on all steps up to and including a final hearing.').trim(),
    levelOfService: (req.body['new-proceeding-level-of-service'] || 'Full representation').trim()
  };
  const newProceedingIncomplete = proceeding === 'new-proceeding' && Object.values(newProceeding).some(value => !value);
  const missingProceeding = !proceeding;
  const missingJustification = !justification;

  if (missingProceeding || missingJustification || newProceedingIncomplete) {
    let errorMessage = 'Select a proceeding and explain your decision';
    let errorField = 'both';
    if (newProceedingIncomplete) {
      errorMessage = 'Enter details for the new proceeding' + (missingJustification ? ' and explain your decision' : '');
      errorField = missingJustification ? 'both' : 'proceeding';
    } else if (missingProceeding && !missingJustification) {
      errorMessage = 'Select a proceeding';
      errorField = 'proceeding';
    } else if (missingJustification && !missingProceeding) {
      errorMessage = 'Explain your decision';
      errorField = 'justification';
    }
    req.session.data[versionKey]['redetermination-grant-error'] = errorMessage;
    req.session.data[versionKey]['redetermination-grant-error-field'] = errorField;
    req.session.data[versionKey]['redetermination-grant-form'] = { proceeding, justification, newProceeding };
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant');
    return;
  }

  if (!hasGrantedInitialApplication(req, reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  req.session.data[versionKey]['redetermination-grant-answers'] = {
    ...(req.session.data[versionKey]['redetermination-grant-answers'] || {}),
    decision: 'grant',
    proceeding,
    justification,
    newProceeding
  };
  delete req.session.data[versionKey]['redetermination-grant-date-errors'];
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant-date');
});

router.get('/application/:reference/redetermination/:index/grant-date', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const answers = req.session.data[versionKey]['redetermination-grant-answers'];
  if (!answers) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant');
    return;
  }

  const errors = req.session.data[versionKey]['redetermination-grant-date-errors'] || {};
  delete req.session.data[versionKey]['redetermination-grant-date-errors'];
  res.render('v6-v5/redetermination-grant-date.njk', {
    pageTitle: 'When should the certificate be granted from?',
    reference: reference,
    index: index,
    selectedDateType: answers.certificateGrantDateType || 'today',
    dateDay: answers.certificateGrantDateDay,
    dateMonth: answers.certificateGrantDateMonth,
    dateYear: answers.certificateGrantDateYear,
    errors: errors
  });
});

router.post('/application/:reference/redetermination/:index/grant-date', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const answers = req.session.data[versionKey]['redetermination-grant-answers'];
  if (!answers) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant');
    return;
  }

  const dateType = req.body['certificate-date-type'];
  const day = (req.body['certificate-date-day'] || '').trim();
  const month = (req.body['certificate-date-month'] || '').trim();
  const year = (req.body['certificate-date-year'] || '').trim();
  const errors = {};
  let certificateGrantDate;

  if (!['current-date', 'today', 'another-date'].includes(dateType)) {
    errors.dateType = 'Select when the certificate should be granted from';
  } else if (dateType === 'current-date') {
    certificateGrantDate = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  } else if (dateType === 'today') {
    certificateGrantDate = getApplicationSubmittedDate(req, reference);
    if (!certificateGrantDate) {
      errors.dateType = 'The application submission date is unavailable. Select another date';
    }
  } else {
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    const isValidDate = /^\d{1,2}$/.test(day)
      && /^\d{1,2}$/.test(month)
      && /^\d{4}$/.test(year)
      && Number(year) >= 1000
      && date.getFullYear() === Number(year)
      && date.getMonth() === Number(month) - 1
      && date.getDate() === Number(day);
    if (!isValidDate) {
      errors.date = 'Enter a real date for when the certificate should be granted from';
    } else {
      certificateGrantDate = date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });
    }
  }

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['redetermination-grant-date-errors'] = errors;
    answers.certificateGrantDateType = dateType;
    answers.certificateGrantDateDay = day;
    answers.certificateGrantDateMonth = month;
    answers.certificateGrantDateYear = year;
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant-date');
    return;
  }

  answers.certificateGrantDateType = dateType;
  answers.certificateGrantDateDay = day;
  answers.certificateGrantDateMonth = month;
  answers.certificateGrantDateYear = year;
  answers.certificateGrantDate = certificateGrantDate;
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/check-answers');
});

router.get('/application/:reference/redetermination/:index/check-answers', function(req, res) {
  const reference = req.params.reference;
  const index = req.params.index;
  const answers = req.session.data[versionKey]['redetermination-grant-answers'];

  if (!answers) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/decision');
    return;
  }

  const redetermination = getRedeterminationsForReference(req, reference)[Number(index)];

  if (!hasGrantedInitialApplication(req, reference)) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  if (answers.decision === 'refuse') {
    res.render('v6-v5/redetermination-check-answers.njk', {
      pageTitle: 'Check your answers',
      reference: reference,
      index: index,
      decision: 'Refuse',
      refusalReason: answers.refusalReason,
      decisionReason: answers.decisionReason,
      proceedingName: redetermination ? redetermination.redeterminationProceeding : 'Child assessment order',
      clientRole: redetermination ? redetermination.redeterminationClientRole : 'Applicant',
      scopeLimitations: 'Final Hearing<br><br>To be represented on all steps up to and including a final hearing.',
      levelOfService: 'Full representation'
    });
    return;
  }

  if (!answers.certificateGrantDate) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/grant-date');
    return;
  }

  const isNewProceeding = answers.proceeding === 'new-proceeding';
  res.render('v6-v5/redetermination-check-answers.njk', {
    pageTitle: 'Check your answers',
    reference: reference,
    index: index,
    decision: answers.decision === 'refuse' ? 'Refuse' : 'Grant',
    certificateGrantDateType: answers.certificateGrantDateType,
    proceedingName: isNewProceeding ? answers.newProceeding.proceedingName : (redetermination ? redetermination.redeterminationProceeding : 'Child assessment order'),
    clientRole: isNewProceeding ? answers.newProceeding.clientRole : (redetermination ? redetermination.redeterminationClientRole : 'Applicant'),
    scopeLimitations: isNewProceeding ? answers.newProceeding.scopeLimitations : 'Final Hearing<br><br>To be represented on all steps up to and including a final hearing.',
    levelOfService: isNewProceeding ? answers.newProceeding.levelOfService : 'Full representation',
    justification: answers.justification,
    certificateGrantDate: answers.certificateGrantDate
  });
});

router.post('/application/:reference/redetermination/:index/check-answers', function(req, res) {
  const reference = req.params.reference;
  const index = Number(req.params.index);
  const answers = req.session.data[versionKey]['redetermination-grant-answers'];

  if (!answers) {
    res.redirect(basePath + '/application/' + encodeURIComponent(reference));
    return;
  }

  const redetermination = getRedeterminationsForReference(req, reference)[index];

  if (answers.decision === 'refuse') {
    if (!redetermination || !REDETERMINATION_REFUSAL_REASONS.includes(answers.refusalReason) || !answers.decisionReason) {
      res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '/redetermination/' + index + '/refuse');
      return;
    }

    redetermination.status = 'Refused';
    redetermination.decisionType = 'Refuse';
    redetermination.refusalReason = answers.refusalReason;
    redetermination.decisionReason = answers.decisionReason;
    if (!req.session.data[versionKey]['redetermination-decision-store']) req.session.data[versionKey]['redetermination-decision-store'] = {};
    req.session.data[versionKey]['redetermination-decision-store'][reference + '|' + index] = {
      reference: reference,
      index: index,
      status: 'Refused',
      decisionType: 'Refuse',
      refusalReason: answers.refusalReason,
      decisionReason: answers.decisionReason,
      redeterminationType: redetermination.redeterminationType || 'Add a proceeding',
      firstName: redetermination.firstName,
      lastName: redetermination.lastName,
      dob: redetermination.dob,
      submitted: redetermination.submitted,
      firm: redetermination.firm
    };
    addHistoryEvent(req, reference, 'Add proceedings refused', redetermination.caseworker || 'Caseworker', answers.decisionReason, { From: 'Submitted', To: 'Refused' });
    delete req.session.data[versionKey]['redetermination-grant-answers'];
    removeResolvedRedeterminationGroupFromList(req, reference);
    res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true&redeterminationIndex=' + index);
    return;
  }

  if (redetermination) {
    redetermination.status = 'Granted';
    redetermination.decisionType = 'Grant';
    redetermination.grantedProceeding = answers.proceeding;
    redetermination.grantJustification = answers.justification;
    redetermination.certificateGrantDate = answers.certificateGrantDate;
    if (answers.proceeding === 'new-proceeding') {
      redetermination.newProceedingDetails = answers.newProceeding;
    }

    if (!req.session.data[versionKey]['redetermination-decision-store']) {
      req.session.data[versionKey]['redetermination-decision-store'] = {};
    }
    req.session.data[versionKey]['redetermination-decision-store'][reference + '|' + index] = {
      reference: reference,
      index: index,
      status: 'Granted',
      decisionType: 'Grant',
      redeterminationType: redetermination.redeterminationType || 'Add a proceeding',
      firstName: redetermination.firstName,
      lastName: redetermination.lastName,
      dob: redetermination.dob,
      submitted: redetermination.submitted,
      firm: redetermination.firm
    };
    addHistoryEvent(req, reference, 'Add proceedings granted', redetermination.caseworker || 'Caseworker', answers.justification, { From: 'Submitted', To: 'Granted' });
    removeResolvedRedeterminationGroupFromList(req, reference);
  }

  delete req.session.data[versionKey]['redetermination-grant-answers'];
  res.redirect(basePath + '/application/' + encodeURIComponent(reference) + '?isRedetermination=true&redeterminationIndex=' + index);
});

router.get('/application/:reference/redetermination/:index/confirmation', function(req, res) {
  res.render('v6-v5/redetermination-confirmation.njk', {
    pageTitle: 'Confirmation',
    reference: req.params.reference
  });
});

router.get('/application/:reference', function(req, res) {
  const reference = req.params.reference;
  const requestedPriorAuthority = req.query.isPriorAuthority === 'true';
  const requestedRedetermination = req.query.isRedetermination === 'true';
  const defaultLinkedCasesByReference = {
    'L-12Z-13P': [
      { role: 'Lead', firstName: 'Haylie', middleName: '', lastName: 'Septimus', reference: 'L-12Z-13P', status: 'In progress', statusClass: 'govuk-tag--light-blue' },
      { role: 'Associated', firstName: 'Jocelyn Bergson', middleName: '', lastName: 'Puran', reference: 'L-12Z-14X', status: 'In progress', statusClass: 'govuk-tag--light-blue' },
      { role: 'Associated', firstName: 'Davis David Allen George', middleName: '', lastName: 'Devine Schleifer', reference: 'L-12Z-15Y', status: 'In progress', statusClass: 'govuk-tag--light-blue' },
      { role: 'Associated', firstName: 'Mira Saris', middleName: '', lastName: 'Howell', reference: 'L-12Z-16Z', status: 'In progress', statusClass: 'govuk-tag--light-blue' }
    ]
  };
  const linkedCasesByReference = {
    ...defaultLinkedCasesByReference,
    ...(req.session.data[versionKey]['linked-cases-by-reference-v4'] || {})
  };
  const linkedCases = requestedRedetermination ? [] : (linkedCasesByReference[reference] || []);
  const hasLinkedCases = linkedCases.length > 0;
  const currentLinkedCase = linkedCases.find(linkedCase => linkedCase.reference === reference) || null;
  const isAssociatedLinkedCase = Boolean(currentLinkedCase && currentLinkedCase.role === 'Associated');
  const leadLinkedCase = linkedCases.find(linkedCase => linkedCase.role === 'Lead') || null;
  const linkedLeadReference = leadLinkedCase ? leadLinkedCase.reference : null;
  const assignedApplications = req.session.data[versionKey]['assigned-applications'] || [];

  function getLinkedCaseStatus(targetRef, fallbackStatus) {
    const storedDecision = req.session.data[versionKey]['decision-store'] && req.session.data[versionKey]['decision-store'][targetRef];
    if (storedDecision && storedDecision.status === 'Granted') {
      return { text: 'Granted', className: 'govuk-tag--green' };
    }
    if (storedDecision && storedDecision.status === 'Refused') {
      return { text: 'Refused', className: 'govuk-tag--red' };
    }
    if (storedDecision && storedDecision.status === 'Under Review') {
      return { text: 'Under Review', className: 'govuk-tag--yellow' };
    }
    const assignedMatch = assignedApplications.find(app => app.ref === targetRef && !app.isPriorAuthority);
    if (assignedMatch && assignedMatch.status === 'Granted') {
      return { text: 'Granted', className: 'govuk-tag--green' };
    }
    if (assignedMatch && assignedMatch.status === 'Refused') {
      return { text: 'Refused', className: 'govuk-tag--red' };
    }
    if (assignedMatch && assignedMatch.status === 'Under Review') {
      return { text: 'Under Review', className: 'govuk-tag--yellow' };
    }
    if (assignedMatch) {
      return { text: 'In progress', className: 'govuk-tag--light-blue' };
    }
    if (fallbackStatus === 'Granted') {
      return { text: 'Granted', className: 'govuk-tag--green' };
    }
    if (fallbackStatus === 'Refused') {
      return { text: 'Refused', className: 'govuk-tag--red' };
    }
    if (fallbackStatus === 'Under Review') {
      return { text: 'Under Review', className: 'govuk-tag--yellow' };
    }
    return { text: 'Submitted', className: 'govuk-tag--pink' };
  }

  const linkedCasesForView = linkedCases.map(linkedCase => {
    const linkedStatus = getLinkedCaseStatus(linkedCase.reference, linkedCase.status);
    return {
      ...linkedCase,
      status: linkedStatus.text,
      statusClass: linkedStatus.className
    };
  });

  // Ensure seeded applications are always available
  if (!req.session.data[versionKey]['completed-applications']) {
    req.session.data[versionKey]['completed-applications'] = [];
  }
  const seededRefsApp = [...new Set(SEEDED_APPLICATIONS.map(a => a.ref))];
  req.session.data[versionKey]['completed-applications'] = req.session.data[versionKey]['completed-applications'].filter(a => !seededRefsApp.includes(a.ref));
  SEEDED_APPLICATIONS.forEach(seeded => {
    req.session.data[versionKey]['completed-applications'].push(seeded);
  });
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }
  Object.keys(SEEDED_HISTORY).forEach(ref => {
    // Only initialize if not already set (preserves added notes)
    if (!req.session.data[versionKey]['app-history'][ref]) {
      req.session.data[versionKey]['app-history'][ref] = SEEDED_HISTORY[ref];
    }
  });

  // Redeterminations only exist on generated mock data, so seed it here too —
  // otherwise an application reached without first visiting Open applications
  // would incorrectly appear to have no redetermination requests.
  if (!req.session.data[versionKey]['open-applications-all'] || !req.session.data[versionKey]['open-applications-all'].some(app => app.isRedetermination)) {
    const mockData = generateMockApplications(8);
    const reviews = (req.session.data[versionKey]['open-applications-all'] || []).filter(application => application.isPriorAuthorityReview);
    req.session.data[versionKey]['open-applications-all'] = [...mockData.open, ...reviews];
    if (!req.session.data[versionKey]['completed-applications']) {
      req.session.data[versionKey]['completed-applications'] = [];
    }
    req.session.data[versionKey]['completed-applications'] = req.session.data[versionKey]['completed-applications']
      .filter(a => a._mockGenerated !== true);
    mockData.completed.forEach(a => {
      a._mockGenerated = true;
      req.session.data[versionKey]['completed-applications'].push(a);
    });
  }
  ensureRedeterminationScenarioVariety(req);
  ensureGeneratedRedeterminationHistory(req, reference);

  if (includePriorAuthorityReview) {
    ensurePriorAuthorityReview(req.session.data[versionKey]);
    randomizeReviewReason(req.session.data[versionKey], reference);
  }
  const reviewApplication = includePriorAuthorityReview ? findReview(req.session.data[versionKey], reference) : null;
  const colleagueApplication = includePriorAuthorityReview
    ? req.session.data[versionKey]['consolidated-colleague-applications-v6'].find(app =>
      app.ref === reference && Boolean(app.isPriorAuthority) === requestedPriorAuthority
      && Boolean(app.isRedetermination) === requestedRedetermination)
    : null;
  const applicationCollections = [
    req.session.data[versionKey]['assigned-applications'] || [],
    req.session.data[versionKey]['completed-applications'] || [],
    req.session.data[versionKey]['open-applications'] || [],
    req.session.data[versionKey]['open-applications-all'] || [],
    ...(includePriorAuthorityReview ? [req.session.data[versionKey]['consolidated-colleague-applications-v6']] : [])
  ];

  function findApplicationVariant(isPriorAuthority, isRedetermination = false) {
    for (const collection of applicationCollections) {
      const match = collection.find(app => app.ref === reference && !app.isPriorAuthorityReview && Boolean(app.isPriorAuthority) === isPriorAuthority && Boolean(app.isRedetermination) === isRedetermination);
      if (match) {
        return match;
      }
    }
    return null;
  }

  function applyStoredDecision(app) {
    if (!app) return null;
    const hydrated = { ...app };
    // decision-store is for the initial application decision, not PA requests.
    if (!hydrated.isPriorAuthority && req.session.data[versionKey]['decision-store'] && req.session.data[versionKey]['decision-store'][reference]) {
      const stored = req.session.data[versionKey]['decision-store'][reference];
      hydrated.status = stored.status;
      hydrated.decisionDate = stored.decisionDate;
      hydrated.decisionType = stored.decisionType;
      if (stored.certDate) hydrated.certDate = stored.certDate;
      if (stored.refusalReason) hydrated.refusalReason = stored.refusalReason;
    }
    return hydrated;
  }

  const initialApplicationData = applyStoredDecision(findApplicationVariant(false));
  const priorAuthorityApplicationData = applyStoredDecision(findApplicationVariant(true));
  const redeterminations = getRedeterminationsForReference(req, reference);
  const groupedProceedingEdits = req.session.data[versionKey]['grouped-redetermination-edits']?.[reference] || {};
  redeterminations.forEach(redetermination => {
    const edit = groupedProceedingEdits[redetermination.index];
    if (edit?.proceedingName) redetermination.redeterminationProceeding = edit.proceedingName;
    if (edit?.clientRole) redetermination.redeterminationClientRole = edit.clientRole;
  });
  const pendingRedeterminationCount = redeterminations.filter(redetermination => !['Granted', 'Refused'].includes(redetermination.status)).length;
  const submittedRedetermination = applicationCollections.flat().find(request => request.ref === reference
    && request.isRedetermination && !request.newProceedingDetails) || redeterminations[0];
  const redeterminationAdditionalDetails = submittedRedetermination ? {
    parentalResponsibility: submittedRedetermination.redeterminationParentalResponsibility || 'Yes',
    finalOrderMade: submittedRedetermination.redeterminationFinalOrderMade || 'No',
    justification: submittedRedetermination.redeterminationJustification
  } : null;
  if (redeterminationAdditionalDetails) {
    const providerAnswersByReference = req.session.data[versionKey]['redetermination-provider-answers-v4']
      || (req.session.data[versionKey]['redetermination-provider-answers-v4'] = {});
    if (!providerAnswersByReference[reference] || providerAnswersByReference[reference].schemaVersion !== 6) {
      const scenario = Math.floor(Math.random() * 3);
      providerAnswersByReference[reference] = {
        schemaVersion: 6,
        parentalResponsibility: Math.random() < 0.5 ? 'Yes' : 'No',
        finalOrderMade: Math.random() < 0.5 ? 'Yes' : 'No',
        finalOrderDetails: [{
          proceedingName: 'Care order',
          date: randomMockAnswer(['12 September 2026', '3 October 2026', '18 August 2026']),
          outcome: randomMockAnswer(['A final care order was made.', 'A supervision order was made.', 'The application was dismissed.'])
        }],
        reasonForRequest: [
          'The provider is seeking funding for additional proceedings following a change in the family’s circumstances.',
          'Further proceedings are needed because the court is considering new arrangements for the children.',
          'The client needs representation in additional proceedings that were not covered by the original application.'
        ][scenario],
        justificationScenario: scenario,
        caseProgress: [
          'The client has been ordered to attend the final hearing. Representation will help them respond to the updated assessments and present evidence supporting their proposed arrangements.',
          'The client needs legal representation to challenge the new evidence and explain their position at the hearing. The provider will prepare their response and identify the issues the court needs to decide.',
          'Representation will allow the client to take part in the additional proceedings and respond to the local authority. The provider will help prepare the documents needed for the final hearing.'
        ][scenario],
        merits: [
          'The evidence supports the client’s case and there is a reasonable prospect of achieving the outcome they seek.',
          'The client’s evidence raises issues that need to be considered by the court. The provider considers the merits test is met.',
          'The client has a substantial interest in the outcome and the available evidence supports their position.'
        ][scenario],
        additionalProceedingsReason: [
          'The existing proceedings do not cover the additional orders now being sought.',
          'The additional proceedings are needed to resolve issues that have arisen since the original application.',
          'The court needs to consider these matters alongside the current proceedings to determine arrangements for the children.'
        ][scenario],
        proceedingAnswers: createMockProceedingAnswers(redeterminations),
        issuedBy: ['Manchester City Council', 'Leeds City Council', 'Birmingham City Council'][scenario],
        hearingDate: scenario === 0 ? null : ['28 August 2026', '15 September 2026'][scenario - 1],
        clientBenefit: [
          'The client will be able to seek more settled contact arrangements with their children. Clear arrangements would improve family relationships and reduce uncertainty about the next steps.',
          'Legal representation will help the client understand and respond to concerns about their family. This will support their emotional wellbeing and help them plan for a stable outcome.',
          'The client will receive advice on the proposed arrangements and be able to participate fully in the hearing. This will help them make informed decisions and provide greater stability and security for their family.'
        ][scenario],
        prospectsOfSuccess: ['Better', 'Worse', 'Unchanged'][scenario]
      };
    } else {
      const currentAnswers = providerAnswersByReference[reference].proceedingAnswers || [];
      const answersMatchProceedings = currentAnswers.length === redeterminations.length
        && redeterminations.every(redetermination => currentAnswers.some(answer =>
          answer.redeterminationId === redetermination.redeterminationId
          && answer.proceedingName === redetermination.redeterminationProceeding
        ));
      if (!answersMatchProceedings && !providerAnswersByReference[reference].preserveSubmittedAnswers) {
        providerAnswersByReference[reference].proceedingAnswers = createMockProceedingAnswers(redeterminations);
      }
    }
    const providerAnswers = providerAnswersByReference[reference];
    const proceedingNames = [...new Set(redeterminations.map(request => request.redeterminationProceeding))].sort();
    const justificationProceedings = JSON.stringify(proceedingNames);
    if (!providerAnswers.preserveSubmittedAnswers && providerAnswers.justificationProceedings !== justificationProceedings) {
      const scenario = providerAnswers.justificationScenario ?? Math.floor(Math.random() * 3);
      Object.assign(providerAnswers, createMockRequestJustification(redeterminations, scenario), {
        justificationScenario: scenario,
        justificationProceedings
      });
    }
    redeterminationAdditionalDetails.providerAnswers = providerAnswers;
    redeterminationAdditionalDetails.parentalResponsibility = submittedRedetermination.redeterminationParentalResponsibility
      || providerAnswersByReference[reference].parentalResponsibility;
    redeterminationAdditionalDetails.finalOrderMade = submittedRedetermination.redeterminationFinalOrderMade
      || providerAnswersByReference[reference].finalOrderMade;
    redeterminations.forEach(redetermination => {
      redetermination.proceedingAnswers = providerAnswersByReference[reference].proceedingAnswers
        .find(answer => answer.redeterminationId === redetermination.redeterminationId);
    });
  }
  if (initialApplicationData && priorAuthorityApplicationData && !initialApplicationData.status) {
    initialApplicationData.status = 'Granted';
    initialApplicationData.decisionType = 'Grant';
  }
  // A redetermination can only be submitted against an already-granted initial
  // application, so guarantee that status here for ANY reference — not just
  // whichever ones happen to have their own paired completed-applications record.
  let resolvedInitialApplicationData = initialApplicationData;
  if (redeterminations.length > 0 && (!resolvedInitialApplicationData || !resolvedInitialApplicationData.status)) {
    const sourceRedetermination = redeterminations[0];
    resolvedInitialApplicationData = {
      ...(resolvedInitialApplicationData || {}),
      ref: reference,
      reference: reference,
      firstName: (resolvedInitialApplicationData && resolvedInitialApplicationData.firstName) || sourceRedetermination.firstName,
      lastName: (resolvedInitialApplicationData && resolvedInitialApplicationData.lastName) || sourceRedetermination.lastName,
      dob: (resolvedInitialApplicationData && resolvedInitialApplicationData.dob) || sourceRedetermination.dob,
      submitted: (resolvedInitialApplicationData && resolvedInitialApplicationData.submitted) || sourceRedetermination.submitted,
      firm: (resolvedInitialApplicationData && resolvedInitialApplicationData.firm) || sourceRedetermination.firm,
      status: 'Granted',
      decisionType: 'Grant'
    };
  }
  const applicationData = requestedPriorAuthority
    ? (priorAuthorityApplicationData || resolvedInitialApplicationData || {})
    : (resolvedInitialApplicationData || priorAuthorityApplicationData || {});
  const hasPriorAuthority = Boolean(priorAuthorityApplicationData);

  // Get prior authority type from the actual data
  let priorAuthorityType = null;
  if (priorAuthorityApplicationData) {
    priorAuthorityType = priorAuthorityApplicationData.priorAuthorityType || 'Expert';
  }
  if (!priorAuthorityType) priorAuthorityType = 'Expert';

  // Generate fallback/derived data for the People tab
  const found = (applicationData && applicationData.ref) ? applicationData : {
    ref: reference,
    reference: reference,
    firstName: 'David George',
    lastName: 'Barr',
    dob: '04 May 1990',
    firm: 'Gray and associations at law<br>OK514R'
  };

  const nameLen = found.firstName.length;
  const application = {
    ...found,
    ref: reference,
    reference: reference,
    niNumber: reference === 'L-YU5-UY3' ? 'Not applicable' : `JT${nameLen}15${nameLen}B`,
    prevReference: reference === 'L-YU5-UY3' ? '300001235' : `30000123${nameLen}`,
    correspondenceAddress: found.correspondenceAddress || (reference === 'L-YU5-UY3' ? 'Bevan Family Law<br>12 Example Street<br>Manchester<br>M1 1AA' : `${nameLen} Armitage house<br>108 petty France<br>London<br>SW2 8QT`),
    homeAddress: found.homeAddress || (reference === 'L-YU5-UY3' ? '25 Example Road<br>Manchester<br>M1 1AA' : `${nameLen * 2} Knightsbridge place<br>117A Russell Square<br>London<br>NW3 6BD`),
    opponentName: found.opponentName || `${found.lastName} city council`,
    children: found.children || [
      { name: `Kaylynn ${found.lastName}`, dob: `20 Dec 202${nameLen % 9}` },
      { name: `Gustavo ${found.lastName}`, dob: `15 Jan 202${(nameLen + 1) % 9}` }
    ],
    isBioParent: reference === 'L-YU5-UY3' ? 'No' : nameLen % 2 === 0 ? 'Yes' : 'No',
    providerFirm: found.firm ? found.firm.split('<br>')[0] : 'Gray and associations at law',
    providerAccount: found.firm && found.firm.includes('<br>') ? found.firm.split('<br>')[1] : reference === 'L-YU5-UY3' ? 'BF123A' : 'OK514R',
    providerAddress: reference === 'L-YU5-UY3' ? '12 Example Street<br>Manchester<br>M1 1AA' : `${nameLen} Liverpool Road<br>Manchester<br>MW2 5WT`,
    providerPhone: reference === 'L-YU5-UY3' ? '01632 960456' : `0712345678${nameLen % 9}`
  };

  // Initialize history with initial application received entry if it doesn't exist
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }

  // Ensure the history entry exists and has the correct format
  if (!req.session.data[versionKey]['app-history'][reference] || req.session.data[versionKey]['app-history'][reference].length === 0 ||
      (req.session.data[versionKey]['app-history'][reference].length > 0 && !req.session.data[versionKey]['app-history'][reference][0].action)) {

    // Clear and initialize
    req.session.data[versionKey]['app-history'][reference] = [];

    // Add initial application received entry
    let submittedDate = 'N/A';

    // Try to get submitted date from applicationData first
    if (applicationData && applicationData.submitted) {
      submittedDate = applicationData.submitted;
    } else if (req.session.data[versionKey]['open-applications']) {
      // Try to get from open-applications if not found in applicationData
      const openApp = req.session.data[versionKey]['open-applications'].find(app => app.ref === reference);
      if (openApp && openApp.submitted) {
        submittedDate = openApp.submitted;
      }
    }

    // If still not found, use current date as fallback
    if (submittedDate === 'N/A') {
      const now = new Date();
      submittedDate = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    }

    const randomHour = Math.floor(Math.random() * 24);
    const randomMin = Math.floor(Math.random() * 60);
    const timeStr = String(randomHour).padStart(2, '0') + ':' + String(randomMin).padStart(2, '0');
    const datetime = submittedDate + ' ' + timeStr;

    req.session.data[versionKey]['app-history'][reference].push({
      timestamp: datetime,
      action: 'Initial application received',
      caseworker: 'N/A',
      details: null
    });
  }

  // Check if application is already assigned (in your list)
  const requestedRedeterminationIndex = Number(req.query.redeterminationIndex);
  const selectedRedetermination = requestedRedetermination
    ? redeterminations.find(redetermination => redetermination.index === requestedRedeterminationIndex)
      || redeterminations.find(redetermination => !['Granted', 'Refused'].includes(redetermination.status))
      || redeterminations[0]
    : null;
  const selectedRedeterminationIndex = selectedRedetermination ? selectedRedetermination.index : requestedRedeterminationIndex;
  const isAssigned = reviewApplication
    ? assignedApplications.some(app => app.ref === reference && app.isPriorAuthorityReview)
    : requestedRedetermination
    ? assignedApplications.some(app => app.ref === reference && app.isRedetermination && app.redeterminationOrder === selectedRedeterminationIndex)
    : assignedApplications.some(app => app.ref === reference && Boolean(app.isPriorAuthority) === requestedPriorAuthority);
  const isInitialApplicationAssigned = assignedApplications.some(app => app.ref === reference && !app.isPriorAuthority);
  const isPriorAuthorityAssigned = assignedApplications.some(app => app.ref === reference && app.isPriorAuthority);
  const isLateLinkedCase = Boolean(applicationData && applicationData.isStandaloneLinkedCase);
  const statusApplication = reviewApplication || (requestedRedetermination
    ? resolvedInitialApplicationData
    : requestedPriorAuthority && resolvedInitialApplicationData && !isLateLinkedCase ? resolvedInitialApplicationData : application);
  const isStatusApplicationAssigned = Boolean(colleagueApplication) || (reviewApplication ? isAssigned : requestedRedetermination || (requestedPriorAuthority && resolvedInitialApplicationData && !isLateLinkedCase)
    ? isInitialApplicationAssigned
    : isAssigned);

  // Convert app-history to historyEvents format for template
  let historyEvents = [];
  if (req.session.data[versionKey]['app-history'] && req.session.data[versionKey]['app-history'][reference]) {
    const totalEvents = req.session.data[versionKey]['app-history'][reference].length;
    historyEvents = req.session.data[versionKey]['app-history'][reference].map((event, index) => {
      const action = event.action || event.title;
      const isPAEvent = action && (action.toLowerCase().includes('prior authority') || action.toLowerCase().includes('amendment') || action.toLowerCase().includes('appeal'));
      const tabAnchor = isPAEvent ? '#prior-authority' : '';
      const isLastEvent = index === totalEvents - 1;
      return {
        datetime: event.timestamp || event.datetime,
        caseworker: event.caseworker,
        title: action === 'Redetermination request received'
          ? (event.redeterminationType === 'Add a proceeding' ? 'Add proceedings' : event.redeterminationType || 'Add proceedings') + ' request received'
          : action,
        versionLink: !isLastEvent ? `${basePath}/application/${reference}?viewVersion=${index}${tabAnchor}` : null,
        changes: event.changes || null,
        notes: event.notes || null,
        details: event.details || null,  // Pass details separately for notes
        justification: event.expandedText || event.justification || (event.type !== 'note' ? event.details : null) || null,
        oldValue: event.oldValue || null,
        newValue: event.newValue || null
      };
    });
  }

  // Check if viewing a previous version
  const viewVersion = req.query.viewVersion ? parseInt(req.query.viewVersion) : null;
  const isViewingPreviousVersion = viewVersion !== null && viewVersion < historyEvents.length - 1;

  // Get history array for reconstruction
  const historyArray = req.session.data[versionKey]['app-history'] && req.session.data[versionKey]['app-history'][reference]
    ? req.session.data[versionKey]['app-history'][reference]
    : [];

  // If viewing a specific version, reconstruct the application state at that point
  let versionedApplication = application;
  let versionedTitle = null;

  if (isViewingPreviousVersion && viewVersion !== null) {
    // Reconstruct application state at this version
    versionedApplication = reconstructApplicationAtVersion(application, historyArray, viewVersion);

    // Get the event title for display
    if (historyArray[viewVersion]) {
      versionedTitle = historyArray[viewVersion].action || 'Unknown event';
    }
  }

  res.render('v6-v5/application-details.njk', {
    pageTitle: reference,
    reference: reference,
    application: isViewingPreviousVersion ? versionedApplication : application,
    initialApplication: resolvedInitialApplicationData,
    priorAuthorityApplication: priorAuthorityApplicationData,
    priorAuthorityReview: reviewApplication,
    colleagueApplication: colleagueApplication,
    statusApplication: statusApplication,
    hasLinkedCases: hasLinkedCases,
    linkedCases: linkedCasesForView,
    isAssociatedLinkedCase: isAssociatedLinkedCase,
    viewingRedetermination: requestedRedetermination,
    redeterminationAssignmentIndex: selectedRedeterminationIndex,
    groupedRedeterminationFlow: redeterminations.some(request => request.groupedRedeterminationFlow),
    amendmentRequestType: redeterminations[0]?.redeterminationType || 'Add proceedings',
    linkedLeadReference: linkedLeadReference,
    applicationRoutePrefix: basePath,
    hasPriorAuthority: hasPriorAuthority,
    priorAuthorityType: priorAuthorityType,
    redeterminations: redeterminations,
    redeterminationAdditionalDetails: redeterminationAdditionalDetails,
    pendingRedeterminationCount: pendingRedeterminationCount,
    sessionData: req.session.data[versionKey],
    isAssigned: isAssigned,
    isInitialApplicationAssigned: isInitialApplicationAssigned,
    isPriorAuthorityAssigned: isPriorAuthorityAssigned,
    isStatusApplicationAssigned: isStatusApplicationAssigned,
    requestedPriorAuthority: requestedPriorAuthority,
    historyEvents: historyEvents,
    isViewingPreviousVersion: isViewingPreviousVersion,
    viewVersion: viewVersion,
    versionedTitle: versionedTitle
  });

  // Clear toast after rendering so it only shows once (clear on next request to this route)
  if (req.session.data[versionKey] && req.session.data[versionKey].toast) {
    req.session.data[versionKey].toast = null;
  }

  console.log('APPLICATION REF:', application.ref, 'REFERENCE:', reference);
});

// GET /change/:reference/:field - Display change input form
router.get('/change/:reference/:field', function(req, res) {
  const { reference, field } = req.params;

  // Map field names to display names
  const fieldNames = {
    'first-name': 'First name',
    'last-name': 'Last name',
    'last-name-birth': 'Last name at birth',
    'date-of-birth': 'Date of birth',
    'ni-number': 'National Insurance number',
    'home-address': 'Home address',
    'correspondence-address': 'Correspondence address',
    'opponent-name': 'Opponent name',
    'child-name': 'Child 1 name',
    'child-1-dob': 'Child 1 date of birth',
    'child-2-name': 'Child 2 name',
    'child-2-dob': 'Child 2 date of birth'
  };

  if (!fieldNames[field]) {
    return res.status(404).send('Field not found');
  }

  res.render(`v6/change/${field}.njk`, {
    reference: reference,
    field: field,
    fieldName: fieldNames[field],
    sessionData: req.session.data[versionKey]
  });
});

// POST /change/:reference/:field - Save form input and redirect to confirm
router.post('/change/:reference/:field', function(req, res) {
  const { reference, field } = req.params;
  const { newValue, justification } = req.body;

  // Save to session
  req.session.data[versionKey]['change-reference'] = reference;
  req.session.data[versionKey]['change-field'] = field;
  req.session.data[versionKey]['change-new-value'] = newValue;
  req.session.data[versionKey]['change-justification'] = justification;

  res.redirect(`${basePath}/change/${reference}/${field}/confirm`);
});

// GET /change/:reference/:field/confirm - Display confirmation page
router.get('/change/:reference/:field/confirm', function(req, res) {
  const { reference, field } = req.params;

  const fieldNames = {
    'first-name': 'First name',
    'last-name': 'Last name',
    'last-name-birth': 'Last name at birth',
    'date-of-birth': 'Date of birth',
    'ni-number': 'National Insurance number',
    'home-address': 'Home address',
    'correspondence-address': 'Correspondence address',
    'opponent-name': 'Opponent name',
    'child-name': 'Child 1 name',
    'child-1-dob': 'Child 1 date of birth',
    'child-2-name': 'Child 2 name',
    'child-2-dob': 'Child 2 date of birth'
  };

  res.render('v6-v5/change/confirm.njk', {
    reference: reference,
    field: field,
    fieldName: fieldNames[field] || field,
    sessionData: req.session.data[versionKey]
  });
});

// POST /change/:reference/:field/confirm - Confirm change and save to history
router.post('/change/:reference/:field/confirm', function(req, res) {
  const { reference, field } = req.params;
  const newValue = req.session.data[versionKey]['change-new-value'];
  const justification = req.session.data[versionKey]['change-justification'];

  // Find the application
  let application = null;
  if (req.session.data[versionKey]['assigned-applications']) {
    application = req.session.data[versionKey]['assigned-applications'].find(app => app.ref === reference);
  }
  if (!application && req.session.data[versionKey]['completed-applications']) {
    application = req.session.data[versionKey]['completed-applications'].find(app => app.ref === reference);
  }
  if (!application && req.session.data[versionKey]['open-applications']) {
    application = req.session.data[versionKey]['open-applications'].find(app => app.ref === reference);
  }

  // Get old value from application
  let oldValue = 'N/A';
  let displayField = field.replace('-', ' ').replace(/\b\w/g, l => l.toUpperCase());

  if (field === 'first-name') oldValue = application?.firstName || 'N/A';
  else if (field === 'last-name') oldValue = application?.lastName || 'N/A';
  else if (field === 'last-name-birth') oldValue = application?.lastName || 'N/A';
  else if (field === 'date-of-birth') oldValue = application?.dob || 'N/A';
  else if (field === 'ni-number') oldValue = application?.niNumber || 'N/A';
  else if (field === 'home-address') oldValue = application?.homeAddress ? application.homeAddress.replace(/<br>/g, ' ') : 'N/A';
  else if (field === 'correspondence-address') oldValue = application?.correspondenceAddress ? application.correspondenceAddress.replace(/<br>/g, ' ') : 'N/A';
  else if (field === 'opponent-name') oldValue = application?.opponentName || 'N/A';
  else if (field === 'child-name') oldValue = application?.children?.[0]?.name || 'N/A';
  else if (field === 'child-1-dob') oldValue = application?.children?.[0]?.dob || 'N/A';
  else if (field === 'child-2-name') oldValue = application?.children?.[1]?.name || 'N/A';
  else if (field === 'child-2-dob') oldValue = application?.children?.[1]?.dob || 'N/A';

  // Update application data
  if (field === 'first-name') application.firstName = newValue;
  else if (field === 'last-name') application.lastName = newValue;
  else if (field === 'last-name-birth') application.lastName = newValue;
  else if (field === 'date-of-birth') application.dob = newValue;
  else if (field === 'ni-number') application.niNumber = newValue;
  else if (field === 'home-address') application.homeAddress = newValue.replace(/\n/g, '<br>');
  else if (field === 'correspondence-address') application.correspondenceAddress = newValue.replace(/\n/g, '<br>');
  else if (field === 'opponent-name') application.opponentName = newValue;
  else if (field === 'child-name' && application.children?.[0]) application.children[0].name = newValue;
  else if (field === 'child-1-dob' && application.children?.[0]) application.children[0].dob = newValue;
  else if (field === 'child-2-name' && application.children?.[1]) application.children[1].name = newValue;
  else if (field === 'child-2-dob' && application.children?.[1]) application.children[1].dob = newValue;

  // Add to history
  if (!req.session.data[versionKey]['app-history']) {
    req.session.data[versionKey]['app-history'] = {};
  }
  if (!req.session.data[versionKey]['app-history'][reference]) {
    req.session.data[versionKey]['app-history'][reference] = [];
  }

  // Generate timestamp
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const datetime = dateStr + ' ' + timeStr;
  const caseworker = application?.caseworker || 'Mo Bradshaw';

  req.session.data[versionKey]['app-history'][reference].push({
    timestamp: datetime,
    action: `${displayField} updated`,
    caseworker: caseworker,
    details: justification || null
  });

  // Clear change session data
  delete req.session.data[versionKey]['change-reference'];
  delete req.session.data[versionKey]['change-field'];
  delete req.session.data[versionKey]['change-new-value'];
  delete req.session.data[versionKey]['change-justification'];

  res.redirect(`${basePath}/application/${reference}#people`);
});

// =========================================================
// PRIOR AUTHORITY (COUNSEL) - MAKE ASSESSMENT FLOW (V6)
// =========================================================

function findApplicationByReference(req, reference, isPriorAuthority) {
  if (includePriorAuthorityReview && isPriorAuthority) {
    const review = findReview(req.session.data[versionKey], reference);
    if (review) return review;
  }
  const collections = [
    req.session.data[versionKey]['assigned-applications'] || [],
    req.session.data[versionKey]['completed-applications'] || [],
    req.session.data[versionKey]['open-applications'] || []
  ];

  for (const collection of collections) {
    const match = collection.find(app => app.ref === reference && Boolean(app.isPriorAuthority) === Boolean(isPriorAuthority));
    if (match) {
      return match;
    }
  }

  return null;
}

function defaultCounselTypeForApplication(application) {
  const priorAuthorityType = (application && application.priorAuthorityType) || '';
  if (priorAuthorityType.includes("King's Counsel and Two Junior Counsel")) return "King's Counsel and Two Junior Counsel";
  if (priorAuthorityType.includes("King's Counsel and Junior Counsel")) return "King's Counsel and Junior Counsel";
  if (priorAuthorityType.includes('Two Junior Counsel')) return 'Two Junior Counsel';
  if (priorAuthorityType.includes("King's Counsel")) return "King's Counsel alone";
  if (priorAuthorityType.includes('Junior Counsel')) return 'Two Junior Counsel';
  return "King's Counsel alone";
}

function updatePriorAuthorityStatusForReference(req, reference, decision) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, reference) : null;
  if (review) {
    const grantDetails = decision === 'Grant' ? getReviewGrantCalculation(data, review).details : null;
    review.status = decision === 'Refuse' ? 'Refused' : 'Granted';
    review.decisionType = decision;
    review.decisionExplanation = data['review-decision-explanation'];
    if (grantDetails) review.grantDetails = grantDetails;
    else delete review.grantDetails;
    delete review.grantedAmount;
    review.decisionDate = new Date().toLocaleDateString('en-GB');
    for (const key of ['open-applications-all', 'open-applications']) {
      if (data[key]) data[key] = data[key].filter(application => !(application.ref === reference && application.isPriorAuthorityReview));
    }
    data['completed-applications'].push({ ...review });
    const grantSummary = review.grantDetails
      ? ' Additional amount granted' + (review.apportioned ? ' for this prior authority' : '') + ': £' + review.grantDetails.additionalShare + '.'
        + ' Total approved hours: ' + review.grantDetails.approvedHours + ' hours ' + review.grantDetails.approvedMinutes
        + ' minutes. Approved hourly rate: £' + review.grantDetails.approvedRate + '.'
      : '';
    addHistoryEvent(req, reference, 'Prior authority review ' + review.status.toLowerCase(), review.caseworker, review.decisionExplanation + grantSummary);
    return;
  }
  const collections = [
    req.session.data[versionKey]['assigned-applications'] || [],
    req.session.data[versionKey]['completed-applications'] || [],
    req.session.data[versionKey]['open-applications'] || []
  ];

  const status = decision === 'Refuse' ? 'Refused' : 'Granted';
  const decisionType = decision === 'Refuse' ? 'Refuse' : 'Grant';

  collections.forEach(collection => {
    collection.forEach(app => {
      if (app.ref === reference && app.isPriorAuthority) {
        app.status = status;
        app.decisionType = decisionType;
      }
    });
  });
}

function removePriorAuthorityFromAssignedList(req, reference) {
  const assigned = req.session.data[versionKey]['assigned-applications'] || [];
  req.session.data[versionKey]['assigned-applications'] = assigned.filter(app =>
    !(app.ref === reference && (app.isPriorAuthority || (includePriorAuthorityReview && app.isPriorAuthorityReview))));
}

router.get('/counsel-assessment/decision', function (req, res) {
  const reference = req.query.reference || req.session.data[versionKey]['counsel-assessment-reference'] || '';
  const currentReference = req.session.data[versionKey]['counsel-assessment-reference'];

  if (reference && reference !== currentReference) {
    // Entering from application details starts a fresh decision step; do not preselect Grant.
    delete req.session.data[versionKey]['counsel-decision'];
    delete req.session.data[versionKey]['counsel-covers'];
    delete req.session.data[versionKey]['counsel-justification'];
    delete req.session.data[versionKey]['counsel-refuse-justification'];
    delete req.session.data[versionKey]['counsel-type-granted'];
    delete req.session.data[versionKey]['counsel-assessment-errors'];
    delete req.session.data[versionKey]['counsel-refuse-justification-errors'];
    req.session.data[versionKey]['counsel-assessment-reference'] = reference;
  }

  const priorAuthorityApplication = reference
    ? findApplicationByReference(req, reference, true)
    : null;

  const priorAuthorityAlreadyDecided = priorAuthorityApplication &&
    (priorAuthorityApplication.status === 'Granted' || priorAuthorityApplication.status === 'Refused');

  // Do not allow a new assessment when a decision already exists.
  if (reference && priorAuthorityAlreadyDecided) {
    res.redirect(`${basePath}/application/${reference}?isPriorAuthority=true#prior-authority`);
    return;
  }

  const defaultCounselType = defaultCounselTypeForApplication(priorAuthorityApplication);
  req.session.data[versionKey]['counsel-default-counsel-type'] = defaultCounselType;

  if (!req.session.data[versionKey]['counsel-type-granted']) {
    req.session.data[versionKey]['counsel-type-granted'] = defaultCounselType;
  }

  req.session.data[versionKey]['counsel-application-type'] = (priorAuthorityApplication && priorAuthorityApplication.priorAuthorityType)
    ? `Prior authority - ${priorAuthorityApplication.priorAuthorityType}`
    : 'Prior authority - Counsel';

  const errors = req.session.data[versionKey]['counsel-assessment-errors'] || null;
  delete req.session.data[versionKey]['counsel-assessment-errors'];

  res.render('v6-v5/counsel-assessment/decision.njk', {
    pageTitle: 'Make your decision - Prior Authority',
    reference: reference,
    defaultCounselType: defaultCounselType,
    errors: errors
  });
});

router.post('/counsel-assessment/decision-handler', function (req, res) {
  const decision = req.body['counsel-decision'];

  const errors = {};
  if (!decision) {
    errors.decision = 'Select grant or refuse to continue';
  }

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['counsel-assessment-errors'] = errors;
    res.redirect(basePath + '/counsel-assessment/decision');
    return;
  }

  // Counsel type should always resolve to a value (selected or pre-selected default).
  if (!req.session.data[versionKey]['counsel-type-granted']) {
    req.session.data[versionKey]['counsel-type-granted'] = req.session.data[versionKey]['counsel-default-counsel-type'] || "King's Counsel";
  }

  if (decision === 'Refuse') {
    res.redirect(basePath + '/counsel-assessment/refuse-justification');
    return;
  }

  res.redirect(basePath + '/counsel-assessment/what-it-covers');
});

router.get('/counsel-assessment/refuse-justification', function (req, res) {
  const errors = req.session.data[versionKey]['counsel-refuse-justification-errors'] || null;
  delete req.session.data[versionKey]['counsel-refuse-justification-errors'];

  res.render('v6-v5/counsel-assessment/refuse-justification.njk', {
    pageTitle: 'Why are you refusing this request? - Prior Authority',
    reference: req.session.data[versionKey]['counsel-assessment-reference'] || '',
    errors: errors
  });
});

router.post('/counsel-assessment/refuse-justification-handler', function (req, res) {
  const justification = (req.body['counsel-refuse-justification'] || '').trim();

  const errors = {};
  if (!justification) {
    errors.justification = 'Enter justification for refusing this request';
  }

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['counsel-refuse-justification-errors'] = errors;
    res.redirect(basePath + '/counsel-assessment/refuse-justification');
    return;
  }

  req.session.data[versionKey]['counsel-refuse-justification'] = justification;
  res.redirect(basePath + '/counsel-assessment/check-your-answers');
});

router.get('/counsel-assessment/what-it-covers', function (req, res) {
  res.render('v6-v5/counsel-assessment/what-it-covers.njk', {
    pageTitle: 'What does this application cover? - Prior Authority',
    reference: req.session.data[versionKey]['counsel-assessment-reference'] || ''
  });
});

router.post('/counsel-assessment/covers-handler', function (req, res) {
  res.redirect(basePath + '/counsel-assessment/check-your-answers');
});

router.get('/counsel-assessment/check-your-answers', function (req, res) {
  res.render('v6-v5/counsel-assessment/check-your-answers.njk', {
    pageTitle: 'Check your answers - Prior Authority',
    reference: req.session.data[versionKey]['counsel-assessment-reference'] || ''
  });
});

router.post('/counsel-assessment/submit-assessment', function (req, res) {
  const reference = req.session.data[versionKey]['counsel-assessment-reference'];
  const decision = req.session.data[versionKey]['counsel-decision'];

  if (!decision) {
    res.redirect(`${basePath}/counsel-assessment/decision?reference=${reference || ''}`);
    return;
  }

  if (reference) {
    updatePriorAuthorityStatusForReference(req, reference, decision);
    removePriorAuthorityFromAssignedList(req, reference);
  }
  res.redirect(basePath + '/counsel-assessment/confirmation');
});

router.get('/counsel-assessment/confirmation', function (req, res) {
  res.render('v6-v5/counsel-assessment/confirmation.njk', {
    pageTitle: 'Assessment for prior authority completed - Prior Authority',
    reference: req.session.data[versionKey]['counsel-assessment-reference'] || 'CRM4-Counsel-123'
  });
});

// =========================================================
// PRIOR AUTHORITY (EXPERT) - MAKE ASSESSMENT FLOW (V6)
// =========================================================

function expertDetailsForApplication(application) {
  const priorAuthorityType = (application && application.priorAuthorityType) || '';

  // Read from application data fields if present
  if (application && application.expertName) {
    return {
      requestType: priorAuthorityType || 'Expert',
      name: application.expertName,
      type: application.expertType || 'Not provided',
      location: application.expertLocation || 'Not provided',
      hours: application.expertHours || '00',
      minutes: application.expertMinutes || '00',
      rate: application.expertRate || '0',
      requestedAmount: application.expertRequestedAmount || '0'
    };
  }

  // Fallback defaults based on type
  if (priorAuthorityType.includes('Psychiatrist')) {
    return {
      requestType: priorAuthorityType || 'Expert - Psychiatrist',
      name: 'Dr Morley Calzoni',
      type: 'Psychiatrist',
      location: 'SW1A 1AA',
      hours: '60',
      minutes: '00',
      rate: '100.80',
      requestedAmount: '6048.00'
    };
  }

  if (priorAuthorityType.includes('Physiotherapist')) {
    return {
      requestType: priorAuthorityType || 'Expert - Physiotherapist',
      name: 'Dr Rachel Thompson',
      type: 'Physiotherapist',
      location: 'M1 1AE',
      hours: '40',
      minutes: '00',
      rate: '85.50',
      requestedAmount: '3420.00'
    };
  }

  return {
    requestType: priorAuthorityType || 'Expert',
    name: 'Dr Andrew Wilson',
    type: 'Medical examiner',
    location: 'B1 1AA',
    hours: '50',
    minutes: '00',
    rate: '95.00',
    requestedAmount: '4750.00'
  };
}

function formatCurrencyGBP(amountString) {
  const numeric = Number(String(amountString || '').replace(/,/g, ''));
  if (!Number.isFinite(numeric)) return 'Not provided';
  return `£${numeric.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function postcodeForExpertLocation(location, priorAuthorityType) {
  const locationText = String(location || '');
  const typeText = String(priorAuthorityType || '');

  if (/[A-Z]{1,2}\d/.test(locationText)) {
    return locationText;
  }

  if (locationText === 'Manchester' || typeText.includes('Physiotherapist')) {
    return 'M1 1AE';
  }

  if (locationText === 'Birmingham') {
    return 'B1 1AA';
  }

  return 'SW1A 1AA';
}

router.get('/expert-assessment/decision', function (req, res) {
  const reference = req.query.reference || req.session.data[versionKey]['expert-assessment-reference'] || '';
  const currentReference = req.session.data[versionKey]['expert-assessment-reference'];

  if (reference && reference !== currentReference) {
    // Starting from the details page resets this flow.
    delete req.session.data[versionKey]['expert-decision'];
    delete req.session.data[versionKey]['expert-justification'];
    delete req.session.data[versionKey]['expert-refuse-justification'];
    delete req.session.data[versionKey]['expert-amount-decision'];
    delete req.session.data[versionKey]['expert-new-amount'];
    delete req.session.data[versionKey]['expert-new-name'];
    delete req.session.data[versionKey]['expert-new-type'];
    delete req.session.data[versionKey]['expert-new-location'];
    delete req.session.data[versionKey]['expert-new-rate'];
    delete req.session.data[versionKey]['expert-new-hours'];
    delete req.session.data[versionKey]['expert-new-minutes'];
    delete req.session.data[versionKey]['expert-new-total-amount'];
    delete req.session.data[versionKey]['expert-assessment-errors'];
    delete req.session.data[versionKey]['review-decision-explanation'];
    delete req.session.data[versionKey]['review-grant-details-confirmed'];
    delete req.session.data[versionKey]['review-grant-amount'];
    delete req.session.data[versionKey]['review-grant-option'];
    delete req.session.data[versionKey]['review-grant-custom-amount'];
    delete req.session.data[versionKey]['review-grant-additional-input'];
    delete req.session.data[versionKey]['review-grant-hours'];
    delete req.session.data[versionKey]['review-grant-minutes'];
    delete req.session.data[versionKey]['review-grant-rate'];
    delete req.session.data[versionKey]['review-grant-preview'];
    delete req.session.data[versionKey]['review-grant-explanation'];
    delete req.session.data[versionKey]['review-refusal-explanation'];
    delete req.session.data[versionKey]['review-refusal-confirmed'];
    delete req.session.data[versionKey]['review-refusal-errors'];
    delete req.session.data[versionKey]['review-grant-errors'];
    delete req.session.data[versionKey]['expert-refuse-justification-errors'];
    delete req.session.data[versionKey]['expert-assessment-amount-errors'];
    delete req.session.data[versionKey]['expert-assessment-new-amount-errors'];
    req.session.data[versionKey]['expert-assessment-reference'] = reference;
  }

  const priorAuthorityApplication = reference
    ? findApplicationByReference(req, reference, true)
    : null;

  const priorAuthorityAlreadyDecided = priorAuthorityApplication &&
    (priorAuthorityApplication.status === 'Granted' || priorAuthorityApplication.status === 'Refused');

  if (reference && priorAuthorityAlreadyDecided) {
    res.redirect(`${basePath}/application/${reference}?isPriorAuthority=true#prior-authority`);
    return;
  }

  const expertDetails = expertDetailsForApplication(priorAuthorityApplication);

  req.session.data[versionKey]['expert-application-type'] = (priorAuthorityApplication && priorAuthorityApplication.priorAuthorityType)
    ? `Prior authority - ${priorAuthorityApplication.priorAuthorityType}`
    : 'Prior authority - Expert';
  req.session.data[versionKey]['expert-request-type'] = expertDetails.requestType;
  req.session.data[versionKey]['expert-default-name'] = expertDetails.name;
  req.session.data[versionKey]['expert-default-type'] = expertDetails.type;
  req.session.data[versionKey]['expert-default-location'] = postcodeForExpertLocation(expertDetails.location, priorAuthorityApplication && priorAuthorityApplication.priorAuthorityType);
  req.session.data[versionKey]['expert-default-rate'] = expertDetails.rate;
  req.session.data[versionKey]['expert-default-hours'] = expertDetails.hours;
  req.session.data[versionKey]['expert-default-minutes'] = expertDetails.minutes;
  req.session.data[versionKey]['expert-requested-amount'] = expertDetails.requestedAmount;

  const errors = req.session.data[versionKey]['expert-assessment-errors'] || null;
  delete req.session.data[versionKey]['expert-assessment-errors'];

  res.render('v6-v5/expert-assessment/decision.njk', {
    pageTitle: 'Make a decision - Prior Authority',
    reference: reference,
    priorAuthorityReview: priorAuthorityApplication && priorAuthorityApplication.isPriorAuthorityReview ? priorAuthorityApplication : null,
    errors: errors
  });
});

router.post('/expert-assessment/decision-handler', function (req, res) {
  const decision = req.body['expert-decision'];
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (review) {
    delete data['review-grant-details-confirmed'];
    delete data['review-refusal-confirmed'];
    const errors = validateReviewDecisionChoice(decision);
    if (Object.keys(errors).length) {
      data['expert-assessment-errors'] = errors;
      return res.redirect(basePath + '/expert-assessment/decision');
    }
    if (decision === 'Refuse') delete data['review-decision-explanation'];
    return res.redirect(basePath + (decision === 'Grant'
      ? '/expert-assessment/review-grant-details'
      : '/expert-assessment/review-refusal-explanation'));
  }

  const errors = {};
  if (!decision) errors.decision = 'Select grant or refuse to continue';

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['expert-assessment-errors'] = errors;
    res.redirect(basePath + '/expert-assessment/decision');
    return;
  }

  if (decision === 'Refuse') {
    res.redirect(basePath + '/expert-assessment/refuse-justification');
    return;
  }

  res.redirect(basePath + '/expert-assessment/amount');
});

router.get('/expert-assessment/refuse-justification', function (req, res) {
  const errors = req.session.data[versionKey]['expert-refuse-justification-errors'] || null;
  delete req.session.data[versionKey]['expert-refuse-justification-errors'];

  res.render('v6-v5/expert-assessment/refuse-justification.njk', {
    pageTitle: 'Why are you refusing this request? - Prior Authority',
    reference: req.session.data[versionKey]['expert-assessment-reference'] || '',
    errors: errors
  });
});

router.post('/expert-assessment/refuse-justification-handler', function (req, res) {
  const justification = (req.body['expert-refuse-justification'] || '').trim();

  const errors = {};
  if (!justification) {
    errors.justification = 'Enter justification for refusing this request';
  }

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['expert-refuse-justification-errors'] = errors;
    res.redirect(basePath + '/expert-assessment/refuse-justification');
    return;
  }

  req.session.data[versionKey]['expert-refuse-justification'] = justification;
  res.redirect(basePath + '/expert-assessment/check-your-answers');
});

router.get('/expert-assessment/amount', function (req, res) {
  const errors = req.session.data[versionKey]['expert-assessment-amount-errors'] || null;
  delete req.session.data[versionKey]['expert-assessment-amount-errors'];

  res.render('v6-v5/expert-assessment/amount.njk', {
    pageTitle: 'Make a decision - Prior Authority',
    reference: req.session.data[versionKey]['expert-assessment-reference'] || '',
    requestedAmount: formatCurrencyGBP(req.session.data[versionKey]['expert-requested-amount']),
    errors: errors
  });
});

router.post('/expert-assessment/amount-handler', function (req, res) {
  const amountDecision = req.body['expert-amount-decision'];
  const justification = (req.body['expert-justification'] || '').trim();

  const errors = {};
  if (!amountDecision) errors.amountDecision = 'Select the amount to grant';
  if (!justification) errors.justification = 'Enter justification';

  if (Object.keys(errors).length > 0) {
    req.session.data[versionKey]['expert-assessment-amount-errors'] = errors;
    res.redirect(basePath + '/expert-assessment/amount');
    return;
  }

  req.session.data[versionKey]['expert-justification'] = justification;

  if (amountDecision === 'new') {
    req.session.data[versionKey]['expert-new-name'] = (req.body['expert-new-name'] || '').trim() || req.session.data[versionKey]['expert-default-name'] || 'Dr Andrew Wilson';
    req.session.data[versionKey]['expert-new-type'] = (req.body['expert-new-type'] || '').trim() || req.session.data[versionKey]['expert-default-type'] || 'Medical examiner';
    req.session.data[versionKey]['expert-new-location'] = (req.body['expert-new-location'] || '').trim() || req.session.data[versionKey]['expert-default-location'] || 'B1 1AA';
    req.session.data[versionKey]['expert-new-rate'] = (req.body['expert-new-rate'] || '').trim() || req.session.data[versionKey]['expert-default-rate'] || '95.00';
    req.session.data[versionKey]['expert-new-hours'] = (req.body['expert-new-hours'] || '').trim() || req.session.data[versionKey]['expert-default-hours'] || '50';
    req.session.data[versionKey]['expert-new-minutes'] = (req.body['expert-new-minutes'] || '').trim() || req.session.data[versionKey]['expert-default-minutes'] || '00';

    const rawTotalAmount = (req.body['expert-new-total-amount'] || '').trim();
    req.session.data[versionKey]['expert-new-total-amount'] = rawTotalAmount;

    const normalized = rawTotalAmount.replace(/[£,\s]/g, '');
    const parsed = Number(normalized);
    req.session.data[versionKey]['expert-new-amount'] = Number.isFinite(parsed) && parsed > 0
      ? parsed.toFixed(2)
      : req.session.data[versionKey]['expert-requested-amount'];
  } else {
    delete req.session.data[versionKey]['expert-new-name'];
    delete req.session.data[versionKey]['expert-new-type'];
    delete req.session.data[versionKey]['expert-new-location'];
    delete req.session.data[versionKey]['expert-new-rate'];
    delete req.session.data[versionKey]['expert-new-hours'];
    delete req.session.data[versionKey]['expert-new-minutes'];
    delete req.session.data[versionKey]['expert-new-total-amount'];
    delete req.session.data[versionKey]['expert-new-amount'];
  }

  res.redirect(basePath + '/expert-assessment/check-your-answers');
});

router.get('/expert-assessment/new-amount', function (req, res) {
  const errors = req.session.data[versionKey]['expert-assessment-new-amount-errors'] || null;
  delete req.session.data[versionKey]['expert-assessment-new-amount-errors'];

  res.render('v6-v5/expert-assessment/new-amount.njk', {
    pageTitle: 'Make a decision - Prior Authority',
    reference: req.session.data[versionKey]['expert-assessment-reference'] || '',
    requestedAmount: formatCurrencyGBP(req.session.data[versionKey]['expert-requested-amount']),
    errors: errors
  });
});

router.post('/expert-assessment/new-amount-handler', function (req, res) {
  const rawAmount = (req.body['expert-new-amount'] || '').trim();
  const normalized = rawAmount.replace(/[£,\s]/g, '');
  const parsed = Number(normalized);

  if (!normalized || !Number.isFinite(parsed) || parsed <= 0) {
    req.session.data[versionKey]['expert-assessment-new-amount-errors'] = {
      newAmount: 'Enter a valid new amount'
    };
    res.redirect(basePath + '/expert-assessment/new-amount');
    return;
  }

  req.session.data[versionKey]['expert-new-amount'] = parsed.toFixed(2);
  res.redirect(basePath + '/expert-assessment/check-your-answers');
});

function hasConfirmedReviewRefusal(data, review) {
  const confirmed = data['review-refusal-confirmed'];
  return confirmed?.reference === review.ref
    && confirmed.explanation === data['review-decision-explanation']
    && confirmed.draft === data['review-refusal-explanation'];
}

router.get('/expert-assessment/review-refusal-explanation', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (!review || data['expert-decision'] !== 'Refuse') {
    return res.redirect(basePath + '/expert-assessment/decision');
  }
  const errors = data['review-refusal-errors'];
  delete data['review-refusal-errors'];
  res.render('v6-v6/review-refusal-explanation.njk', { reference: review.ref, errors });
});

router.post('/expert-assessment/review-refusal-explanation-handler', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (!review || data['expert-decision'] !== 'Refuse') {
    return res.redirect(basePath + '/expert-assessment/decision');
  }
  const explanation = req.body['review-refusal-explanation'];
  data['review-refusal-explanation'] = typeof explanation === 'string' ? explanation : '';
  const errors = validateReviewDecision('Refuse', explanation);
  delete data['review-refusal-confirmed'];
  if (Object.keys(errors).length) {
    data['review-refusal-errors'] = errors;
    return res.redirect(basePath + '/expert-assessment/review-refusal-explanation');
  }
  data['review-decision-explanation'] = explanation.trim();
  data['review-refusal-confirmed'] = {
    reference: review.ref, explanation: data['review-decision-explanation'], draft: explanation
  };
  res.redirect(basePath + '/expert-assessment/check-your-answers');
});

function hasConfirmedReviewGrant(data, review) {
  const confirmed = data['review-grant-details-confirmed'];
  return confirmed?.version === 3
    && confirmed.reference === review.ref
    && confirmed.option === data['review-grant-option']
    && confirmed.amount === data['review-grant-amount']
    && (confirmed.option !== 'custom' || (
      confirmed.hours === data['review-grant-hours']
      && confirmed.minutes === data['review-grant-minutes']
      && confirmed.rate === data['review-grant-rate']
      && confirmed.enteredAdditional === data['review-grant-additional-input']
      && !validateReviewGrantAmount(data['review-grant-additional-input'], calculateReviewGrant(review).outstanding)
      && calculateReviewGrant(review, data['review-grant-additional-input']).additionalShare === confirmed.amount
    ))
    && confirmed.explanation === data['review-decision-explanation'];
}

function clearUnenteredReviewAmount(calculation) {
  if (!calculation.details) return calculation;
  return {
    ...calculation,
    details: { ...calculation.details, additionalShare: '', totalShareAfterReview: '', remainingAmount: '' }
  };
}

function getReviewGrantCalculation(data, review, { allowMissingAdditional = false } = {}) {
  const full = data['review-grant-option'] === 'full';
  const additional = data['review-grant-additional-input'];
  const missingAdditional = typeof additional !== 'string' || !additional.trim();
  const calculation = calculateRevisedReviewGrant(review, {
    hours: full ? review.expertHours : data['review-grant-hours'],
    minutes: full ? review.expertMinutes : data['review-grant-minutes'],
    rate: full ? review.expertRate : data['review-grant-rate']
  }, {
    allowUnchanged: !full && allowMissingAdditional && missingAdditional,
    additionalAmount: full || (allowMissingAdditional && missingAdditional) ? undefined : (additional ?? '')
  });
  return !full && allowMissingAdditional && missingAdditional ? clearUnenteredReviewAmount(calculation) : calculation;
}

router.get('/expert-assessment/review-grant-details', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (!review || data['expert-decision'] !== 'Grant') {
    return res.redirect(basePath + '/expert-assessment/decision');
  }
  const errors = data['review-grant-errors'];
  delete data['review-grant-errors'];
  if (!data['review-grant-option'] && !errors?.option) {
    data['review-grant-option'] = data['review-grant-amount'] ? 'custom' : 'full';
  }
  if (data['review-grant-hours'] === undefined) data['review-grant-hours'] = review.expertHours;
  if (data['review-grant-minutes'] === undefined) data['review-grant-minutes'] = review.expertMinutes || '00';
  if (data['review-grant-rate'] === undefined) data['review-grant-rate'] = review.expertRate;
  const confirmed = data['review-grant-details-confirmed'];
  if (data['review-grant-additional-input'] === undefined && confirmed?.version === 2 && confirmed.option === 'custom') {
    data['review-grant-additional-input'] = confirmed.amount;
  }
  res.render('v6-v6/review-grant-details.njk', {
    reference: review.ref,
    priorAuthorityReview: review,
    grantDetails: calculateReviewGrant(review),
    remainingRequestedTime: getRemainingRequestedTime(review),
    preview: data['review-grant-preview'],
    errors
  });
});

router.get(['/expert-assessment/review-grant-preview/:hours/:minutes/:rate', '/expert-assessment/review-grant-preview/:hours/:minutes/:rate/:additional'], function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (!review || data['expert-decision'] !== 'Grant') {
    return res.status(400).json({ error: 'The review assessment is not available' });
  }
  const inputs = [req.params.hours, req.params.minutes, req.params.rate];
  if (req.params.additional !== undefined) inputs.push(req.params.additional);
  if (inputs.some(value => !value.startsWith('v'))) {
    return res.status(400).json({ error: 'Invalid calculation request' });
  }
  const additional = inputs[3]?.slice(1);
  const result = calculateRevisedReviewGrant(review, {
    hours: inputs[0].slice(1), minutes: inputs[1].slice(1), rate: inputs[2].slice(1)
  }, { allowUnchanged: true, additionalAmount: additional?.trim() ? additional : undefined });
  res.set('Cache-Control', 'no-store');
  res.json(additional !== undefined && !additional.trim() ? clearUnenteredReviewAmount(result) : result);
});

router.post('/expert-assessment/review-grant-details-handler', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (!review || data['expert-decision'] !== 'Grant') {
    return res.redirect(basePath + '/expert-assessment/decision');
  }
  const errors = {};
  const option = req.body['review-grant-option'];
  data['review-grant-option'] = option;
  if (!['full', 'custom'].includes(option)) errors.option = 'Select how much to grant';
  const calculating = req.body['review-grant-action'] === 'calculate';
  if (option === 'custom') data['review-grant-additional-input'] = req.body['review-grant-additional-input'] ?? '';
  const calculation = errors.option ? null : getReviewGrantCalculation(data, review, { allowMissingAdditional: calculating });
  if (calculation) Object.assign(errors, calculation.errors);
  const explanationError = calculating ? null : validateReviewDecision('Grant', req.body['review-grant-explanation']).explanation;
  if (explanationError) errors.explanation = explanationError;
  if (Object.keys(errors).length) {
    delete data['review-grant-details-confirmed'];
    delete data['review-grant-preview'];
    data['review-grant-errors'] = errors;
    return res.redirect(basePath + '/expert-assessment/review-grant-details');
  }
  if (calculating) {
    delete data['review-grant-details-confirmed'];
    data['review-grant-preview'] = calculation.details;
    return res.redirect(basePath + '/expert-assessment/review-grant-details#review-grant-calculation');
  }
  data['review-grant-preview'] = calculation.details;
  data['review-grant-amount'] = calculation.details.additionalShare;
  data['review-decision-explanation'] = req.body['review-grant-explanation'].trim();
  delete data['review-grant-errors'];
  data['review-grant-details-confirmed'] = {
    version: 3,
    reference: review.ref,
    option,
    hours: data['review-grant-hours'],
    minutes: data['review-grant-minutes'],
    rate: data['review-grant-rate'],
    enteredAdditional: data['review-grant-additional-input'],
    amount: data['review-grant-amount'],
    explanation: data['review-decision-explanation']
  };
  res.redirect(basePath + '/expert-assessment/check-your-answers');
});

router.get('/expert-assessment/check-your-answers', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (review) {
    if (data['expert-decision'] === 'Grant' && !hasConfirmedReviewGrant(data, review)) {
      return res.redirect(basePath + '/expert-assessment/review-grant-details');
    }
    if (data['expert-decision'] === 'Refuse' && !hasConfirmedReviewRefusal(data, review)) {
      return res.redirect(basePath + '/expert-assessment/review-refusal-explanation');
    }
    const errors = validateReviewDecision(data['expert-decision'], data['review-decision-explanation']);
    if (Object.keys(errors).length) {
      if (data['expert-decision'] === 'Grant') {
        data['review-grant-errors'] = errors;
        return res.redirect(basePath + '/expert-assessment/review-grant-details');
      }
      if (data['expert-decision'] === 'Refuse') {
        data['review-refusal-errors'] = errors;
        return res.redirect(basePath + '/expert-assessment/review-refusal-explanation');
      }
      data['expert-assessment-errors'] = errors;
      return res.redirect(basePath + '/expert-assessment/decision');
    }
    if (data['expert-decision'] === 'Grant') {
      const calculation = getReviewGrantCalculation(data, review);
      if (Object.keys(calculation.errors).length || calculation.details.additionalShare !== data['review-grant-amount']) {
        data['review-grant-errors'] = Object.keys(calculation.errors).length ? calculation.errors : { amount: 'The calculated amount has changed. Check the grant details again' };
        return res.redirect(basePath + '/expert-assessment/review-grant-details');
      }
    }
    return res.render('v6-v6/review-check-your-answers.njk', {
      reference: review.ref,
      priorAuthorityReview: review,
      grantDetails: data['expert-decision'] === 'Grant' ? getReviewGrantCalculation(data, review).details : null
    });
  }
  const requestedAmount = req.session.data[versionKey]['expert-requested-amount'];
  const newAmount = req.session.data[versionKey]['expert-new-amount'];
  const amountDecision = req.session.data[versionKey]['expert-amount-decision'];

  let grantedAmount = null;
  if (req.session.data[versionKey]['expert-decision'] === 'Grant') {
    grantedAmount = amountDecision === 'new' ? newAmount : requestedAmount;
  }

  res.render('v6-v5/expert-assessment/check-your-answers.njk', {
    pageTitle: 'Check your answers - Prior Authority',
    reference: req.session.data[versionKey]['expert-assessment-reference'] || '',
    requestedAmount: formatCurrencyGBP(requestedAmount),
    grantedAmount: formatCurrencyGBP(grantedAmount)
  });
});

router.post('/expert-assessment/submit-assessment', function (req, res) {
  const reference = req.session.data[versionKey]['expert-assessment-reference'];
  const decision = req.session.data[versionKey]['expert-decision'];
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, reference) : null;
  if (review) {
    if (decision === 'Refuse' && !hasConfirmedReviewRefusal(data, review)) {
      return res.redirect(basePath + '/expert-assessment/review-refusal-explanation');
    }
    const errors = validateReviewDecision(decision, data['review-decision-explanation']);
    if (Object.keys(errors).length) {
      if (decision === 'Grant') {
        data['review-grant-errors'] = errors;
        return res.redirect(basePath + '/expert-assessment/review-grant-details');
      }
      if (decision === 'Refuse') {
        data['review-refusal-errors'] = errors;
        return res.redirect(basePath + '/expert-assessment/review-refusal-explanation');
      }
      data['expert-assessment-errors'] = errors;
      return res.redirect(basePath + '/expert-assessment/decision');
    }
    if (decision === 'Grant') {
      const calculation = getReviewGrantCalculation(data, review);
      if (Object.keys(calculation.errors).length || calculation.details.additionalShare !== data['review-grant-amount']) {
        delete data['review-grant-details-confirmed'];
        data['review-grant-errors'] = Object.keys(calculation.errors).length ? calculation.errors : { amount: 'The calculated amount has changed. Check the grant details again' };
        return res.redirect(basePath + '/expert-assessment/review-grant-details');
      }
      if (!hasConfirmedReviewGrant(data, review)) {
        return res.redirect(basePath + '/expert-assessment/review-grant-details');
      }
    }
  }

  if (!decision) {
    res.redirect(`${basePath}/expert-assessment/decision?reference=${reference || ''}`);
    return;
  }

  if (reference) {
    updatePriorAuthorityStatusForReference(req, reference, decision);
    removePriorAuthorityFromAssignedList(req, reference);
  }

  res.redirect(basePath + '/expert-assessment/confirmation');
});

router.get('/expert-assessment/confirmation', function (req, res) {
  const data = req.session.data[versionKey];
  const review = includePriorAuthorityReview ? findReview(data, data['expert-assessment-reference']) : null;
  if (review) {
    if (!review.decisionType) return res.redirect(basePath + '/expert-assessment/decision?reference=' + encodeURIComponent(review.ref));
    return res.render('v6-v6/review-confirmation.njk', {
      reference: review.ref,
      priorAuthorityReview: review
    });
  }
  res.render('v6-v5/expert-assessment/confirmation.njk', {
    pageTitle: 'Assessment for prior authority completed - Prior Authority',
    reference: req.session.data[versionKey]['expert-assessment-reference'] || 'CRM4-Expert-123'
  });
});


return router
}

module.exports = createRouter
