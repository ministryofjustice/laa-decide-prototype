# laa-decide-prototype
Prototype for the LAA's 'Decide If An Applicant Can Get Legal Aid' service.

This deploys to: 
https://laa-decide-prototype.apps.live.cloud-platform.service.justice.gov.uk/

Published environments use the configured GOV.UK Prototype Kit password.

## Local Development

Install dependencies using `yarn install`
Run `yarn run dev` to spin up locally 

(Note, npm might have issues if you are on a Mac with an Apple Chip. Yarn doesn't seem to though)

To test signing back in after signing out locally, create an untracked `.env`
file in the project root containing `PASSWORD=your-local-test-password` and
restart the development server. Use that password on the research sign-in page.
The file is excluded from Git and Docker builds and does not set the published
environment's password.

### Views Folders

In the `app/views` folder, there are a number of different prototype views. `static` is the one that will be deployed and used when running this. All the others are historic versions. Confusingly, `latest` is in the fact the last `javascript` version, and not the actual latest. 

## Version 6 prototype

Version 6 does not currently have a separate password. Published environments
retain the existing site-wide Prototype Kit sign-in, which also protects direct
Version 6 links. Local development follows the Kit's normal authentication settings.

Version 6 (`/v6-v6/open-applications`) reuses the Version 5 Open applications
table, filters and assignment flow, with **Prior authority review** added as a
separate application type. Alongside the original `L-HMOR-MRS1` review,
additional mock reviews are available: `L-APAT-PAT1` (Amira Patel),
`L-JWIL-WLS1` (James Wilson), `L-EBRO-BRW1` (Ellie Brown), `L-CKIN-KNG1`
(Charlotte King), `L-SREE-RED1` (Samuel Reed), `L-NDAV-DAV1` (Nadia Davies)
`L-MFOS-FOS1` (Maya Foster), `L-OLAW-LAW1` (Olivia Lawson) and `L-HCHA-CHA1`
(Harriet Chan). Harriet's non-apportioned review concerns a reduced hourly rate. Nadia's
reduced-grant review and Maya's refused review are not apportioned. Olivia has
one completed mock review and a second review awaiting a decision. Each can be filtered,
assigned to Your list and found through Search. Version 6 uses separate session
data, leaving Version 5 unchanged. Assigned reviews leave Open applications;
decided reviews remain available through Search rather than being reset.
From Your list, Assigned to others lets the caseworker search mock colleagues by
name or email and transfer an application to their own list. The transfer removes
it from the colleague's list and records the assignment in application history.
Returning to or refreshing Open applications tops up the PA review pool to at
least three unassigned, undecided reviews. Replacements use new case references
and include their own granted initial application, refused or reduced-grant prior authority,
review details, evidence links and history. Assigned and completed reviews are
preserved, and refreshing a full pool does not generate extra reviews.
The Version 6 starting list contains around 25 applications, with larger samples
of initial applications, prior authorities and grouped requests alongside the
reviews. Add proceedings, Increase cost limit and Increase scope limitation
remain available through the existing filters. Existing sessions receive the
larger sample without clearing assignments or decisions.

Opening the review selects the Prior authority tab. Review details, the provider's
reason and new evidence appear above the original request, expert costs
and original evidence. While the review is undecided, a short banner shows the
original decision date and reason category. It disappears when the review is decided;
the top status then shows Granted on review or Refused on review across the application tabs.
The full original decision remains in Review details. Evidence opens local mock
documents in a new tab.
Each review shares its original application's reference; the initial legal aid
grant and original PA decision remain unchanged. Reloading an undecided review's
application details randomly selects a different mock reason for review. That
reason is retained through the decision and Check your answers pages, and is
kept unchanged once the review is decided. Each new mock application receives
a randomly selected reason for the original refusal or reduction. Its banner
category matches the full explanation and remains consistent in the original
decision, application history, review details and decision journey. Reduced-grant
reviews show both requested and granted totals and, where applicable, apportioned amounts.
Mock reviews also have randomised hours and hourly rates; the total and any
three-party share are calculated from those figures and stay consistent across
the linked applications.

Assign the review to Your list to use Make a decision. The decision page displays
the review reason, original decision and requested costs. Selecting
Refuse and Continue opens a separate page for the required explanation (up to 10,000 characters).
Grant and Continue opens the grant-details step, with the full remaining amount selected by default.
Grant the full remaining amount groups expert details, the original
request, previous grant, and remaining hours and amount.
Grant a different amount groups read-only expert, original request, previous grant and
remaining figures above the revised grant.
The caseworker can grant the full remaining balance or enter revised total hours,
minutes and an hourly rate, pre-filled from the original request. The revised rate applies to all
approved hours. The total approved amount shown is based on those hours and rate; it and the remaining hours
update automatically as figures change. The caseworker enters any positive
additional amount up to the outstanding balance; the remaining amount is based on
that entry. The entered amount is independent of the calculated cost, and does
not change the previous grant. Calculate grant remains available if JavaScript is unavailable.
Continue recalculates on the server and requires an explanation.
The cost calculated from hours and rate cannot exceed the original requested total or fall below the
previously granted total, and the additional grant must be positive and within
the remaining balance. A request already granted in full cannot be increased.
For apportioned requests, labels distinguish the amounts for all parties from
the amount claimed, additional amount and remaining balance for this prior authority.
A full grant uses the recorded requested share.
Check your answers shows the decision, the grant choice and entered grant figures,
calculated amounts, and decision reason, without repeating the original decision.
Its Change link returns to the
grant details for a grant or to the decision for a refusal. After the refusal explanation,
Continue opens Check your answers. Submit decision records the outcome and any additional grant against
the review without changing the original decision, then shows confirmation
with View your list and Add internal note links. The review status, explanation
and grant amounts persist on the details page; the outcome also appears in Search.
Numbered review outcomes appear newest first above the original PA outcome.
Olivia's earlier review is mock history; the prototype does not provide a provider
journey to submit a further review. Completing a review does not reset it. A fresh
prototype session restores the undecided review. If the prototype restarts or the
session expires during an assessment, reopen the application and start the decision
again.

## Version 5 testing scenario

In `/v6-v5/open-applications`, `M-MDDT-WBYS` is a fixed mock application
with emergency protection order extension and discharge requests. Assign it to
your list to assess both requests. Its initial grant, provider answers and case
history are fixed for repeatable comparison tasks. Granting funding for both
requests does not mean asking the court to make both orders.

Refreshes preserve assignments, notes and decisions within the session. After
completion, find the reference through Version 5 search. A fresh browser session
(or clearing prototype session data) restores the undecided scenario.

`L-VXQO-YZBU` is the fixed change-proceeding scenario. It starts with one
undecided Secure accommodation order request. Assign it, use Change proceeding
to search for any replacement, then follow the existing decision, check answers,
confirmation and internal-note journey. No replacement is preselected. The same
session persistence and fresh-session reset rules apply.

`Y-HCMT-YBYZ` is the fixed mixed-decision scenario. It starts with three
undecided requests: Emergency protection order, Secure accommodation order and
Supervision order. The research task is to refuse the first two and change the
third using the existing journey. No decisions, refusal reasons or replacement
proceeding are preselected. The same session persistence, post-completion search
and fresh-session reset rules apply.

`L-YU5-UY3` is the Louise Bevan add-proceedings scenario, with Contact with a
child in care and Secure accommodation order requests. The free-text
justifications and initial care order role, delegated functions, level of
service and scope, dates, cost limit, personal and provider details are mock
details based on the walkthrough. Fictional initial and proceeding evidence
PDFs are provided for research.
Progress persists while the case is being assessed. After both requests are
decided, returning to Open applications resets this case to its original
undecided state for another run. Its previous decisions, notes and proceeding
edits are cleared; other cases are unaffected. The confirmation remains available
until returning to Open applications.

The stakeholder consolidated view includes independent copies of these four
add-proceedings scenarios. They appear in Open applications and can be assigned,
assessed, and found through Search. Assigning a request assigns its proceedings
as a group. Decisions and notes are stored separately from Version 5 and from
the stakeholder initial and prior authority applications. The same reset rules
apply independently to each version. Reassignment to another caseworker is not
available for stakeholder add-proceedings requests.

In the stakeholder consolidated view, Your list includes an Assigned to others
tab. Search the mock caseworkers by name or email to view their example cases
and assign a case to your own list. Transfers and list contents persist in the
prototype session; a fresh session restores the example colleague lists.
Cases assigned to colleagues also appear in Search with their caseworker. They
are view-only until transferred to Your list.

Two fixed prior authority expert requests are available in the consolidated
Open applications list: `E-XPT-001` is not apportioned and `A-APP-002` is
apportioned between two parties. Once a request has been granted or refused,
returning to Open applications resets that request for another run. Its prior
authority decision and assignment history are cleared; its initial grant and
other cases are preserved. In-progress requests remain assigned.

In consolidated expert assessments, New details retains the request's expert
name, type and postcode as read-only fields. The requested hourly rate, hours,
minutes and total are prefilled and editable. Changing the hourly rate, hours
or minutes recalculates the total. The total can also be overridden manually
without changing the rate or time; the override is retained when editing or
submitting the assessment. Starting a different case clears the previous
decision selection; returning to edit the same case retains the chosen decision.

Evidence links on application details open in a new tab. Some links point to
example documents.

## Deployment

Signing out of the stakeholder or Version 2-5 prototype clears prototype access
and returns to the research disclaimer/password page. Casework session data is
preserved; signing out does not reset research scenarios.

The research sign-in page is branded using a patch to GOV.UK Prototype Kit's
management template, applied during dependency installation. Review the patch
when upgrading the Kit. Authentication and password handling remain the Kit's.
The Kit does not enforce its password in local development.

The prototype uses GOV.UK Prototype Kit 14.0.5 and requires Node.js 22 or later.
After pulling dependency updates, reinstall dependencies and restart the local
server before testing; an already-running server may still use the previous Kit.
When upgrading from a Kit version earlier than 14.0.4, start research in a fresh
prototype session, for example a new private browsing window. Kit 14.0.4 changed
the stored session format, so sessions from before that change should not be reused.
Run `node --test app/services/*.test.js` to check the research scenarios, assignment
persistence, sign-in and assessment routes.

This will automatically deploy to the above URL once merged into Main.