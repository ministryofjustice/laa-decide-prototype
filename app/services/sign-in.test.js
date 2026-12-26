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
    for (const [path, options] of [
      ['/v6-v6/expert-assessment/check-your-answers', {}],
      ['/v6-v6/expert-assessment/check-your-answers?reference=L-HMOR-MRS1', {}],
      ['/v6-v6/expert-assessment/review-grant-details-handler', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ 'review-grant-option': 'full' })
      }],
      ['/v6-v6/expert-assessment/review-refusal-explanation', {}],
      ['/v6-v6/expert-assessment/review-refusal-explanation-handler', { method: 'POST' }],
      ['/v6-v6/expert-assessment/submit-assessment', { method: 'POST' }]
    ]) {
      const missingAssessment = await request(path, options);
      assert.equal(missingAssessment.status, 400);
      const missingAssessmentHtml = await missingAssessment.text();
      assert.match(missingAssessmentHtml, /We cannot find this assessment/);
      assert.match(missingAssessmentHtml, /href="\/v6-v6\/yourlist"/);
      assert.doesNotMatch(missingAssessmentHtml, /£undefined|Confirm and submit/);
    }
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
    const statusTag = (html, id) => {
      const tag = html.match(new RegExp('<div id="' + id + '"[^>]*>[\\s\\S]*?</div>'))?.[0];
      assert.ok(tag, `${id} is present`);
      return tag;
    };
    assert.match(reviewRow(versionSixOpenApplications), /Prior authority<br><strong>Review<\/strong>/);
    for (const label of ['Show filter', 'Delegated Functions', 'Matter type', 'Assign to your list', 'Initial application', 'Add proceedings', 'Prior authority']) {
      assert.ok(versionSixOpenApplications.includes(label), `Version 6 retains ${label}`);
    }
    assert.match(versionSixOpenApplications, /href="\/v6-v6\/yourlist"/);
    assert.match(versionSixOpenApplications, /fetch\('\/v6-v6\/add-application\//);
    assert.doesNotMatch(versionSixOpenApplications, /\/v6-v5\//);
    assert.match(versionSixOpenApplications, /M-MDDT-WBYS/);
    const reviewSessionCookies = new Map(cookies);
    cookies.clear();
    await signIn('local-test-password');
    const emptyWorkList = await (await request('/v6-v6/yourlist')).text();
    assert.match(emptyWorkList, /href="\/v6-v6\/assigned-to-others"/);
    assert.match(emptyWorkList, /View open applications/);
    assert.doesNotMatch(await (await request('/v6-v5/yourlist')).text(), /assigned-to-others/);
    assert.equal((await request('/v6-v5/assigned-to-others')).status, 404);
    const otherLists = await (await request('/v6-v6/assigned-to-others')).text();
    assert.match(otherLists, /Search other work list/);
    assert.match(otherLists, /Darren Horne - darren\.horne@justice\.gov\.uk/);
    assert.match(otherLists, /role="listbox"/);
    assert.match(await (await request('/v6-v6/assigned-to-others?caseworker=Unknown')).text(), /Select a caseworker from the list/);
    assert.match(await (await request('/v6-v6/assigned-to-others?caseworker=Sarah%20Johnson')).text(), /There are currently no cases in this list/);
    const darrenList = await (await request('/v6-v6/assigned-to-others?caseworker=darren.horne%40justice.gov.uk')).text();
    assert.match(darrenList, /Darren Horne&#39;s list|Darren Horne's list/);
    assert.match(darrenList, /W-YOB-I01/);
    assert.match(darrenList, /action="\/v6-v6\/assigned-to-others\/assign"/);
    assert.doesNotMatch(await (await request('/v6-v6/open-applications')).text(), /W-YOB-I01/);
    assert.match(await (await request('/v6-v6/search?reference=W-YOB-I01')).text(), /W-YOB-I01/);
    const colleagueDetails = await (await request('/v6-v6/application/W-YOB-I01')).text();
    assert.match(colleagueDetails, /Assigned to:<\/strong>\s*Darren Horne/);
    assert.doesNotMatch(colleagueDetails, /id="addToListForm"/);
    assert.match(colleagueDetails, /assigned-to-others\?caseworker=Darren/);
    assert.equal((await request('/v6-v6/add-application/W-YOB-I01?isPriorAuthority=false')).status, 409);
    const colleagueDecision = await request('/v6-v6/decision-start?ref=W-YOB-I01');
    assert.equal(colleagueDecision.status, 403);
    assert.match(await colleagueDecision.text(), /This case is assigned to Darren Horne/);
    const transfer = async (caseworker, reference) => request('/v6-v6/assigned-to-others/assign', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ caseworker, reference, isPriorAuthority: 'false' })
    });
    assert.equal((await transfer('Unknown', 'W-YOB-I01')).status, 400);
    assert.equal((await transfer('Sarah Johnson', 'W-YOB-I01')).status, 404);
    const moved = await transfer('Darren Horne', 'W-YOB-I01');
    assert.equal(moved.headers.get('location'), '/v6-v6/assigned-to-others?caseworker=Darren%20Horne');
    const movedList = await (await request(moved.headers.get('location'))).text();
    assert.match(movedList, /You assigned this application W-YOB-I01 to your work list/);
    assert.doesNotMatch(applicationRows(movedList).join(''), /W-YOB-I01/);
    assert.doesNotMatch(applicationRows(await (await request(moved.headers.get('location'))).text()).join(''), /W-YOB-I01/);
    assert.match(await (await request('/v6-v6/yourlist')).text(), /W-YOB-I01/);
    assert.equal((await transfer('Darren Horne', 'W-YOB-I01')).status, 404);
    const transferredDetails = await (await request('/v6-v6/application/W-YOB-I01')).text();
    assert.match(transferredDetails, /Assigned to:<\/strong>\s*Joann Barton/);
    assert.match(transferredDetails, /Assigned from Darren Horne/);
    assert.equal((await request('/v6-v6/decision-start?ref=W-YOB-I01')).status, 302);
    assert.match(await (await request('/v6-v6/yourlist')).text(), /W-YOB-I01/);
    assert.doesNotMatch(await (await request('/v6-v5/yourlist')).text(), /W-YOB-I01/);
    cookies.clear();
    for (const [name, value] of reviewSessionCookies) cookies.set(name, value);
    const filteredReviews = await (await request('/v6-v6/open-applications?applicationType=prior-authority-review')).text();
    assert.ok(reviewRow(filteredReviews));
    const filteredReviewRows = filteredReviews.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0];
    assert.equal((filteredReviewRows.match(/class="govuk-table__row"/g) || []).length, 10);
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
    const reducedReferences = ['L-CKIN-KNG1', 'L-SREE-RED1'];
    const postReview = (path, body) => request('/v6-v6/expert-assessment/' + path, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body)
    });
    for (const reference of reducedReferences) {
      assert.match(reviewRow(filteredReviews, reference), /Prior authority<br><strong>Review<\/strong>/);
      const details = await (await request('/v6-v6/application/' + reference)).text();
      const banner = refusalBanner(details);
      assert.match(banner, /granted at a reduced amount on 16 May 2026/);
      const category = banner.match(/Reason for reduction: ([^<\n]+)/)?.[1].trim();
      assert.ok(category);
      const decision = summaryValue(details, 'Decision being reviewed');
      assert.match(decision, /Granted at a reduced amount 16 May 2026/);
      const requested = Number(decision.match(/Total amount requested: £([\d.]+)/)?.[1]);
      const granted = Number(decision.match(/Total amount granted: £([\d.]+)/)?.[1]);
      const claimed = Number(decision.match(/Amount claimed for this prior authority: £([\d.]+)/)?.[1]);
      const grantedShare = Number(decision.match(/Amount granted for this prior authority: £([\d.]+)/)?.[1]);
      assert.ok(granted > 0 && granted < requested);
      assert.ok(grantedShare > 0 && grantedShare < claimed);
      assert.equal(summaryValue(details, 'Total amount requested'), '£' + requested.toFixed(2));
      assert.match(details.match(/id="prior-authority"[\s\S]*?id="application-history"/)?.[0], /govuk-tag--green">\s*Granted/);
      const refreshed = await (await request('/v6-v6/application/' + reference)).text();
      assert.ok(refusalBanner(refreshed).includes(category));
      assert.equal(summaryValue(refreshed, 'Decision being reviewed'), decision);
      assert.doesNotMatch(summaryValue(refreshed, 'Reason for review'), /refusal/i);
      const assignment = await request('/v6-v6/add-application/' + reference + '?isPriorAuthority=false&isRedetermination=false', {
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      });
      assert.equal((await assignment.json()).addedCount, 1);
      if (reference === reducedReferences[0]) {
        const decisionPage = await (await request('/v6-v6/expert-assessment/decision?reference=' + reference)).text();
        assert.equal(summaryValue(decisionPage, 'Decision being reviewed'), decision);
        const result = await postReview('decision-handler', { 'expert-decision': 'Grant' });
        assert.equal(result.headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        assert.equal((await request('/v6-v6/expert-assessment/check-your-answers')).headers.get('location'), result.headers.get('location'));
        assert.equal((await postReview('submit-assessment', {})).headers.get('location'), result.headers.get('location'));
        const grantPage = await (await request(result.headers.get('location'))).text();
        const outstandingPence = Math.round(claimed * 100) - Math.round(grantedShare * 100);
        const outstanding = (outstandingPence / 100).toFixed(2);
        const requestedHours = Number(decision.match(/Hours requested: (\d+)/)?.[1]);
        const previousHours = Number(decision.match(/Hours granted: (\d+)/)?.[1]);
        const requestedRate = Number(decision.match(/Hourly rate: £([\d.]+)/)?.[1]);
        const approvedHours = String(previousHours + 1);
        const calculatedAdditionalPence = Math.round(Number(approvedHours) * Math.round(requestedRate * 100) / 3) - Math.round(grantedShare * 100);
        const manualAdditionalPence = calculatedAdditionalPence === outstandingPence - 1 ? outstandingPence - 2 : outstandingPence - 1;
        const additionalShare = (manualAdditionalPence / 100).toFixed(2);
        const afterReviewPence = Math.round(grantedShare * 100) + manualAdditionalPence;
        const afterReview = (afterReviewPence / 100).toFixed(2);
        const livePreview = async (hours, minutes, rate, additional) => {
          const inputs = [hours, minutes, rate];
          if (additional !== undefined) inputs.push(additional);
          const encoded = inputs.map(value => encodeURIComponent('v' + value));
          const response = await request('/v6-v6/expert-assessment/review-grant-preview/' + encoded.join('/'), {
            headers: { Accept: 'application/json' }
          });
          assert.equal(response.status, 200);
          return response.json();
        };
        const initialPreview = await livePreview(String(previousHours), '00', requestedRate.toFixed(2));
        assert.equal(initialPreview.details.approvedTotal, granted.toFixed(2));
        assert.equal(initialPreview.details.additionalShare, '0.00');
        assert.equal(initialPreview.details.remainingAmount, outstanding);
        const fullRequestPreview = await livePreview(String(requestedHours), '00', requestedRate.toFixed(2));
        assert.equal(fullRequestPreview.details.additionalShare, outstanding);
        assert.equal(fullRequestPreview.details.remainingAmount, '0.00');
        const blankPreview = await livePreview(approvedHours, '00', requestedRate.toFixed(2), '');
        assert.equal(blankPreview.details.remainingAmount, '');
        const live = await livePreview(approvedHours, '00', requestedRate.toFixed(2), additionalShare);
        assert.equal(live.details.approvedTotal, (Number(approvedHours) * requestedRate).toFixed(2));
        assert.equal(live.details.additionalShare, additionalShare);
        assert.equal(live.details.remainingAmount, ((outstandingPence - Math.round(Number(additionalShare) * 100)) / 100).toFixed(2));
        assert.equal(live.details.remainingHours, (requestedHours - Number(approvedHours)) + ' hours 00 minutes');
        assert.deepEqual((await livePreview(approvedHours, '00', requestedRate.toFixed(2), '£' + additionalShare)).errors, {});
        const partialFromFullHours = await livePreview(String(requestedHours), '00', requestedRate.toFixed(2), additionalShare);
        assert.deepEqual(partialFromFullHours.errors, {});
        assert.equal(partialFromFullHours.details.additionalShare, additionalShare);
        assert.equal(partialFromFullHours.details.remainingAmount, ((outstandingPence - manualAdditionalPence) / 100).toFixed(2));
        assert.equal((await livePreview(approvedHours, '00', requestedRate.toFixed(2), '0.01')).details.additionalShare, '0.01');
        assert.equal((await livePreview(approvedHours, '00', requestedRate.toFixed(2), outstanding)).details.remainingAmount, '0.00');
        assert.ok((await livePreview(approvedHours, '00', requestedRate.toFixed(2), ((outstandingPence + 1) / 100).toFixed(2))).errors.additional);
        assert.match((await livePreview(approvedHours, '00', requestedRate.toFixed(2), '0')).errors.additional, /greater than/);
        assert.ok((await livePreview(approvedHours, '60', requestedRate.toFixed(2))).errors.minutes);
        assert.ok((await livePreview(String(requestedHours + 1), '00', requestedRate.toFixed(2))).errors.amount);
        assert.match((await livePreview(String(previousHours - 1), '00', requestedRate.toFixed(2))).errors.amount, /cannot be less than the total amount previously granted/);
        assert.match(grantPage, /Review details of request/);
        assert.equal(summaryValue(grantPage, 'Total amount requested'), '£' + requested.toFixed(2));
        assert.equal(summaryValue(grantPage, 'Total amount previously granted'), '£' + granted.toFixed(2));
        assert.equal(summaryValue(grantPage, 'Remaining amount for this prior authority'), '£' + outstanding);
        assert.equal(summaryValue(grantPage, 'Apportioned'), 'Yes');
        assert.equal(summaryValue(grantPage, 'Remaining hours requested'), (requestedHours - previousHours) + ' hours 00 minutes');
        const fullConditionalStart = grantPage.indexOf('id="conditional-review-grant-option"');
        const conditionalStart = grantPage.indexOf('id="conditional-review-grant-option-2"');
        const fullDetails = grantPage.slice(fullConditionalStart, conditionalStart);
        const requestDetails = grantPage.slice(conditionalStart);
        assert.ok(fullConditionalStart > grantPage.indexOf('How much should be granted?'));
        assert.ok(conditionalStart > fullConditionalStart);
        assert.equal(summaryValue(fullDetails, 'Expert name'), 'Marley Calzoni');
        assert.equal(summaryValue(fullDetails, 'Remaining amount for this prior authority'), '£' + outstanding);
        const headings = ['expert', 'request', 'previous', 'remaining']
          .map(name => fullDetails.indexOf('id="review-grant-' + name + '-heading"'));
        assert.ok(headings[0] >= 0);
        assert.ok(headings.every((position, index) => index === 0 || position > headings[index - 1]));
        const expertSection = fullDetails.slice(headings[0], headings[1]);
        const requestSection = fullDetails.slice(headings[1], headings[2]);
        const previousSection = fullDetails.slice(headings[2], headings[3]);
        const remainingSection = fullDetails.slice(headings[3]);
        assert.match(remainingSection, /Remaining hours and amount/);
        assert.equal(summaryValue(expertSection, 'Expert name'), 'Marley Calzoni');
        assert.equal(summaryValue(requestSection, 'Total amount requested'), '£' + requested.toFixed(2));
        assert.equal(summaryValue(requestSection, 'Amount claimed for this prior authority'), '£' + claimed.toFixed(2));
        assert.equal(summaryValue(previousSection, 'Total amount previously granted'), '£' + granted.toFixed(2));
        assert.equal(summaryValue(previousSection, 'Amount previously granted for this prior authority'), '£' + grantedShare.toFixed(2));
        assert.equal(summaryValue(remainingSection, 'Remaining hours requested'), (requestedHours - previousHours) + ' hours 00 minutes');
        assert.equal(summaryValue(remainingSection, 'Remaining amount for this prior authority'), '£' + outstanding);
        assert.match(grantPage, /Grant the full remaining amount/);
        assert.match(grantPage, /Grant a different amount/);
        const newHeadings = ['expert', 'request', 'previous', 'remaining', 'revised']
          .map(name => requestDetails.indexOf('id="review-new-' + name + '-heading"'));
        assert.ok(newHeadings[0] >= 0);
        assert.ok(newHeadings.every((position, index) => index === 0 || position > newHeadings[index - 1]));
        const assertReadOnlyField = (html, id, value) => {
          const input = html.match(new RegExp('<input\\b(?=[^>]*id="' + id + '")[^>]*>'))?.[0];
          assert.ok(input, `${id} is present`);
          assert.ok(input.includes('value="' + value + '"'), `${id} has the expected value`);
          assert.match(input, /\breadonly\b/);
        };
        assertReadOnlyField(requestDetails, 'review-requested-rate', requestedRate.toFixed(2));
        assertReadOnlyField(requestDetails, 'review-requested-hours', String(requestedHours));
        assertReadOnlyField(requestDetails, 'review-requested-minutes', '00');
        assertReadOnlyField(requestDetails, 'review-remaining-hours', String(requestedHours - previousHours));
        assertReadOnlyField(requestDetails, 'review-remaining-minutes', '00');
        assertReadOnlyField(requestDetails, 'review-apportioned', 'Yes');
        assertReadOnlyField(requestDetails, 'review-requested-total', requested.toFixed(2));
        assertReadOnlyField(requestDetails, 'review-requested-share', claimed.toFixed(2));
        assertReadOnlyField(requestDetails, 'review-remaining-amount', outstanding);
        assert.match(requestDetails, /<input(?=[^>]*id="review-expert-name")(?=[^>]*value="Marley Calzoni")(?=[^>]*readonly)[^>]*>/);
        assert.match(requestDetails, /<input(?=[^>]*id="review-expert-type")(?=[^>]*readonly)[^>]*>/);
        assert.match(requestDetails, /<input(?=[^>]*id="review-expert-postcode")(?=[^>]*readonly)[^>]*>/);
        assert.match(requestDetails, new RegExp('<input(?=[^>]*id="review-previous-rate")(?=[^>]*value="' + requestedRate.toFixed(2) + '")(?=[^>]*readonly)[^>]*>'));
        assert.match(requestDetails, new RegExp('<input(?=[^>]*id="review-previous-hours")(?=[^>]*value="' + previousHours + '")(?=[^>]*readonly)[^>]*>'));
        assert.match(requestDetails, /<input(?=[^>]*id="review-previous-minutes")(?=[^>]*value="00")(?=[^>]*readonly)[^>]*>/);
        assert.match(requestDetails, new RegExp('<input(?=[^>]*id="review-previous-total")(?=[^>]*value="' + granted.toFixed(2) + '")(?=[^>]*readonly)[^>]*>'));
        const requestedIds = ['review-expert-name', 'review-expert-type', 'review-expert-postcode',
          'review-requested-rate', 'review-requested-hours', 'review-requested-minutes', 'review-requested-total',
          'review-previous-rate', 'review-previous-hours', 'review-previous-minutes', 'review-previous-total',
          'review-apportioned', 'review-requested-share', 'review-remaining-hours', 'review-remaining-minutes',
          'review-remaining-amount', 'review-grant-rate', 'review-grant-hours', 'review-grant-minutes',
          'review-grant-total', 'review-grant-additional-input', 'review-grant-remaining-hours', 'review-grant-remaining-amount'];
        for (let i = 1; i < requestedIds.length; i++) {
          assert.ok(requestDetails.indexOf('id="' + requestedIds[i - 1] + '"') < requestDetails.indexOf('id="' + requestedIds[i] + '"'));
        }
        assert.match(requestDetails, /<input(?=[^>]*id="review-grant-total")(?=[^>]*value="")(?=[^>]*readonly)[^>]*>/);
        for (const [id, label] of [
          ['review-requested-total', 'Total amount requested'],
          ['review-previous-total', 'Total amount previously granted'],
          ['review-requested-share', 'Amount claimed for this prior authority'],
          ['review-remaining-amount', 'Remaining amount for this prior authority'],
          ['review-grant-total', 'Total approved amount for all parties'],
          ['review-grant-additional-input', 'Additional amount for this prior authority'],
          ['review-grant-remaining-amount', 'Remaining amount for this prior authority after this review']
        ]) {
          assert.ok(requestDetails.includes(`for="${id}">${label}</label>`), `Apportioned ${id} label`);
        }
        assert.doesNotMatch(requestDetails, /id="review-grant-additional"/);
        assert.match(requestDetails, /The hourly rate you approve will also apply to hours previously granted\./);
        assert.doesNotMatch(requestDetails, /Enter the total hours and hourly rate to approve/);
        assert.doesNotMatch(requestDetails, /Amounts are calculated automatically when you select Continue/);
        for (const id of ['review-grant-rate', 'review-grant-hours', 'review-grant-minutes', 'review-grant-additional-input']) {
          assert.doesNotMatch(requestDetails.match(new RegExp('<input\\b(?=[^>]*id="' + id + '")[^>]*>'))[0], /\breadonly\b/);
        }
        assert.match(requestDetails, /<input(?=[^>]*id="review-grant-additional-input")(?=[^>]*value="")[^>]*>/);
        assert.match(grantPage, new RegExp('<input(?=[^>]*name="review-grant-hours")(?=[^>]*value="' + requestedHours + '")[^>]*>'));
        assert.match(grantPage, new RegExp('<input(?=[^>]*name="review-grant-rate")(?=[^>]*value="' + requestedRate.toFixed(2) + '")[^>]*>'));
        assert.match(grantPage, /<input(?=[^>]*name="review-grant-option")(?=[^>]*value="full")(?=[^>]*checked)[^>]*>/);
        assert.doesNotMatch(grantPage.match(/<div(?=[^>]*id="conditional-review-grant-option")[^>]*>/)[0], /govuk-radios__conditional--hidden/);
        assert.match(grantPage, /Grant a different amount/);
        assert.match(grantPage, /name="review-grant-explanation"/);
        const grantForm = (hours = approvedHours, explanation = 'The evidence supports the requested hours.', rate = requestedRate.toFixed(2), minutes = '00') => ({
          'review-grant-option': 'custom', 'review-grant-hours': hours, 'review-grant-minutes': minutes,
          'review-grant-rate': rate, 'review-grant-additional-input': additionalShare, 'review-grant-explanation': explanation
        });
        assert.equal((await postReview('review-grant-details-handler', {
          'review-grant-explanation': 'The evidence supports the request.'
        })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        assert.match(await (await request('/v6-v6/expert-assessment/review-grant-details')).text(), /Select how much to grant/);
        assert.equal((await postReview('review-grant-details-handler', {
          'review-grant-option': 'full', 'review-grant-hours': '999999',
          'review-grant-explanation': 'The evidence supports granting the balance.'
        })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
        const fullCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
        assert.equal(summaryValue(fullCheck, 'How much to grant'), 'Grant the full remaining amount');
        assert.equal(summaryValue(fullCheck, 'Additional amount granted for this prior authority'), '£' + outstanding);
        assert.equal(summaryValue(fullCheck, 'Decision reason'), 'The evidence supports granting the balance.');
        assert.equal(summaryValue(fullCheck, 'Amount for this prior authority after this review'), '£' + claimed.toFixed(2));
        assert.equal(summaryValue(fullCheck, 'Remaining amount for this prior authority after this review'), '£0.00');
        assert.equal(summaryValue(fullCheck, 'Approved hourly rate'), undefined);
        assert.equal(summaryValue(fullCheck, 'Total hours approved'), undefined);
        assert.equal(summaryValue(fullCheck, 'Apportioned'), undefined);
        const grantChangeLink = fullCheck.match(/<a\b[^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*prior authority review grant details(?:(?!<\/a>)[\s\S])*<\/a>/)?.[1];
        assert.equal(grantChangeLink, '/v6-v6/expert-assessment/review-grant-details');
        const restoredFull = await (await request(grantChangeLink)).text();
        assert.match(restoredFull, /<input(?=[^>]*name="review-grant-option")(?=[^>]*value="full")(?=[^>]*checked)[^>]*>/);
        for (const invalid of ['', '0', '-1', '1.001', String(requestedHours + 1)]) {
          assert.equal((await postReview('review-grant-details-handler', grantForm(invalid))).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
          const invalidPage = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
          assert.match(invalidPage, /href="#review-grant-(hours|option)"/);
        }
        assert.equal((await postReview('review-grant-details-handler', { ...grantForm(), 'review-grant-additional-input': '', 'review-grant-action': 'calculate' })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details#review-grant-calculation');
        const preview = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
        const approvedTotal = (Number(approvedHours) * requestedRate).toFixed(2);
        assert.match(preview, new RegExp('<input(?=[^>]*id="review-grant-total")(?=[^>]*value="' + approvedTotal + '")(?=[^>]*readonly)[^>]*>'));
        assertReadOnlyField(preview, 'review-grant-remaining-hours', (requestedHours - Number(approvedHours)) + ' hours 00 minutes');
        assertReadOnlyField(preview, 'review-grant-remaining-amount', '');
        assert.equal(summaryValue(preview, 'Additional amount for this prior authority'), undefined);
        assert.equal(summaryValue(preview, 'Change in hours'), '+1 hours 00 minutes');
        assert.equal((await postReview('review-grant-details-handler', { ...grantForm(), 'review-grant-action': 'calculate' })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details#review-grant-calculation');
        const partialPreview = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
        assertReadOnlyField(partialPreview, 'review-grant-remaining-amount', '£' + live.details.remainingAmount);
        assert.equal(summaryValue(partialPreview, 'Additional amount for this prior authority'), '£' + additionalShare);
        assert.equal(summaryValue(partialPreview, 'Total approved amount for all parties'), '£' + approvedTotal);
        for (const [amount, message] of [
          ['', /Enter the additional amount to grant/],
          ['0', /greater than £0/],
          ['1.001', /no more than 2 decimal places/],
          [((outstandingPence + 1) / 100).toFixed(2), /cannot be more than the remaining amount/]
        ]) {
          assert.equal((await postReview('review-grant-details-handler', { ...grantForm(), 'review-grant-additional-input': amount })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
          const invalidAmountPage = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
          assert.match(invalidAmountPage, message);
          assert.match(invalidAmountPage, /href="#review-grant-additional-input"/);
          assert.ok(invalidAmountPage.includes('value="' + amount + '"'));
        }
        assert.equal((await postReview('review-grant-details-handler', { ...grantForm(), 'review-grant-additional-input': '0.01' })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
        assert.equal(summaryValue(await (await request('/v6-v6/expert-assessment/check-your-answers')).text(), 'Additional amount granted for this prior authority'), '£0.01');
        assert.equal((await postReview('review-grant-details-handler', grantForm(approvedHours, '   '))).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        assert.match(await (await request('/v6-v6/expert-assessment/review-grant-details')).text(), /href="#review-grant-explanation"/);
        assert.equal((await postReview('review-grant-details-handler', { ...grantForm(), 'review-grant-additional-input': '£' + additionalShare })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
        const check = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
        assert.equal(summaryValue(check, 'Decision'), 'Grant');
        assert.equal(summaryValue(check, 'How much to grant'), 'Grant a different amount');
        assert.equal(summaryValue(check, 'Approved hourly rate'), '£' + requestedRate.toFixed(2));
        assert.equal(summaryValue(check, 'Total hours approved'), approvedHours + ' hours 00 minutes');
        assert.equal(summaryValue(check, 'Total approved amount for all parties'), '£' + approvedTotal);
        assert.equal(summaryValue(check, 'Additional amount granted for this prior authority'), '£' + additionalShare);
        assert.equal(summaryValue(check, 'Decision reason'), 'The evidence supports the requested hours.');
        assert.equal(summaryValue(check, 'Decision being reviewed'), undefined);
        assert.equal(summaryValue(check, 'Reason for review'), undefined);
        assert.equal(summaryValue(check, 'Amount for this prior authority after this review'), '£' + afterReview);
        assert.equal(summaryValue(check, 'Remaining amount for this prior authority after this review'), '£' + live.details.remainingAmount);
        for (const previousLabel of ['Hourly rate previously granted', 'Hours previously granted', 'Total amount requested', 'Total amount previously granted', 'Amount claimed for this prior authority']) {
          assert.equal(summaryValue(check, previousLabel), undefined);
        }
        assert.equal((await postReview('submit-assessment', {
          'review-grant-additional-input': '0.01'
        })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        await postReview('review-grant-details-handler', grantForm());
        assert.equal((await postReview('submit-assessment', {
          'review-grant-hours': String(Number(approvedHours) + 1)
        })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        await postReview('review-grant-details-handler', grantForm());
        assert.equal((await postReview('submit-assessment', {
          'review-grant-amount': ((outstandingPence + 1) / 100).toFixed(2)
        })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        assert.match(await (await request('/v6-v6/expert-assessment/review-grant-details')).text(), /calculated amount has changed/);
        await postReview('review-grant-details-handler', grantForm());
        await request('/v6-v6/expert-assessment/decision?reference=' + reference);
        assert.equal((await postReview('decision-handler', {
          'expert-decision': 'Refuse'
        })).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
        assert.equal((await request('/v6-v6/expert-assessment/check-your-answers')).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
        assert.equal((await postReview('submit-assessment', {})).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
        assert.equal((await postReview('review-refusal-explanation-handler', {
          'review-refusal-explanation': 'The evidence does not justify the balance.'
        })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
        const changedCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
        assert.equal(summaryValue(changedCheck, 'Decision'), 'Refuse');
        assert.equal(summaryValue(changedCheck, 'Additional amount granted for this prior authority'), undefined);
        assert.equal(summaryValue(changedCheck, 'How much to grant'), undefined);
        assert.match(changedCheck, /href="\/v6-v6\/expert-assessment\/decision\?reference=L-CKIN-KNG1"/);
        await request('/v6-v6/expert-assessment/decision?reference=' + reference);
        assert.equal((await postReview('decision-handler', { 'expert-decision': 'Grant' })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        assert.equal((await postReview('submit-assessment', {})).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
        const restoredGrant = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
        assert.match(restoredGrant, /The evidence supports the requested hours/);
        assert.doesNotMatch(restoredGrant, /The evidence does not justify the balance/);
        assert.match(restoredGrant, /<input(?=[^>]*name="review-grant-option")(?=[^>]*value="custom")(?=[^>]*checked)[^>]*>/);
        assert.match(restoredGrant, new RegExp('<input(?=[^>]*name="review-grant-hours")(?=[^>]*value="' + approvedHours + '")[^>]*>'));
        assert.match(restoredGrant, new RegExp('<input(?=[^>]*name="review-grant-additional-input")(?=[^>]*value="' + additionalShare + '")[^>]*>'));
        await postReview('review-grant-details-handler', grantForm());
        await postReview('submit-assessment', {});
        const completed = await (await request('/v6-v6/application/' + reference)).text();
        assert.equal(refusalBanner(completed), undefined);
        assert.equal(summaryValue(completed, 'Decision being reviewed'), decision);
        assert.match(completed, /id="review-1-outcome"/);
        assert.match(completed, /id="original-prior-authority-outcome"/);
        assert.equal(summaryValue(completed, 'Additional amount granted for this prior authority'), '£' + additionalShare);
        assert.equal(summaryValue(completed, 'Amount for this prior authority after this review'), '£' + afterReview);
        assert.equal(summaryValue(completed, 'Total approved hours after this review'), approvedHours + ' hours 00 minutes');
        assert.equal(summaryValue(completed, 'Approved hourly rate after this review'), '£' + requestedRate.toFixed(2));
        assert.match(completed, /Additional amount granted for this prior authority: £/);
      }
    }
    const nonApportionedReference = 'L-NDAV-DAV1';
    assert.match(reviewRow(filteredReviews, nonApportionedReference), /Prior authority<br><strong>Review<\/strong>/);
    const nonApportionedDetails = await (await request('/v6-v6/application/' + nonApportionedReference)).text();
    const nonApportionedDecision = summaryValue(nonApportionedDetails, 'Decision being reviewed');
    const nonApportionedRequested = Number(nonApportionedDecision.match(/Total amount requested: £([\d.]+)/)?.[1]);
    const nonApportionedGranted = Number(nonApportionedDecision.match(/Total amount granted: £([\d.]+)/)?.[1]);
    assert.ok(nonApportionedGranted > 0 && nonApportionedGranted < nonApportionedRequested);
    assert.doesNotMatch(nonApportionedDecision, /Amount (claimed|granted) for this prior authority/);
    const nonApportionedAssignment = await request('/v6-v6/add-application/' + nonApportionedReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await nonApportionedAssignment.json()).addedCount, 1);
    await request('/v6-v6/expert-assessment/decision?reference=' + nonApportionedReference);
    assert.equal((await postReview('decision-handler', { 'expert-decision': 'Grant' })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
    const nonApportionedPage = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
    const remainingPence = Math.round(nonApportionedRequested * 100) - Math.round(nonApportionedGranted * 100);
    const nonApportionedRemaining = (remainingPence / 100).toFixed(2);
    const nonApportionedPreviousHours = Number(nonApportionedDecision.match(/Hours granted: (\d+)/)?.[1]);
    const nonApportionedRequestedHours = Number(nonApportionedDecision.match(/Hours requested: (\d+)/)?.[1]);
    const nonApportionedRate = Number(nonApportionedDecision.match(/Hourly rate: £([\d.]+)/)?.[1]);
    const nonApportionedHours = String(nonApportionedPreviousHours + 1);
    const nonApportionedAdditional = ((remainingPence - 1) / 100).toFixed(2);
    const nonApportionedAfter = ((Math.round(nonApportionedGranted * 100) + remainingPence - 1) / 100).toFixed(2);
    assert.equal(summaryValue(nonApportionedPage, 'Apportioned'), 'No');
    assert.equal(summaryValue(nonApportionedPage, 'Remaining amount'), '£' + nonApportionedRemaining);
    assert.equal(summaryValue(nonApportionedPage, 'Remaining hours requested'), (nonApportionedRequestedHours - nonApportionedPreviousHours) + ' hours 00 minutes');
    assert.equal(summaryValue(nonApportionedPage, 'Amount claimed for this prior authority'), undefined);
    assert.match(nonApportionedPage, /<input(?=[^>]*name="review-grant-option")(?=[^>]*value="full")(?=[^>]*checked)[^>]*>/);
    const nonApportionedCustom = nonApportionedPage.slice(nonApportionedPage.indexOf('id="conditional-review-grant-option-2"'));
    for (const [id, label] of [
      ['review-requested-total', 'Amount requested'],
      ['review-previous-total', 'Amount previously granted'],
      ['review-requested-share', 'Amount claimed'],
      ['review-remaining-amount', 'Remaining amount'],
      ['review-grant-total', 'Total approved amount'],
      ['review-grant-additional-input', 'Additional amount'],
      ['review-grant-remaining-amount', 'Remaining amount after this review']
    ]) {
      assert.ok(nonApportionedCustom.includes(`for="${id}">${label}</label>`), `Non-apportioned ${id} label`);
    }
    assert.match(nonApportionedCustom, /<input(?=[^>]*id="review-grant-additional-input")(?=[^>]*value="")[^>]*>/);
    assert.match(nonApportionedCustom, new RegExp('<input(?=[^>]*id="review-remaining-amount")(?=[^>]*value="' + nonApportionedRemaining + '")(?=[^>]*readonly)[^>]*>'));
    assert.match(nonApportionedCustom, /<input(?=[^>]*id="review-apportioned")(?=[^>]*value="No")(?=[^>]*readonly)[^>]*>/);
    assert.match(nonApportionedCustom, new RegExp('<input(?=[^>]*id="review-requested-share")(?=[^>]*value="' + nonApportionedRequested.toFixed(2) + '")(?=[^>]*readonly)[^>]*>'));
    assert.doesNotMatch(nonApportionedCustom, /id="review-previous-share"/);
    assert.match(nonApportionedCustom, new RegExp('<input(?=[^>]*id="review-previous-total")(?=[^>]*value="' + nonApportionedGranted.toFixed(2) + '")(?=[^>]*readonly)[^>]*>'));
    const nonApportionedForm = hours => ({
      'review-grant-option': 'custom', 'review-grant-hours': hours, 'review-grant-minutes': '00',
      'review-grant-rate': nonApportionedRate.toFixed(2), 'review-grant-additional-input': nonApportionedAdditional,
      'review-grant-explanation': 'The evidence supports an additional amount.'
    });
    assert.equal((await postReview('review-grant-details-handler', nonApportionedForm(String(nonApportionedRequestedHours + 1)))).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
    assert.match(await (await request('/v6-v6/expert-assessment/review-grant-details')).text(), /cannot be more than the total amount requested/);
    assert.equal((await postReview('review-grant-details-handler', {
      'review-grant-option': 'full', 'review-grant-explanation': 'The evidence supports the balance.'
    })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const nonApportionedFullCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.equal(summaryValue(nonApportionedFullCheck, 'Additional amount granted'), '£' + nonApportionedRemaining);
    assert.equal(summaryValue(nonApportionedFullCheck, 'Total amount after this review'), '£' + nonApportionedRequested.toFixed(2));
    assert.equal(summaryValue(nonApportionedFullCheck, 'Remaining amount after this review'), '£0.00');
    assert.equal((await postReview('review-grant-details-handler', nonApportionedForm(nonApportionedHours))).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const nonApportionedCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.ok(summaryValue(nonApportionedCheck, 'Total approved amount'));
    assert.equal(summaryValue(nonApportionedCheck, 'Additional amount granted'), '£' + nonApportionedAdditional);
    assert.equal(summaryValue(nonApportionedCheck, 'Total amount after this review'), '£' + nonApportionedAfter);
    assert.equal(summaryValue(nonApportionedCheck, 'Remaining amount after this review'), '£0.01');
    await postReview('submit-assessment', {});
    const nonApportionedCompleted = await (await request('/v6-v6/application/' + nonApportionedReference)).text();
    assert.equal(summaryValue(nonApportionedCompleted, 'Additional amount granted'), '£' + nonApportionedAdditional);
    assert.equal(summaryValue(nonApportionedCompleted, 'Total amount after this review'), '£' + nonApportionedAfter);
    const reducedRateReference = 'L-HCHA-CHA1';
    const rateDetails = await (await request('/v6-v6/application/' + reducedRateReference)).text();
    const rateDecision = summaryValue(rateDetails, 'Decision being reviewed');
    const originalHours = Number(rateDecision.match(/Hours granted: (\d+)/)?.[1]);
    const requestedRatePence = Math.round(Number(rateDecision.match(/Hourly rate: £([\d.]+)/)?.[1]) * 100);
    const grantedRatePence = Math.round(Number(rateDecision.match(/Hourly rate granted: £([\d.]+)/)?.[1]) * 100);
    const approvedRatePence = grantedRatePence + Math.floor((requestedRatePence - grantedRatePence) / 2);
    const rateAdditional = (originalHours * (approvedRatePence - grantedRatePence) / 100).toFixed(2);
    assert.ok(approvedRatePence > grantedRatePence);
    assert.match(refusalBanner(rateDetails), /Hourly rate reduced/);
    const rateAssignment = await request('/v6-v6/add-application/' + reducedRateReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await rateAssignment.json()).addedCount, 1);
    await request('/v6-v6/expert-assessment/decision?reference=' + reducedRateReference);
    await postReview('decision-handler', { 'expert-decision': 'Grant' });
    const rateForm = {
      'review-grant-option': 'custom', 'review-grant-hours': String(originalHours),
      'review-grant-minutes': '00', 'review-grant-rate': (approvedRatePence / 100).toFixed(2),
      'review-grant-additional-input': rateAdditional,
      'review-grant-explanation': 'The evidence supports a higher rate for the approved hours.'
    };
    const rateGrantPage = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
    assert.equal(summaryValue(rateGrantPage, 'Hourly rate previously granted'), '£' + (grantedRatePence / 100).toFixed(2));
    assert.match(rateGrantPage, new RegExp('<input(?=[^>]*id="review-previous-rate")(?=[^>]*value="' + (grantedRatePence / 100).toFixed(2) + '")(?=[^>]*readonly)[^>]*>'));
    assert.match(rateGrantPage, new RegExp('<input(?=[^>]*name="review-grant-rate")(?=[^>]*value="' + (requestedRatePence / 100).toFixed(2) + '")[^>]*>'));
    const liveRate = await request('/v6-v6/expert-assessment/review-grant-preview/v' + originalHours + '/v00/v' + (approvedRatePence / 100).toFixed(2), {
      headers: { Accept: 'application/json' }
    });
    const liveRateDetails = (await liveRate.json()).details;
    assert.equal(liveRateDetails.additionalShare, rateAdditional);
    assert.equal(liveRateDetails.remainingHours, '0 hours 00 minutes');
    assert.equal(liveRateDetails.remainingAmount, (originalHours * (requestedRatePence - approvedRatePence) / 100).toFixed(2));
    assert.equal((await postReview('review-grant-details-handler', { ...rateForm, 'review-grant-action': 'calculate' })).headers.get('location'), '/v6-v6/expert-assessment/review-grant-details#review-grant-calculation');
    const ratePreview = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
    assert.equal(summaryValue(ratePreview, 'Additional amount'), '£' + rateAdditional);
    assert.equal(summaryValue(ratePreview, 'Change in hours'), '+0 hours 00 minutes');
    assert.equal(summaryValue(ratePreview, 'Change in hourly rate'), '+£' + ((approvedRatePence - grantedRatePence) / 100).toFixed(2));
    assert.equal((await postReview('review-grant-details-handler', rateForm)).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const rateCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.equal(summaryValue(rateCheck, 'Additional amount granted'), '£' + rateAdditional);
    await postReview('submit-assessment', {});
    const rateCompleted = await (await request('/v6-v6/application/' + reducedRateReference)).text();
    assert.equal(summaryValue(rateCompleted, 'Approved hourly rate after this review'), '£' + (approvedRatePence / 100).toFixed(2));
    assert.equal(summaryValue(rateCompleted, 'Additional amount granted'), '£' + rateAdditional);
    const nonApportionedRefusedReference = 'L-MFOS-FOS1';
    assert.match(reviewRow(filteredReviews, nonApportionedRefusedReference), /Prior authority<br><strong>Review<\/strong>/);
    const nonApportionedRefusedDetails = await (await request('/v6-v6/application/' + nonApportionedRefusedReference)).text();
    assert.match(summaryValue(nonApportionedRefusedDetails, 'Decision being reviewed'), /Refused 16 May 2026/);
    const nonApportionedRefusedAssignment = await request('/v6-v6/add-application/' + nonApportionedRefusedReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await nonApportionedRefusedAssignment.json()).addedCount, 1);
    await request('/v6-v6/expert-assessment/decision?reference=' + nonApportionedRefusedReference);
    await postReview('decision-handler', { 'expert-decision': 'Grant' });
    const nonApportionedRefusedGrant = await (await request('/v6-v6/expert-assessment/review-grant-details')).text();
    assert.equal(summaryValue(nonApportionedRefusedGrant, 'Apportioned'), 'No');
    assert.equal(summaryValue(nonApportionedRefusedGrant, 'Total amount previously granted'), '£0.00');
    assert.equal(summaryValue(nonApportionedRefusedGrant, 'Remaining amount'), summaryValue(nonApportionedRefusedGrant, 'Total amount requested'));
    assert.match(nonApportionedRefusedGrant, /<input(?=[^>]*id="review-previous-rate")(?=[^>]*value="Not granted")(?=[^>]*readonly)[^>]*>/);
    assert.match(nonApportionedRefusedGrant, /<input(?=[^>]*id="review-previous-hours")(?=[^>]*value="0")(?=[^>]*readonly)[^>]*>/);
    assert.match(nonApportionedRefusedGrant, /<input(?=[^>]*id="review-previous-total")(?=[^>]*value="0\.00")(?=[^>]*readonly)[^>]*>/);
    assert.match(nonApportionedRefusedGrant, /<input(?=[^>]*name="review-grant-option")(?=[^>]*value="full")(?=[^>]*checked)[^>]*>/);
    assert.equal((await postReview('review-grant-details-handler', {
      'review-grant-option': 'full', 'review-grant-explanation': 'The evidence supports the request.'
    })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const nonApportionedRefusedCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.equal(summaryValue(nonApportionedRefusedCheck, 'Additional amount granted'), summaryValue(nonApportionedRefusedGrant, 'Total amount requested'));
    await postReview('submit-assessment', {});
    const secondReviewReference = 'L-OLAW-LAW1';
    assert.match(reviewRow(filteredReviews, secondReviewReference), /Prior authority<br><strong>Review<\/strong>/);
    const pendingSecondReview = await (await request('/v6-v6/application/' + secondReviewReference)).text();
    assert.doesNotMatch(statusTag(pendingSecondReview, 'page-status-tag'), /on review/);
    assert.match(pendingSecondReview, /id="review-1-outcome"/);
    assert.doesNotMatch(pendingSecondReview, /id="review-2-outcome"/);
    assert.match(pendingSecondReview, /The evidence provided did not justify the preparation time requested/);
    assert.match(pendingSecondReview, /Prior authority review 2/);
    assert.match(pendingSecondReview, /id="original-prior-authority-outcome"/);
    const secondAssignment = await request('/v6-v6/add-application/' + secondReviewReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await secondAssignment.json()).addedCount, 1);
    await request('/v6-v6/expert-assessment/decision?reference=' + secondReviewReference);
    assert.equal((await postReview('decision-handler', { 'expert-decision': 'Refuse' })).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
    assert.equal((await postReview('review-refusal-explanation-handler', {
      'review-refusal-explanation': 'The further evidence does not justify the requested hours.'
    })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    assert.equal((await postReview('submit-assessment', {})).headers.get('location'), '/v6-v6/expert-assessment/confirmation');
    const completedSecondReview = await (await request('/v6-v6/application/' + secondReviewReference)).text();
    assert.match(completedSecondReview.match(/id="prior-authority-status-tag-template"[\s\S]*?<\/div>/)?.[0], /Refused on review/);
    for (const id of ['page-status-tag', 'initial-status-tag-template', 'prior-authority-status-tag-template']) {
      assert.match(statusTag(completedSecondReview, id), /govuk-tag--red">\s*Refused on review/);
    }
    assert.ok(completedSecondReview.indexOf('id="review-2-outcome"') < completedSecondReview.indexOf('id="review-1-outcome"'));
    assert.ok(completedSecondReview.indexOf('id="review-1-outcome"') < completedSecondReview.indexOf('id="original-prior-authority-outcome"'));
    assert.match(completedSecondReview, /The further evidence does not justify the requested hours/);
    assert.match(completedSecondReview, /The evidence provided did not justify the preparation time requested/);
    const reloadedSecondReview = await (await request('/v6-v6/application/' + secondReviewReference)).text();
    assert.match(statusTag(reloadedSecondReview, 'page-status-tag'), /Refused on review/);
    assert.match(reloadedSecondReview, /id="review-2-outcome"/);
    assert.match(reloadedSecondReview, /id="review-1-outcome"/);
    assert.match(reloadedSecondReview, /The further evidence does not justify the requested hours/);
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
    for (const version of ['v6-v6', 'v6-v5']) {
      const ordinaryApplication = await (await request(`/${version}/application/M-MDDT-WBYS`)).text();
      for (const id of ['page-status-tag', 'initial-status-tag-template', 'prior-authority-status-tag-template']) {
        assert.doesNotMatch(statusTag(ordinaryApplication, id), /on review/);
      }
    }
    const unassignedReview = await request('/v6-v6/application/L-HMOR-MRS1');
    assert.equal(unassignedReview.status, 200);
    const unassignedReviewHtml = await unassignedReview.text();
    assert.doesNotMatch(statusTag(unassignedReviewHtml, 'page-status-tag'), /on review/);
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
    assert.match(statusTag(reviewHtml, 'page-status-tag'), /In progress/);
    assert.doesNotMatch(statusTag(reviewHtml, 'page-status-tag'), /on review/);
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
    assert.doesNotMatch(reviewDecisionHtml, /name="review-refusal-explanation"/);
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
    const missingReviewDecision = await postReview('decision-handler', {});
    assert.equal(missingReviewDecision.headers.get('location'), '/v6-v6/expert-assessment/decision');
    const reviewDecisionErrorHtml = await (await request(missingReviewDecision.headers.get('location'))).text();
    assert.match(reviewDecisionErrorHtml, /Select grant or refuse to continue/);
    assert.equal(summaryValue(reviewDecisionErrorHtml, 'Decision being reviewed'), summaryValue(reviewDecisionHtml, 'Decision being reviewed'));
    const bypassReviewSubmission = await postReview('submit-assessment', {});
    assert.equal(bypassReviewSubmission.headers.get('location'), '/v6-v6/expert-assessment/decision');
    const refusalDecision = await postReview('decision-handler', { 'expert-decision': 'Refuse' });
    assert.equal(refusalDecision.headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
    const refusalPage = await (await request(refusalDecision.headers.get('location'))).text();
    assert.match(refusalPage, /Application reference[\s\S]*L-HMOR-MRS1[\s\S]*Make a decision/);
    assert.match(refusalPage, /Explain your decision/);
    assert.match(refusalPage, /We will share this with the provider/);
    assert.match(refusalPage, /You can enter up to 10000 characters/);
    assert.match(refusalPage, /href="\/v6-v6\/expert-assessment\/decision\?reference=L-HMOR-MRS1"/);
    assert.equal((await request('/v6-v6/expert-assessment/check-your-answers')).headers.get('location'), refusalDecision.headers.get('location'));
    assert.equal((await postReview('submit-assessment', {})).headers.get('location'), refusalDecision.headers.get('location'));
    const missingReviewExplanation = await postReview('review-refusal-explanation-handler', { 'review-refusal-explanation': '   ' });
    assert.equal(missingReviewExplanation.headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
    const explanationErrorHtml = await (await request(missingReviewExplanation.headers.get('location'))).text();
    assert.match(explanationErrorHtml, /href="#review-refusal-explanation">Explain your decision<\/a>/);
    assert.match(explanationErrorHtml, /<span class="govuk-visually-hidden">Error:<\/span> Explain your decision/);
    assert.match(explanationErrorHtml, /href="#review-refusal-explanation"/);
    await postReview('review-refusal-explanation-handler', { 'review-refusal-explanation': 'x'.repeat(10001) });
    assert.match(await (await request('/v6-v6/expert-assessment/review-refusal-explanation')).text(), /Your explanation must be 10,000 characters or fewer/);
    const refusalDraft = await postReview('review-refusal-explanation-handler', {
      'review-refusal-explanation': 'The additional evidence does not justify the requested hours.'
    });
    assert.equal(refusalDraft.headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const refusalCheckHtml = await (await request(refusalDraft.headers.get('location'))).text();
    assert.equal(summaryValue(refusalCheckHtml, 'Decision'), 'Refuse');
    assert.match(refusalCheckHtml, /The additional evidence does not justify the requested hours/);
    assert.equal((await postReview('submit-assessment', {
      'review-refusal-explanation': 'Changed without confirmation'
    })).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
    await postReview('review-refusal-explanation-handler', {
      'review-refusal-explanation': 'The additional evidence does not justify the requested hours.'
    });
    const editReviewHtml = await (await request('/v6-v6/expert-assessment/decision?reference=L-HMOR-MRS1')).text();
    assert.match(editReviewHtml, /value="Refuse" checked/);
    assert.doesNotMatch(editReviewHtml, /name="review-refusal-explanation"/);
    await postReview('decision-handler', { 'expert-decision': 'Refuse' });
    assert.equal((await postReview('submit-assessment', {})).headers.get('location'), '/v6-v6/expert-assessment/review-refusal-explanation');
    assert.match(await (await request('/v6-v6/expert-assessment/review-refusal-explanation')).text(), /The additional evidence does not justify the requested hours/);
    const acceptedReview = await postReview('decision-handler', { 'expert-decision': 'Grant' });
    assert.equal(acceptedReview.headers.get('location'), '/v6-v6/expert-assessment/review-grant-details');
    assert.equal((await request('/v6-v6/expert-assessment/review-refusal-explanation')).headers.get('location'), '/v6-v6/expert-assessment/decision');
    assert.equal((await request('/v6-v6/expert-assessment/amount')).status, 302);
    const refusedGrantPage = await (await request(acceptedReview.headers.get('location'))).text();
    assert.equal(summaryValue(refusedGrantPage, 'Total amount previously granted'), '£0.00');
    assert.equal(summaryValue(refusedGrantPage, 'Remaining amount for this prior authority'), summaryValue(refusedGrantPage, 'Amount claimed for this prior authority'));
    assert.equal((await postReview('review-grant-details-handler', {
      'review-grant-option': 'full',
      'review-grant-explanation': 'The additional evidence justifies the requested expert report.'
    })).headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    const reviewCheckAnswers = await request('/v6-v6/expert-assessment/check-your-answers');
    assert.equal(reviewCheckAnswers.status, 200);
    const reviewCheckHtml = await reviewCheckAnswers.text();
    assert.equal(summaryValue(reviewCheckHtml, 'Decision'), 'Grant');
    assert.equal(summaryValue(reviewCheckHtml, 'Decision reason'), 'The additional evidence justifies the requested expert report.');
    assert.equal(summaryValue(reviewCheckHtml, 'Decision being reviewed'), undefined);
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
    assert.match(completedReviewHtml.match(/<div id="prior-authority-status-tag-template"[\s\S]*?<\/div>/)?.[0], /Granted on review/);
    for (const id of ['page-status-tag', 'initial-status-tag-template', 'prior-authority-status-tag-template']) {
      assert.match(statusTag(completedReviewHtml, id), /govuk-tag--green">\s*Granted on review/);
    }
    assert.match(completedReviewHtml, /The additional evidence justifies the requested expert report/);
    assert.match(completedReviewHtml.match(/id="prior-authority"[\s\S]*?id="application-history"/)?.[0], /govuk-tag--red">\s*Refused/);
    assert.equal(reviewRow(await (await request('/v6-v6/yourlist')).text()), undefined);
    assert.equal(reviewRow(await (await request('/v6-v6/open-applications')).text()), undefined);
    assert.match(await (await request('/v6-v6/search?reference=L-HMOR-MRS1')).text(), /Prior authority review[\s\S]*?Granted/);
    assert.equal(reviewRow(await (await request('/v6-v5/open-applications')).text()), undefined);

    const refilledReviews = await (await request('/v6-v6/open-applications?applicationType=prior-authority-review')).text();
    const refilledRows = applicationRows(refilledReviews);
    assert.equal(refilledRows.length, 3, 'Three unassigned reviews remain available after assignment and completion');
    const fixedReferences = ['L-HMOR-MRS1', ...additionalReviews.map(([reference]) => reference), ...reducedReferences, nonApportionedReference, reducedRateReference, nonApportionedRefusedReference, secondReviewReference];
    const replacementRow = refilledRows.find(row => fixedReferences.every(reference => !row.includes(reference)));
    assert.ok(replacementRow, 'A replacement review has a new reference');
    const replacementReference = replacementRow.match(/href="\/v6-v6\/application\/([^"?]+)"/)?.[1];
    assert.ok(replacementReference);
    const replacementDetails = await (await request('/v6-v6/application/' + replacementReference)).text();
    assert.match(replacementDetails, /(?:Refused|Granted at a reduced amount) 16 May 2026/);
    const replacementEvidence = await request('/v6-v6/review-evidence/new-evidence?reference=' + replacementReference);
    assert.equal(replacementEvidence.status, 200);
    assert.ok((await replacementEvidence.text()).includes('/application/' + replacementReference + '#prior-authority'));
    const replacementAssignment = await request('/v6-v6/add-application/' + replacementReference + '?isPriorAuthority=false&isRedetermination=false', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    assert.equal((await replacementAssignment.json()).addedCount, 1);
    const replacementDecision = await (await request('/v6-v6/expert-assessment/decision?reference=' + replacementReference)).text();
    assert.equal(summaryValue(replacementDecision, 'Reason for review'), summaryValue(replacementDetails, 'Reason for review'));
    await postReview('decision-handler', { 'expert-decision': 'Refuse' });
    const replacementRefusalPage = await (await request('/v6-v6/expert-assessment/review-refusal-explanation')).text();
    assert.doesNotMatch(replacementRefusalPage, /The additional evidence does not justify the requested hours/);
    await postReview('review-refusal-explanation-handler', {
      'review-refusal-explanation': 'The replacement review does not justify the requested hours.'
    });
    const replacementCheck = await (await request('/v6-v6/expert-assessment/check-your-answers')).text();
    assert.equal(summaryValue(replacementCheck, 'Decision'), 'Refuse');
    assert.equal(summaryValue(replacementCheck, 'Decision reason'), 'The replacement review does not justify the requested hours.');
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
    await postReview('decision-handler', { 'expert-decision': 'Refuse' });
    const refusedReview = await postReview('review-refusal-explanation-handler', {
      'review-refusal-explanation': 'The new evidence does not justify the requested preparation time.'
    });
    assert.equal(refusedReview.headers.get('location'), '/v6-v6/expert-assessment/check-your-answers');
    await postReview('submit-assessment', {});
    const refusedReviewHtml = await (await request('/v6-v6/application/L-HMOR-MRS1')).text();
    assert.match(statusTag(refusedReviewHtml, 'page-status-tag'), /govuk-tag--red">\s*Refused on review/);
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
    assert.match(statusTag(retainedReview, 'page-status-tag'), /Refused on review/);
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
