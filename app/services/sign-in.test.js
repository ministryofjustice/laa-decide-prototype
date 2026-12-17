const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createAssignmentQueue } = require('../assets/javascripts/v6-assignment-queue');

test('one branded Kit sign-in protects direct links and preserves casework on sign-out', async () => {
  const server = spawn(process.execPath, ['-e', `
    const app = require('govuk-prototype-kit/server');
    const server = app.listen(0, '127.0.0.1', () => console.log('TEST_PORT=' + server.address().port));
  `], {
    cwd: path.join(__dirname, '../..'),
    env: { ...process.env, NODE_ENV: 'production', USE_HTTPS: 'false', USE_AUTH: 'true',
      PASSWORD: 'local-test-password', PASSWORD_KEYS: '', VERSION_6_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  const cookies = new Map();
  let base;

  async function request(path, options = {}) {
    const headers = { ...options.headers };
    if (cookies.size) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    const response = await fetch(base + path, { ...options, headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value) cookies.delete(name);
      else cookies.set(name, value);
    }
    await response.clone().arrayBuffer();
    return response;
  }

  async function signIn(password, returnURL = '/') {
    return request('/manage-prototype/password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password, returnURL })
    });
  }

  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 15000);
      server.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/TEST_PORT=(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      server.stderr.on('data', chunk => { output += chunk; });
      server.once('error', error => { clearTimeout(timeout); reject(error); });
      server.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited (${code}): ${output}`)); });
    });
    base = `http://127.0.0.1:${port}`;
    const directLink = '/v6/open-applications?consolidated=true';
    const blocked = await request(directLink);
    assert.equal(blocked.status, 302);
    const signInUrl = new URL(blocked.headers.get('location'), base);
    assert.equal(signInUrl.pathname, '/manage-prototype/password');
    assert.equal(signInUrl.searchParams.get('returnURL'), directLink);
    for (const route of ['/v6-v6/open-applications', '/v6-v6/application/L-HMOR-MRS1', '/v6-v6/review-evidence/new-evidence']) {
      const protectedResponse = await request(route);
      assert.equal(protectedResponse.status, 302);
      const redirect = new URL(protectedResponse.headers.get('location'), base);
      assert.equal(redirect.pathname, '/manage-prototype/password');
      assert.equal(redirect.searchParams.get('returnURL'), route);
    }

    const page = await (await request(signInUrl.pathname + signInUrl.search)).text();
    assert.match(page, /Civil Decide: Caseworker Journey[\s\S]*Civil Decide prototype/);
    assert.match(page, /Civil Decide prototype/);
    assert.match(page, /This is a prototype used for research/);
    assert.match(page, /It is not a real service/);
    assert.equal((page.match(/type="password"/g) || []).length, 1);

    const wrong = await signIn('wrong', directLink);
    assert.match(wrong.headers.get('location'), /error=wrong-password/);
    const errorPage = await (await request(wrong.headers.get('location'))).text();
    assert.match(errorPage, /The password is not correct/);
    assert.equal((await request(directLink)).status, 302);

    const correct = await signIn('local-test-password', directLink);
    assert.equal(correct.headers.get('location'), directLink);
    assert.equal((await request(directLink)).status, 200);
    const landing = await request('/');
    assert.equal(landing.status, 200);
    const landingHtml = await landing.text();
    assert.doesNotMatch(landingHtml, /type="password"/);
    const versionFiveCard = landingHtml.match(/<h3[^>]*>Version 5<\/h3>[\s\S]*?Start version 5/);
    assert.ok(versionFiveCard, 'Version 5 card is displayed');
    assert.match(versionFiveCard[0], />UR completed<\/span>/);
    assert.match(versionFiveCard[0], />Completed<\/span>/);
    assert.doesNotMatch(versionFiveCard[0], />UR round 2<\/span>|>In progress<\/span>/);
    assert.match(versionFiveCard[0], /What you can do with this prototype/);
    assert.match(versionFiveCard[0], /add-proceedings requests/);
    assert.match(versionFiveCard[0], /Notes/);
    assert.doesNotMatch(versionFiveCard[0], /L-YU5-UY3/);
    const versionSixCard = landingHtml.match(/<h3[^>]*>Version 6<\/h3>[\s\S]*?Start version 6/);
    assert.ok(versionSixCard, 'Version 6 card is displayed');
    assert.match(versionSixCard[0], /prior authority review applications/);

    assert.match(versionSixCard[0], /href="\/v6-v6\/open-applications"/);
    assert.equal((await request('/v6-v6/password')).headers.get('location'), '/v6-v6/open-applications');
    const versionSixResponse = await request('/v6-v6/open-applications');
    assert.equal(versionSixResponse.status, 200);
    assert.equal(versionSixResponse.headers.get('cache-control'), 'no-store');
    const versionSixOpenApplications = await versionSixResponse.text();
    assert.match(versionSixOpenApplications, /<h1[^>]*>Open applications<\/h1>/);
    const applicationRows = html => [...(html.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0] || '').matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map(match => match[0]);
    const startingRows = applicationRows(versionSixOpenApplications);
    assert.ok(startingRows.length >= 25, 'Version 6 starts with at least 25 applications across the available types');
    const refreshedRows = applicationRows(await (await request('/v6-v6/open-applications')).text());
    assert.deepEqual(refreshedRows, startingRows, 'Expanding the sample does not regenerate applications on refresh');
    const reviewRow = (html, reference = 'L-HMOR-MRS1') => html.match(new RegExp('<tr\\b[^>]*>(?:(?!</tr>)[\\s\\S])*' + reference + '[\\s\\S]*?</tr>'))?.[0];
    const summaryValue = (html, label) => html.match(new RegExp('<dt[^>]*>\\s*' + label + '\\s*</dt>\\s*<dd[^>]*>([\\s\\S]*?)</dd>'))?.[1].replace(/\s+/g, ' ').trim();
    assert.match(reviewRow(versionSixOpenApplications), /Prior authority<br><strong>Review<\/strong>/);
    for (const label of ['Show filter', 'Delegated Functions', 'Matter type', 'Assign to your list', 'Initial application', 'Add proceedings', 'Prior authority']) {
      assert.ok(versionSixOpenApplications.includes(label), `Version 6 retains ${label}`);
    }
    assert.match(versionSixOpenApplications, /href="\/v6-v6\/yourlist"/);
    assert.match(versionSixOpenApplications, /fetch\('\/v6-v6\/add-application\//);
    assert.doesNotMatch(versionSixOpenApplications, /\/v6-v5\//);
    assert.match(versionSixOpenApplications, /M-MDDT-WBYS/);
    const filteredReviews = await (await request('/v6-v6/open-applications?applicationType=prior-authority-review')).text();
    assert.ok(reviewRow(filteredReviews));
    const filteredReviewRows = filteredReviews.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0];
    assert.equal((filteredReviewRows.match(/class="govuk-table__row"/g) || []).length, 4);
    const additionalReviews = [
      ['L-APAT-PAT1', 'Amira', 'Patel'],
      ['L-JWIL-WLS1', 'James', 'Wilson'],
      ['L-EBRO-BRW1', 'Ellie', 'Brown']
    ];
    const refusalBanner = html => html.match(/<div class="govuk-inset-text" id="review-refusal-banner"[^>]*>[\s\S]*?<\/div>/)?.[0];
    const refusalExcerpts = {
      'Preparation time not justified': 'little justification',
      'Volume of records not explained': 'volume of records',
      'Interview time not justified': 'interview and preparation hours',
      'Scope of assessment unclear': 'questions the psychiatrist',
      'Case complexity not explained': 'complexity of the case',
      'Cost breakdown not provided': 'estimate does not separate'
    };
    const refusalSummaries = new Set();
    const refusalCategories = new Set();
    for (const [reference, firstName, lastName] of additionalReviews) {
      assert.match(reviewRow(filteredReviews, reference), /Prior authority<br><strong>Review<\/strong>/);
      const details = await (await request('/v6-v6/application/' + reference)).text();
      assert.ok(details.includes(firstName) && details.includes(lastName));
      assert.match(details, /Refused 16 May 2026/);
      const refreshedDetails = await (await request('/v6-v6/application/' + reference)).text();
      assert.ok(summaryValue(refreshedDetails, 'Reason for review'));
      assert.notEqual(summaryValue(refreshedDetails, 'Reason for review'), summaryValue(details, 'Reason for review'));
      assert.equal(summaryValue(refreshedDetails, 'Decision being reviewed'), summaryValue(details, 'Decision being reviewed'));
      const category = refusalBanner(details)?.match(/Refusal reason: ([^<\n]+)/)?.[1].trim();
      assert.ok(Object.hasOwn(refusalExcerpts, category), 'Banner displays a known refusal category');
      assert.ok(summaryValue(details, 'Decision being reviewed').includes(refusalExcerpts[category]), 'Banner matches the original refusal explanation');
      assert.ok(refusalBanner(refreshedDetails).includes(category), 'Refusal category remains stable on refresh');
      refusalCategories.add(category);
      refusalSummaries.add(summaryValue(details, 'Decision being reviewed'));
      for (const document of ['new-evidence', 'instruction', 'court-order']) {
        assert.ok(refreshedDetails.includes('/review-evidence/' + document + '?reference=' + reference));
        const evidence = await request('/v6-v6/review-evidence/' + document + '?reference=' + reference);
        assert.equal(evidence.status, 200);
        assert.ok((await evidence.text()).includes('/application/' + reference + '#prior-authority'));
      }
    }
    assert.equal(refusalSummaries.size, additionalReviews.length);
    assert.equal(refusalCategories.size, additionalReviews.length);
    assert.equal((await request('/v6-v6/review-evidence/new-evidence?reference=not-a-review')).status, 404);
    const newReviewReference = additionalReviews[0][0];
    const newReviewDetails = await (await request('/v6-v6/application/' + newReviewReference)).text();
    const newReviewAssignment = await request('/v6-v6/add-application/' + newReviewReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await newReviewAssignment.json()).addedCount, 1);
    const newReviewDecision = await (await request('/v6-v6/expert-assessment/decision?reference=' + newReviewReference)).text();
    assert.equal(summaryValue(newReviewDecision, 'Reason for review'), summaryValue(newReviewDetails, 'Reason for review'));
    assert.equal(summaryValue(newReviewDecision, 'Decision being reviewed'), summaryValue(newReviewDetails, 'Decision being reviewed'));
    assert.doesNotMatch(filteredReviews, /M-MDDT-WBYS/);
    const typeInput = (html, type) => [...html.matchAll(/<input\b[^>]*>/g)]
      .map(match => match[0]).find(input => input.includes(`value="${type}"`));
    assert.match(typeInput(filteredReviews, 'prior-authority-review'), /checked/);
    assert.doesNotMatch(typeInput(filteredReviews, 'prior'), /checked/);
    for (const type of ['initial', 'prior', 'add-proceedings', 'increase-cost-limit', 'increase-scope-limitations']) {
      const filtered = await (await request('/v6-v6/open-applications?applicationType=' + type)).text();
      assert.equal(reviewRow(filtered), undefined, `Review is excluded from ${type}`);
      assert.ok(applicationRows(filtered).length >= 2, `Version 6 includes multiple ${type} applications`);
    }
    const combinedTypes = await (await request('/v6-v6/open-applications?applicationType=initial&applicationType=prior-authority-review')).text();
    assert.ok(reviewRow(combinedTypes));
    const unassignedReview = await request('/v6-v6/application/L-HMOR-MRS1');
    assert.equal(unassignedReview.status, 200);
    const unassignedReviewHtml = await unassignedReview.text();
    assert.match(refusalBanner(unassignedReviewHtml), /This prior authority was refused on 16 May 2026\. Refusal reason:/);
    const assignForm = unassignedReviewHtml.match(/<form id="addToListForm"[\s\S]*?<\/form>/)?.[0];
    assert.match(assignForm, /Assign to your list/);
    assert.doesNotMatch(assignForm, /govuk-button--secondary/);
    assert.doesNotMatch(unassignedReviewHtml, /Make a decision<span/);
    const blockedReviewDecision = await request('/v6-v6/expert-assessment/decision?reference=L-HMOR-MRS1');
    assert.equal(blockedReviewDecision.status, 302);
    assert.match(blockedReviewDecision.headers.get('location'), /application\/L-HMOR-MRS1#prior-authority/);
    const assignment = await request('/v6-v6/add-application/L-HMOR-MRS1?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal(assignment.status, 200);
    assert.equal((await assignment.json()).addedCount, 1);
    const versionSixList = await (await request('/v6-v6/yourlist')).text();
    assert.match(reviewRow(versionSixList), /Prior authority review/);
    assert.match(versionSixList, /href="\/v6-v6\/application\/L-HMOR-MRS1"/);
    assert.equal(reviewRow(await (await request('/v6-v6/open-applications')).text()), undefined);
    assert.equal(reviewRow(await (await request('/v6-v5/yourlist')).text()), undefined);
    assert.match(await (await request('/v6-v6/search?reference=L-HMOR-MRS1')).text(), /Prior authority review/);
    const reviewDetails = await request('/v6-v6/application/L-HMOR-MRS1');
    assert.equal(reviewDetails.status, 200);
    const reviewHtml = await reviewDetails.text();
    assert.match(refusalBanner(reviewHtml), /refused on 16 May 2026/);
    for (const label of ['Application details', 'People', 'Application history', 'Prior authority review', 'Reason for review', 'Decision being reviewed', 'Refused 16 May 2026', 'Request details', 'Expert details', 'Expert cost', 'New_evidence_report.pdf']) {
      assert.ok(reviewHtml.includes(label), `Review details show ${label}`);
    }
    assert.match(reviewHtml, /expert-assessment\/decision\?reference=L-HMOR-MRS1/);
    assert.match(reviewHtml.match(/<div id="prior-authority-status-tag-template"[\s\S]*?<\/div>/)?.[0], /In progress/);
    const priorAuthorityPanel = reviewHtml.match(/id="prior-authority"[\s\S]*?id="application-history"/)?.[0];
    assert.ok(priorAuthorityPanel.indexOf('Review details') < priorAuthorityPanel.indexOf('Request details'));
    assert.match(priorAuthorityPanel, /govuk-tag--red">\s*Refused/);
    for (const document of ['new-evidence', 'instruction', 'court-order']) {
      const evidence = await request('/v6-v6/review-evidence/' + document);
      assert.equal(evidence.status, 200);
      assert.match(await evidence.text(), /Mock document for user research/);
    }
    const reviewDecision = await request('/v6-v6/expert-assessment/decision?reference=L-HMOR-MRS1');
    assert.equal(reviewDecision.status, 200);
    const reviewDecisionHtml = await reviewDecision.text();
    assert.match(reviewDecisionHtml, /action="\/v6-v6\/expert-assessment\/decision-handler"/);
    for (const label of ['Application reference', 'L-HMOR-MRS1', 'Prior authority review details', 'What is your overall decision?']) {
      assert.ok(reviewDecisionHtml.includes(label), `Review decision shows ${label}`);
    }
    for (const [decisionLabel, detailsLabel] of [
      ['Hours requested', 'Hours requested'],
      ['Hourly rate', 'Expert fee hourly rate'],
      ['Amount claimed for this prior authority', 'Amount claimed for this prior authority']
    ]) {
      const value = summaryValue(reviewHtml, detailsLabel);
      assert.ok(value, `Application details show ${detailsLabel}`);
      assert.ok(reviewDecisionHtml.includes(`${decisionLabel}: ${value}`), `Decision matches ${detailsLabel}`);
    }
    assert.equal(summaryValue(reviewDecisionHtml, 'Status'), undefined);
    for (const label of ['Reason for review', 'Decision being reviewed']) {
      assert.ok(summaryValue(reviewDecisionHtml, label));
      assert.equal(summaryValue(reviewDecisionHtml, label), summaryValue(reviewHtml, label), `Decision page repeats ${label} from application details`);
    }
    assert.ok(reviewDecisionHtml.indexOf('Prior authority review details') < reviewDecisionHtml.indexOf('What is your overall decision?'));
    const postReview = (path, body) => request('/v6-v6/expert-assessment/' + path, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body)
    });
    const missingReviewDecision = await postReview('decision-handler', {});
    assert.equal(missingReviewDecision.headers.get('location'), '/v6-v6/expert-assessment/decision');
    const reviewDecisionErrorHtml = await (await request(missingReviewDecision.headers.get('location'))).text();
    assert.match(reviewDecisionErrorHtml, /Select grant or refuse to continue/);
    assert.equal(summaryValue(reviewDecisionErrorHtml, 'Decision being reviewed'), summaryValue(reviewDecisionHtml, 'Decision being reviewed'));
    const bypassReviewSubmission = await postReview('submit-assessment', {});
    assert.equal(bypassReviewSubmission.headers.get('location'), '/v6-v6/expert-assessment/decision');
    const missingReviewExplanation = await postReview('decision-handler', { 'expert-decision': 'Grant', 'review-decision-explanation': '   ' });
    assert.equal(missingReviewExplanation.headers.get('location'), '/v6-v6/expert-assessment/decision');
    const explanationErrorHtml = await (await request(missingReviewExplanation.headers.get('location'))).text();
    assert.match(explanationErrorHtml, /href="#review-decision-explanation">Explain your decision<\/a>/);
    assert.match(explanationErrorHtml, /<span class="govuk-visually-hidden">Error:<\/span> Explain your decision/);
    assert.match(explanationErrorHtml, /href="#review-decision-explanation"/);
    const refusalDraft = await postReview('decision-handler', {
      'expert-decision': 'Refuse', 'review-decision-explanation': 'The additional evidence does not justify the requested hours.'
    });
    assert.equal(refusalDraft.headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const refusalCheckHtml = await (await request(refusalDraft.headers.get('location'))).text();
    assert.equal(summaryValue(refusalCheckHtml, 'Decision'), 'Refuse');
    assert.match(refusalCheckHtml, /The additional evidence does not justify the requested hours/);
    const editReviewHtml = await (await request('/v6-v6/expert-assessment/decision?reference=L-HMOR-MRS1')).text();
    assert.match(editReviewHtml, /value="Refuse" checked/);
    assert.match(editReviewHtml, /The additional evidence does not justify the requested hours/);
    const acceptedReview = await postReview('decision-handler', {
      'expert-decision': 'Grant', 'review-decision-explanation': 'The additional evidence justifies the requested expert report.'
    });
    assert.equal(acceptedReview.headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    assert.equal((await request('/v6-v6/expert-assessment/amount')).status, 302);
    const reviewCheckAnswers = await request('/v6-v6/expert-assessment/check-your-answers');
    assert.equal(reviewCheckAnswers.status, 200);
    const reviewCheckHtml = await reviewCheckAnswers.text();
    assert.equal(summaryValue(reviewCheckHtml, 'Decision'), 'Grant');
    assert.equal(summaryValue(reviewCheckHtml, 'Decision reason'), 'The additional evidence justifies the requested expert report.');
    assert.equal(summaryValue(reviewCheckHtml, 'Decision being reviewed'), summaryValue(reviewDecisionHtml, 'Decision being reviewed'));
    assert.match(reviewCheckHtml, /Change/);
    assert.match(reviewCheckHtml, /Submit decision/);
    const reviewSubmitted = await postReview('submit-assessment', {});
    assert.equal(reviewSubmitted.status, 302);
    assert.equal(reviewSubmitted.headers.get('location'), '/v6-v6/expert-assessment/confirmation');
    const reviewConfirmation = await request(reviewSubmitted.headers.get('location'));
    assert.equal(reviewConfirmation.status, 200);
    const reviewConfirmationHtml = await reviewConfirmation.text();
    assert.match(reviewConfirmationHtml, /Assessment complete/);
    assert.match(reviewConfirmationHtml, /View your list/);
    assert.match(reviewConfirmationHtml, /href="\/v6-v6\/application\/L-HMOR-MRS1#application-history">Add internal note/);
    const completedReviewHtml = await (await request('/v6-v6/application/L-HMOR-MRS1')).text();
    assert.equal(refusalBanner(completedReviewHtml), undefined);
    assert.equal(summaryValue(completedReviewHtml, 'Decision being reviewed'), summaryValue(reviewHtml, 'Decision being reviewed'));
    assert.match(completedReviewHtml.match(/<div id="prior-authority-status-tag-template"[\s\S]*?<\/div>/)?.[0], /Granted/);
    assert.match(completedReviewHtml, /The additional evidence justifies the requested expert report/);
    assert.match(completedReviewHtml.match(/id="prior-authority"[\s\S]*?id="application-history"/)?.[0], /govuk-tag--red">\s*Refused/);
    assert.equal(reviewRow(await (await request('/v6-v6/yourlist')).text()), undefined);
    assert.equal(reviewRow(await (await request('/v6-v6/open-applications')).text()), undefined);
    assert.match(await (await request('/v6-v6/search?reference=L-HMOR-MRS1')).text(), /Prior authority review[\s\S]*?Granted/);
    assert.equal(reviewRow(await (await request('/v6-v5/open-applications')).text()), undefined);

    const refilledReviews = await (await request('/v6-v6/open-applications?applicationType=prior-authority-review')).text();
    const refilledRows = applicationRows(refilledReviews);
    assert.equal(refilledRows.length, 3, 'Three unassigned reviews remain available after assignment and completion');
    const fixedReferences = ['L-HMOR-MRS1', ...additionalReviews.map(([reference]) => reference)];
    const replacementRow = refilledRows.find(row => fixedReferences.every(reference => !row.includes(reference)));
    assert.ok(replacementRow, 'A replacement review has a new reference');
    const replacementReference = replacementRow.match(/href="\/v6-v6\/application\/([^"?]+)"/)?.[1];
    assert.ok(replacementReference);
    const replacementDetails = await (await request('/v6-v6/application/' + replacementReference)).text();
    assert.match(replacementDetails, /Refused 16 May 2026/);
    const replacementEvidence = await request('/v6-v6/review-evidence/new-evidence?reference=' + replacementReference);
    assert.equal(replacementEvidence.status, 200);
    assert.ok((await replacementEvidence.text()).includes('/application/' + replacementReference + '#prior-authority'));
    const replacementAssignment = await request('/v6-v6/add-application/' + replacementReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await replacementAssignment.json()).addedCount, 1);
    const replacementDecision = await (await request('/v6-v6/expert-assessment/decision?reference=' + replacementReference)).text();
    assert.equal(summaryValue(replacementDecision, 'Reason for review'), summaryValue(replacementDetails, 'Reason for review'));
    await postReview('decision-handler', {
      'expert-decision': 'Refuse', 'review-decision-explanation': 'The replacement review does not justify the requested hours.'
    });
    const replacementCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.equal(summaryValue(replacementCheck, 'Reason for review'), summaryValue(replacementDetails, 'Reason for review'));
    const replacementSubmitted = await postReview('submit-assessment', {});
    assert.equal(replacementSubmitted.headers.get('location'), '/v6-v6/expert-assessment/confirmation');
    const nextReviews = await (await request('/v6-v6/open-applications?applicationType=prior-authority-review')).text();
    assert.equal(applicationRows(nextReviews).length, 3);
    assert.equal(reviewRow(nextReviews, replacementReference), undefined);
    assert.match(await (await request('/v6-v6/application/' + replacementReference)).text(), /The replacement review does not justify the requested hours/);
    assert.match(await (await request('/v6-v6/search?reference=L-HMOR-MRS1')).text(), /Prior authority review[\s\S]*?Granted/);

    const grantedReviewCookies = new Map(cookies);
    cookies.clear();
    await signIn('local-test-password');
    assert.equal((await request('/v6-v6/open-applications')).status, 200);
    await request('/v6-v6/add-application/L-HMOR-MRS1?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    await request('/v6-v6/expert-assessment/decision?reference=L-HMOR-MRS1');
    const refusedReview = await postReview('decision-handler', {
      'expert-decision': 'Refuse', 'review-decision-explanation': 'The new evidence does not justify the requested preparation time.'
    });
    assert.equal(refusedReview.headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    await postReview('submit-assessment', {});
    const refusedReviewHtml = await (await request('/v6-v6/application/L-HMOR-MRS1')).text();
    assert.equal(refusalBanner(refusedReviewHtml), undefined);
    assert.ok(summaryValue(refusedReviewHtml, 'Decision being reviewed'));
    assert.match(refusedReviewHtml, /The new evidence does not justify the requested preparation time/);
    assert.match(refusedReviewHtml, /Prior authority review refused/);
    assert.match(refusedReviewHtml.match(/<div id="prior-authority-status-tag-template"[\s\S]*?<\/div>/)?.[0], /Refused/);
    const savedNote = await request('/v6-v6/application/L-HMOR-MRS1/add-note', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ historyNote: 'Internal review follow-up note.' })
    });
    assert.match(savedNote.headers.get('location'), /#application-history$/);
    assert.match(await (await request(savedNote.headers.get('location'))).text(), /Internal review follow-up note/);
    const versionSixSignOut = await request('/v6-v6/sign-out');
    assert.equal(versionSixSignOut.headers.get('location'), '/manage-prototype/password?returnURL=%2F');
    assert.match((await request('/v6-v6/open-applications')).headers.get('location'), /\/manage-prototype\/password/);
    await signIn('local-test-password');
    assert.equal((await request('/v6-v6/open-applications')).status, 200);
    const retainedReview = await (await request('/v6-v6/application/L-HMOR-MRS1')).text();
    assert.match(retainedReview, /The new evidence does not justify the requested preparation time/);
    assert.match(retainedReview, /Internal review follow-up note/);
    cookies.clear();
    for (const [name, value] of grantedReviewCookies) cookies.set(name, value);

    for (const asset of ['kit.js', 'auto-store-data.js']) {
      const response = await request(`/extension-assets/govuk-prototype-kit/lib/assets/javascripts/${asset}`);
      assert.equal(response.status, 200, asset);
      assert.match(response.headers.get('content-type'), /javascript/);
    }

    async function checkEvidenceLinks(path, expectedLinks) {
      const response = await request(path);
      assert.equal(response.status, 200, path);
      const html = await response.text();
      for (const href of expectedLinks) {
        const links = [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].map(match => match[0]);
        const link = links.find(candidate => candidate.includes(`href="${href}"`));
        assert.ok(link, `Missing evidence link ${href} on ${path}`);
        assert.match(link, /target="_blank"/);
        assert.match(link, /rel="noopener noreferrer"/);
        assert.match(link, /opens in a new tab/);
        assert.doesNotMatch(link, /\bexample\b/i);
        const document = await request(href);
        assert.equal(document.status, 200, href);
      }
    }

    for (const version of ['v6', 'v6-v2', 'v6-v3', 'v6-v4', 'v6-v5']) {
      const details = await (await request(`/${version}/application/L-12Z-13P`)).text();
      assert.match(details, /src="\/extension-assets\/govuk-prototype-kit\/lib\/assets\/javascripts\/kit\.js"/);
      for (const tab of ['application-details', 'people', 'prior-authority', 'application-history']) {
        assert.ok(details.includes(`href="#${tab}"`), `${version}: link to ${tab}`);
        assert.ok(details.includes(`id="${tab}"`), `${version}: panel ${tab}`);
      }
      const parental = version === 'v6-v4' ? 'v6-v4' : 'v6-v3';
      await checkEvidenceLinks(`/${version}/application/L-12Z-13P`, [
        '/public/downloads/merits-report.pdf',
        `/public/downloads/${parental}/parental_responsibility.pdf`
      ]);
      const expertAmount = await (await request(`/${version}/expert-assessment/amount`)).text();
      assert.match(expertAmount, /src="\/extension-assets\/govuk-prototype-kit\/lib\/assets\/javascripts\/kit\.js"/);
      assert.doesNotMatch(expertAmount, /src="\/plugin-assets\/govuk-prototype-kit\/lib\/assets\/javascripts\/kit\.js"/);
      assert.match(expertAmount, /data-aria-controls="conditional-expert-amount-decision-2"/);
    }
    await checkEvidenceLinks('/v6-v3/application/L-12Z-13P?isRedetermination=true&redeterminationIndex=0', [
      '/public/downloads/v6-v3/court_order.pdf',
      '/public/downloads/v6-v3/parental_responsibility.pdf'
    ]);
    await checkEvidenceLinks('/v6-v5/application/M-MDDT-WBYS?isRedetermination=true&redeterminationIndex=0', [
      '/v6-v5/testing-scenario/statement',
      '/v6-v5/testing-scenario/merits',
      '/v6-v5/testing-scenario/certificate'
    ]);

    await checkEvidenceLinks('/v6-v5/application/L-YU5-UY3?isRedetermination=true&redeterminationIndex=0', [
      '/public/downloads/ProceedingEvidence.pdf',
      '/public/downloads/LouiseInitialEvidence.pdf'
    ]);
    const louiseDocument = await request('/public/downloads/ProceedingEvidence.pdf');
    assert.match(louiseDocument.headers.get('content-type'), /application\/pdf/);
    assert.equal(Buffer.from(await louiseDocument.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

    const stakeholderOpen = '/v6/open-applications?consolidated=true';
    const stakeholderCase = '/v6/proceedings/application/M-MDDT-WBYS';
    const stakeholderDecision = `${stakeholderCase}/redeterminations`;
    const stakeholderHtml = await (await request(stakeholderOpen)).text();
    assert.match(stakeholderHtml, /M-MDDT-WBYS/);
    assert.match(stakeholderHtml, /Add proceedings/);
    assert.match(stakeholderHtml, /<strong>Add proceedings<\/strong>/);
    assert.match(stakeholderHtml, /data-is-redetermination="true"/);
    const filteredProceedings = await (await request(`${stakeholderOpen}&applicationType=proceedings`)).text();
    assert.match(filteredProceedings, /M-MDDT-WBYS/);
    assert.doesNotMatch(filteredProceedings, /data-is-prior-authority="true"/);
    await checkEvidenceLinks(`${stakeholderCase}?isRedetermination=true`, [
      '/v6/proceedings/testing-scenario/statement',
      '/v6/proceedings/testing-scenario/merits',
      '/v6/proceedings/testing-scenario/certificate'
    ]);
    assert.match((await request(`${stakeholderDecision}/decision`)).headers.get('location'), /isRedetermination=true/);
    const assignedStakeholder = await request('/v6/proceedings/add-application/M-MDDT-WBYS?isRedetermination=true', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal(assignedStakeholder.status, 200);
    assert.equal((await assignedStakeholder.json()).success, true);
    assert.doesNotMatch(await (await request(stakeholderOpen)).text(), /M-MDDT-WBYS/);
    const stakeholderList = await (await request('/v6/yourlist')).text();
    assert.match(stakeholderList, /\/v6\/proceedings\/application\/M-MDDT-WBYS/);
    assert.match(stakeholderList, /<strong>Add proceedings<\/strong>/);
    assert.match(await (await request('/v6-v5/open-applications')).text(), /M-MDDT-WBYS/);
    const assignedDetails = await (await request(`${stakeholderCase}?isRedetermination=true`)).text();
    assert.match(assignedDetails, /\/v6\/proceedings\/application\/M-MDDT-WBYS\/redeterminations\/decision/);
    const stakeholderDecisionPage = await request(`${stakeholderDecision}/decision`);
    assert.equal(stakeholderDecisionPage.status, 200);
    const decisionHtml = await stakeholderDecisionPage.text();
    assert.match(decisionHtml, /Emergency protection order - extend/);
    assert.match(decisionHtml, /action="\/v6\/proceedings\/application\/M-MDDT-WBYS\/redeterminations\/decision"/);
    assert.match(decisionHtml, /href="\/v6\/yourlist"/);
    const invalidStakeholder = await request(`${stakeholderDecision}/decision`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'another-date',
        'certificate-grant-date-0-day': '31', 'certificate-grant-date-0-month': '2', 'certificate-grant-date-0-year': '2026',
        'decision-1': 'refuse', 'explanation-1': '' })
    });
    assert.equal(invalidStakeholder.headers.get('location'), `${stakeholderDecision}/decision`);
    const stakeholderErrors = await (await request(`${stakeholderDecision}/decision`)).text();
    assert.match(stakeholderErrors, /Enter a real date/);
    assert.match(stakeholderErrors, /Explain your decision/);
    const validStakeholder = await request(`${stakeholderDecision}/decision`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date',
        'decision-1': 'refuse', 'explanation-1': 'The evidence does not support this request.' })
    });
    assert.equal(validStakeholder.headers.get('location'), `${stakeholderDecision}/check-answers`);
    assert.equal((await request(`${stakeholderDecision}/check-answers`)).status, 200);
    assert.equal((await request(`${stakeholderDecision}/check-answers`, { method: 'POST' })).headers.get('location'), `${stakeholderDecision}/confirmation`);
    assert.match(await (await request(`${stakeholderDecision}/confirmation`)).text(), /Assessment complete/);
    assert.doesNotMatch(await (await request('/v6/yourlist')).text(), /M-MDDT-WBYS/);
    const completedStakeholder = await (await request(`${stakeholderCase}?isRedetermination=true`)).text();
    assert.match(completedStakeholder, /Granted/);
    assert.match(completedStakeholder, /Refused/);
    const note = await request(`${stakeholderCase}/add-note`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ historyNote: 'Stakeholder assessment note' })
    });
    assert.match(note.headers.get('location'), /isRedetermination=true#application-history/);
    assert.match(await (await request(`${stakeholderCase}?isRedetermination=true`)).text(), /Stakeholder assessment note/);
    assert.doesNotMatch(await (await request('/v6-v5/application/M-MDDT-WBYS?isRedetermination=true')).text(), /Stakeholder assessment note/);
    assert.match(await (await request('/v6-v5/open-applications')).text(), /M-MDDT-WBYS/);
    const stakeholderSearch = await (await request('/v6/search?reference=M-MDDT-WBYS')).text();
    assert.match(stakeholderSearch, /\/v6\/proceedings\/application\/M-MDDT-WBYS/);
    assert.match(stakeholderSearch, />Completed<\/strong>/);

    const stakeholderChange = '/v6/proceedings/application/L-VXQO-YZBU/redeterminations';
    assert.equal((await request('/v6/proceedings/add-application/L-VXQO-YZBU?isRedetermination=true', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    })).status, 200);
    assert.equal((await request(`${stakeholderChange}/proceeding/0/start-edit`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date' })
    })).headers.get('location'), `${stakeholderChange}/proceeding/0/edit`);
    const stakeholderEdit = await request(`${stakeholderChange}/proceeding/0/edit`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ proceedingName: 'Child assessment order', clientRole: 'Applicant', changeExplanation: 'Correcting the proceeding' })
    });
    assert.equal(stakeholderEdit.headers.get('location'), `${stakeholderChange}/decision`);
    assert.match(await (await request(`${stakeholderChange}/decision`)).text(), /Child assessment order/);
    assert.equal((await request(`${stakeholderChange}/decision`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date' })
    })).headers.get('location'), `${stakeholderChange}/check-answers`);
    assert.match(await (await request(`${stakeholderChange}/check-answers`)).text(), /Child assessment order/);
    assert.equal((await request(`${stakeholderChange}/check-answers`, { method: 'POST' })).headers.get('location'), `${stakeholderChange}/confirmation`);
    assert.match(await (await request('/v6-v5/open-applications')).text(), /L-VXQO-YZBU/);

    for (const suffix of ['', '?isRedetermination=true&redeterminationIndex=0', '?isRedetermination=true&redeterminationIndex=1']) {
      const html = await (await request(`/v6-v5/application/L-YU5-UY3${suffix}`)).text();
      assert.doesNotMatch(html, /not supplied/i);
      assert.match(html, /£25,000/);
      for (const value of ['15 May 2011', 'Bevan Family Law', 'BF123A', 'Manchester City Council', '01632 960456']) {
        assert.ok(html.includes(value), `Louise’s People tab should display ${value}`);
      }
      const careOrder = html.match(/>Care order<\/h2>[\s\S]*?<\/dl>/);
      assert.ok(careOrder, 'Louise’s care order details are displayed');
      assert.match(careOrder[0], /Client role<\/dt>\s*<dd[^>]*>Child subject of proceedings<\/dd>/);
      assert.match(careOrder[0], /Delegated functions<\/dt>[\s\S]*?Not used/);
      assert.match(careOrder[0], /Substantive level of service<\/dt>[\s\S]*?Full representation/);
      assert.match(careOrder[0], /Substantive scope limitations<\/dt>[\s\S]*?Final hearing/);
      assert.doesNotMatch(careOrder[0], /Not supplied/);
    }
    const louiseHistory = await request('/v6-v5/application/L-YU5-UY3/history');
    assert.equal(louiseHistory.status, 200);
    assert.doesNotMatch(await louiseHistory.text(), /not supplied/i);

    const louise = '/v6-v5/application/L-YU5-UY3/redeterminations';
    const versionOpen = '/v6-v5/open-applications';
    assert.match(await (await request(versionOpen)).text(), /L-YU5-UY3/);
    assert.equal((await request('/v6-v5/add-application/L-YU5-UY3?isRedetermination=true&redeterminationIndex=0')).status, 302);
    assert.doesNotMatch(await (await request(versionOpen)).text(), /L-YU5-UY3/);
    const decisionPage = await request(`${louise}/decision`);
    assert.equal(decisionPage.status, 200);
    assert.match(await decisionPage.text(), /Contact with a child in care/);
    const invalidDecision = await request(`${louise}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        'decision-0': 'grant', 'certificate-grant-date-type-0': 'another-date',
        'certificate-grant-date-0-day': '31', 'certificate-grant-date-0-month': '2', 'certificate-grant-date-0-year': '2026',
        'decision-1': 'refuse', 'explanation-1': ''
      })
    });
    assert.equal(invalidDecision.headers.get('location'), `${louise}/decision`);
    const errorsPage = await (await request(`${louise}/decision`)).text();
    assert.match(errorsPage, /Enter a real date/);
    assert.match(errorsPage, /Explain your decision/);
    assert.match(errorsPage, /name="certificate-grant-date-0-day"[^>]*value="31"/);
    const decision = await request(`${louise}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date',
        'decision-1': 'grant', 'certificate-grant-date-type-1': 'current-date'
      })
    });
    assert.equal(decision.headers.get('location'), `${louise}/check-answers`);
    const checkedDecisions = await (await request(`${louise}/check-answers`)).text();
    assert.match(checkedDecisions, /Contact with a child in care/);
    assert.match(checkedDecisions, /Secure accommodation order/);
    const editDecisions = await (await request(`${louise}/decision`)).text();
    assert.match(editDecisions, /name="decision-0"[^>]*value="grant"[^>]*checked/);
    assert.match(editDecisions, /name="decision-1"[^>]*value="grant"[^>]*checked/);
    assert.equal((await request(`${louise}/check-answers`, { method: 'POST' })).headers.get('location'), `${louise}/confirmation`);
    const confirmation = await request(`${louise}/confirmation`);
    assert.equal(confirmation.status, 200);
    assert.match(await confirmation.text(), /Assessment complete/);
    const reopened = await (await request(versionOpen)).text();
    assert.match(reopened, /L-YU5-UY3/);
    assert.equal((await request('/v6-v5/add-application/L-YU5-UY3?isRedetermination=true&redeterminationIndex=0')).status, 302);
    const repeatedDecision = await request(`${louise}/decision`);
    assert.equal(repeatedDecision.status, 200);
    const repeatedPage = await repeatedDecision.text();
    assert.match(repeatedPage, /Contact with a child in care/);
    assert.match(repeatedPage, /Secure accommodation order/);
    assert.doesNotMatch(repeatedPage, /value="grant"\s+checked/);
    const secondDecision = await request(`${louise}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date',
        'decision-1': 'grant', 'certificate-grant-date-type-1': 'current-date'
      })
    });
    assert.equal(secondDecision.headers.get('location'), `${louise}/check-answers`);
    assert.equal((await request(`${louise}/check-answers`, { method: 'POST' })).headers.get('location'), `${louise}/confirmation`);
    assert.equal((await request(`${louise}/confirmation`)).status, 200);
    assert.match(await (await request(versionOpen)).text(), /L-YU5-UY3/);

    const changeCase = '/v6-v5/application/L-VXQO-YZBU/redeterminations';
    assert.equal((await request('/v6-v5/add-application/L-VXQO-YZBU?isRedetermination=true&redeterminationIndex=0')).status, 302);
    assert.equal((await request(`${changeCase}/proceeding/0/start-edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'current-date' })
    })).headers.get('location'), `${changeCase}/proceeding/0/edit`);
    const invalidEdit = await request(`${changeCase}/proceeding/0/edit`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams()
    });
    assert.match(await invalidEdit.text(), /Enter the proceeding/);
    const savedEdit = await request(`${changeCase}/proceeding/0/edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ proceedingName: 'Child assessment order', clientRole: 'Applicant', changeExplanation: 'Correcting the proceeding' })
    });
    assert.equal(savedEdit.headers.get('location'), `${changeCase}/decision`);
    assert.match(await (await request(`${changeCase}/decision`)).text(), /Child assessment order/);
    assert.equal((await request(`${changeCase}/decision`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'decision-0': 'grant', 'certificate-grant-date-type-0': 'another-date',
        'certificate-grant-date-0-day': '12', 'certificate-grant-date-0-month': '6', 'certificate-grant-date-0-year': '2026' })
    })).headers.get('location'), `${changeCase}/check-answers`);
    const changedAnswers = await (await request(`${changeCase}/check-answers`)).text();
    assert.match(changedAnswers, /Child assessment order/);
    assert.match(changedAnswers, /12 June 2026/);
    assert.equal((await request(`${changeCase}/check-answers`, { method: 'POST' })).headers.get('location'), `${changeCase}/confirmation`);
    assert.match(await (await request(`${changeCase}/confirmation`)).text(), /Assessment complete/);

    const openHtml = await (await request('/v6/open-applications')).text();
    assert.match(openHtml, /v6-assignment-queue\.js[\s\S]*v6-open-assignments\.js/);
    for (const script of ['v6-assignment-queue.js', 'v6-open-assignments.js']) {
      assert.equal((await request(`/public/javascripts/${script}`)).status, 200);
    }
    const openReferences = [...openHtml.matchAll(/data-ref="([^"]+)" data-is-prior-authority="false" data-is-redetermination="false"/g)]
      .map(match => match[1]).filter(ref => ref !== 'V-KL6-429').slice(0, 2);
    assert.equal(openReferences.length, 2);
    const assignmentQueue = createAssignmentQueue(({ reference, proceedings }) =>
      request(proceedings
        ? `/v6/proceedings/add-application/${reference}?isRedetermination=true`
        : `/v6/add-application/${reference}?isPriorAuthority=false`, {
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      })
    );
    const assignmentResponses = await Promise.all([
      assignmentQueue.enqueue({ reference: openReferences[0] }),
      assignmentQueue.enqueue({ reference: 'Y-HCMT-YBYZ', proceedings: true }),
      assignmentQueue.enqueue({ reference: openReferences[1] })
    ]);
    await assignmentQueue.whenIdle();
    for (const response of assignmentResponses) assert.equal(response.status, 200);
    const mixedList = await (await request('/v6/yourlist')).text();
    for (const reference of [...openReferences, 'Y-HCMT-YBYZ']) assert.ok(mixedList.includes(reference));

    const assigned = await request('/v6/assigned-to-others/assign', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ caseworker: 'Darren Horne', reference: 'V-KL6-429', isPriorAuthority: 'false' })
    });
    assert.equal(assigned.status, 302);
    assert.match(await (await request('/v6/your-list')).text(), /V-KL6-429/);

    const signOut = await request('/v6/sign-out');
    assert.equal(signOut.headers.get('location'), '/manage-prototype/password?returnURL=%2F');
    assert.equal(cookies.has('authentication'), false);
    assert.equal((await request('/v6/your-list')).status, 302);
    assert.match(await (await request(signOut.headers.get('location'))).text(), /Civil Decide prototype/);
    assert.equal((await signIn('local-test-password')).headers.get('location'), '/');
    assert.match(await (await request('/v6/your-list')).text(), /V-KL6-429/);

    let list = await (await request('/v6/yourlist')).text();
    for (const reference of [...openReferences, 'V-KL6-429']) assert.ok(list.includes(reference));

    await request('/v6/decision-start?ref=V-KL6-429');
    assert.equal((await request('/v6/decision-check', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'overall-decision': 'grant' })
    })).headers.get('location'), '/v6/grant-certificate-date');
    assert.equal((await request('/v6/grant-date-submit', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'cert-date-type': 'today' })
    })).headers.get('location'), '/v6/check-answers');
    assert.equal((await request('/v6/check-answers-submit', { method: 'POST' })).headers.get('location'), '/v6/confirmation-screen');
    const consolidatedConfirmation = await (await request('/v6/confirmation-screen')).text();
    assert.match(consolidatedConfirmation, /Assessment complete/);
    assert.match(consolidatedConfirmation, /href="\/v6\/yourlist"/);
    list = await (await request('/v6/yourlist')).text();
    for (const reference of openReferences) assert.ok(list.includes(reference), `${reference} remains in your list`);
    assert.ok(!list.includes('V-KL6-429'));
    const decided = await (await request('/v6/application/V-KL6-429')).text();
    assert.match(decided, /Granted/);

    async function postForm(url, fields) {
      return request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields)
      });
    }

    await request('/v6/expert-assessment/decision?reference=E-XPT-001');
    await postForm('/v6/expert-assessment/decision-handler', { 'expert-decision': 'Grant' });
    const differentCaseDecision = await (await request('/v6/expert-assessment/decision?reference=A-APP-002')).text();
    assert.doesNotMatch(differentCaseDecision, /name="expert-decision"[^>]*checked/);

    for (const [reference, apportioned] of [['E-XPT-001', false], ['A-APP-002', true]]) {
      for (let run = 0; run < 2; run++) {
        let open = await (await request('/v6/open-applications')).text();
        assert.match(open, new RegExp(`data-ref="${reference}" data-is-prior-authority="true"`));
        const detail = await (await request(`/v6/application/${reference}?isPriorAuthority=true`)).text();
        assert.match(detail, new RegExp(`Apportioned</dt>\\s*<dd[^>]*>${apportioned ? 'Yes' : 'No'}</dd>`));
        if (apportioned) assert.match(detail, /Amount claimed for this prior authority[\s\S]*?3024\.00/);
        assert.equal((await request(`/v6/add-application/${reference}?isPriorAuthority=true`)).status, 302);
        open = await (await request('/v6/open-applications')).text();
        assert.doesNotMatch(open, new RegExp(`data-ref="${reference}"`));
        assert.match(await (await request('/v6/yourlist')).text(), new RegExp(reference));
        const freshDecision = await request(`/v6/expert-assessment/decision?reference=${reference}`);
        assert.equal(freshDecision.status, 200);
        assert.doesNotMatch(await freshDecision.text(), /name="expert-decision"[^>]*checked/);
        if (run === 0) {
          assert.equal((await postForm('/v6/expert-assessment/decision-handler', { 'expert-decision': 'Grant' })).headers.get('location'), '/v6/expert-assessment/amount');
          const amount = await (await request('/v6/expert-assessment/amount')).text();
          for (const [field, value] of [['name', 'Dr Morley Calzoni'], ['type', 'Psychiatrist'], ['location', 'SW1A 1AA']]) {
            assert.ok(amount.includes(`name="expert-new-${field}" value="${value}" readonly`), `${field} is prefilled and read-only`);
          }
          for (const [field, value] of [['rate', '100.80'], ['hours', '60'], ['minutes', '00'], ['total-amount', '6048.00']]) {
            const input = amount.match(new RegExp(`<input[^>]*name="expert-new-${field}"[^>]*>`));
            assert.ok(input, `${field} input exists`);
            assert.ok(input[0].includes(`value="${value}"`), `${field} is prefilled with ${value}`);
            assert.doesNotMatch(input[0], /readonly|disabled/, `${field} is editable`);
          }
          assert.doesNotMatch(amount, /<input[^>]*id="expert-new-total-amount"[^>]*readonly/);
          const returningDecision = await (await request('/v6/expert-assessment/decision')).text();
          assert.match(returningDecision, /name="expert-decision"[^>]*value="Grant"[^>]*checked/);
          assert.match(amount, new RegExp(`Apportioned</dt><dd[^>]*>${apportioned ? 'Yes' : 'No'}</dd>`));
          assert.equal((await postForm('/v6/expert-assessment/amount-handler', {
            'expert-amount-decision': 'new', 'expert-justification': ''
          })).headers.get('location'), '/v6/expert-assessment/amount');
          const validation = await (await request('/v6/expert-assessment/amount')).text();
          assert.match(validation, /Enter justification/);
          assert.match(validation, /value="new"[\s\S]*?checked/);
          assert.equal((await postForm('/v6/expert-assessment/amount-handler', {
            'expert-amount-decision': 'new', 'expert-justification': 'Appropriate',
            'expert-new-rate': '100', 'expert-new-hours': '2', 'expert-new-minutes': '30',
            'expert-new-name': 'Changed name', 'expert-new-type': 'Changed type', 'expert-new-location': 'Changed postcode',
            'expert-new-total-amount': '',
            'expert-new-apportioned-amount': apportioned ? '125.00' : ''
          })).headers.get('location'), '/v6/expert-assessment/check-your-answers');
          const checkAnswers = await (await request('/v6/expert-assessment/check-your-answers')).text();
          assert.match(checkAnswers, /250\.00/);
          assert.match(checkAnswers, /Dr Morley Calzoni/);
          assert.doesNotMatch(checkAnswers, /Changed name|Changed type|Changed postcode|99999/);
          if (apportioned) assert.match(checkAnswers, /Amount for this prior authority[\s\S]*?£125\.00/);
          else assert.doesNotMatch(checkAnswers, /Amount for this prior authority/);
          for (const invalidTotal of ['not money', '-1', '£', 'Infinity']) {
            assert.equal((await postForm('/v6/expert-assessment/amount-handler', {
              'expert-amount-decision': 'new', 'expert-justification': 'Appropriate',
              'expert-new-rate': '100', 'expert-new-hours': '2', 'expert-new-minutes': '30',
              'expert-new-total-amount': invalidTotal
            })).headers.get('location'), '/v6/expert-assessment/amount');
            assert.match(await (await request('/v6/expert-assessment/amount')).text(), /Enter a valid total amount of 0 or more/);
          }
          for (const total of ['0', '£225.00']) {
            assert.equal((await postForm('/v6/expert-assessment/amount-handler', {
              'expert-amount-decision': 'new', 'expert-justification': 'Appropriate',
              'expert-new-rate': '100', 'expert-new-hours': '2', 'expert-new-minutes': '30',
              'expert-new-total-amount': total,
              'expert-new-apportioned-amount': apportioned ? '125.00' : ''
            })).headers.get('location'), '/v6/expert-assessment/check-your-answers');
            const overridden = await (await request('/v6/expert-assessment/check-your-answers')).text();
            assert.match(overridden, total === '0' ? /£0\.00/ : /£225\.00/);
            const editAmount = await (await request('/v6/expert-assessment/amount')).text();
            for (const [field, value] of [['rate', '100'], ['hours', '2'], ['minutes', '30'], ['total-amount', total === '0' ? '0.00' : '225.00']]) {
              assert.match(editAmount, new RegExp(`name="expert-new-${field}"[^>]*value="${value.replace('.', '\\.')}"`));
            }
          }
          const followedSubmission = await fetch(base + '/v6/expert-assessment/amount-handler', {
            method: 'POST',
            headers: { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
            body: new URLSearchParams({
              'expert-amount-decision': 'new', 'expert-justification': 'Appropriate',
              'expert-new-rate': '100', 'expert-new-hours': '2', 'expert-new-minutes': '30',
              'expert-new-total-amount': '225.00',
              'expert-new-apportioned-amount': apportioned ? '125.00' : ''
            })
          });
          assert.equal(new URL(followedSubmission.url).pathname, '/v6/expert-assessment/check-your-answers');
          assert.match(await followedSubmission.text(), /£225\.00/);
        } else {
          assert.equal((await postForm('/v6/expert-assessment/decision-handler', { 'expert-decision': 'Refuse' })).headers.get('location'), '/v6/expert-assessment/refuse-justification');
          assert.equal((await postForm('/v6/expert-assessment/refuse-justification-handler', {
            'expert-refuse-justification': 'Not appropriate'
          })).headers.get('location'), '/v6/expert-assessment/check-your-answers');
        }
        assert.equal((await request('/v6/expert-assessment/submit-assessment', { method: 'POST' })).headers.get('location'), '/v6/expert-assessment/confirmation');
        assert.match(await (await request('/v6/expert-assessment/confirmation')).text(), new RegExp(reference));
        const completedDetails = await (await request(`/v6/application/${reference}?isPriorAuthority=true`)).text();
        assert.match(completedDetails, run === 0 ? /Granted/ : /Refused/);
        if (run === 0 && apportioned) {
          const history = await (await request(`/v6/application/${reference}/history`)).text();
          assert.match(history, /125\.00/);
        } else if (run === 0) {
          assert.match(await (await request(`/v6/application/${reference}/history`)).text(), /225\.00/);
        }
        assert.doesNotMatch(await (await request('/v6/yourlist')).text(), new RegExp(reference));
      }
      const restored = await (await request('/v6/open-applications')).text();
      assert.match(restored, new RegExp(`data-ref="${reference}" data-is-prior-authority="true"`));
    }
    list = await (await request('/v6/yourlist')).text();
    for (const reference of openReferences) assert.ok(list.includes(reference), `${reference} remains assigned`);

    for (const version of ['v6', 'v6-v2', 'v6-v3', 'v6-v4', 'v6-v5']) {
      assert.equal((await request(`/${version}/index`)).headers.get('location'), '/');
      assert.equal((await request(`/${version}/password-submit`)).headers.get('location'), '/');
      const versionSignOut = await request(`/${version}/sign-out`);
      assert.equal(versionSignOut.headers.get('location'), '/manage-prototype/password?returnURL=%2F');
      assert.equal((await request('/')).status, 302);
      assert.equal((await signIn('local-test-password')).headers.get('location'), '/');
    }

    const unsafe = await signIn('local-test-password', '//example.com');
    assert.equal(unsafe.headers.get('location'), '/');
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  }
});

test('local sign-out accepts the configured development password', async () => {
  const server = spawn(process.execPath, ['-e', `
    const app = require('govuk-prototype-kit/server');
    const server = app.listen(0, '127.0.0.1', () => console.log('TEST_PORT=' + server.address().port));
  `], {
    cwd: path.join(__dirname, '../..'),
    env: { ...process.env, NODE_ENV: 'development', USE_HTTPS: 'false',
      PASSWORD: 'development-test-password', PASSWORD_KEYS: '', VERSION_6_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 15000);
      server.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/TEST_PORT=(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      server.stderr.on('data', chunk => { output += chunk; });
      server.once('error', error => { clearTimeout(timeout); reject(error); });
      server.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited (${code}): ${output}`)); });
    });
    const base = `http://127.0.0.1:${port}`;
    const signOut = await fetch(`${base}/v6/sign-out`, { redirect: 'manual' });
    assert.equal(signOut.headers.get('location'), '/manage-prototype/password?returnURL=%2F');
    const passwordPage = await fetch(base + signOut.headers.get('location'));
    assert.match(await passwordPage.text(), /Civil Decide prototype/);
    const signIn = await fetch(`${base}/manage-prototype/password`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'development-test-password', returnURL: '/' }),
      redirect: 'manual'
    });
    assert.equal(signIn.headers.get('location'), '/');
    assert.equal((await fetch(base)).status, 200);
    const versionSix = await fetch(`${base}/v6-v6/open-applications`, { redirect: 'manual' });
    assert.equal(versionSix.status, 200);
    assert.match(await versionSix.text(), /<h1[^>]*>Open applications<\/h1>/);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  }
});
