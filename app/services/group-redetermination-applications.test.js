const test = require('node:test');
const assert = require('node:assert/strict');
const { groupRedeterminationApplications, getRedeterminationsForReference } = require('./group-redetermination-applications');

test('groups proceedings by reference while preserving other application rows', () => {
  const initial = { ref: 'A', type: 'Initial application' };
  const priorAuthority = { ref: 'A', isPriorAuthority: true };
  const later = { ref: 'A', isRedetermination: true, redeterminationOrder: 1 };
  const earlier = { ref: 'A', isRedetermination: true, redeterminationOrder: 0, status: 'Granted' };
  const other = { ref: 'B', isRedetermination: true, redeterminationOrder: 0 };

  const rows = groupRedeterminationApplications([initial, later, priorAuthority, other, earlier]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0], initial);
  assert.equal(rows[2], priorAuthority);
  assert.equal(rows[1].redeterminationRequestCount, 2);
  assert.deepEqual(rows[1].redeterminations, [earlier, later]);
  assert.equal(rows[1].redeterminationOrder, 1);
  assert.equal(rows[3].ref, 'B');
});

test('resolves assigned and decided requests from the supplied version data only', () => {
  const request = (order) => ({
    ref: 'A', isRedetermination: true, groupedRedeterminationFlow: true,
    redeterminationId: `A-${order}`, redeterminationOrder: order,
    redeterminationProceeding: `Proceeding ${order}`
  });
  const data = {
    'open-applications-all': [request(0), request(1), request(2)],
    'assigned-applications': [request(0), request(1)],
    'redetermination-decision-store': {
      'A|0': { status: 'Granted', redeterminationProceeding: 'Changed proceeding', redeterminationClientRole: 'Applicant' },
      'A|2': { replacedByNewProceedings: true }
    }
  };
  const resolved = getRedeterminationsForReference(data, 'A');
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].status, 'Granted');
  assert.equal(resolved[0].redeterminationProceeding, 'Changed proceeding');
  assert.equal(resolved[1].status, 'In progress');
  assert.equal(getRedeterminationsForReference({}, 'A').length, 0);
});
