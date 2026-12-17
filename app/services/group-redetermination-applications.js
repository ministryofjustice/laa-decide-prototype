function groupRedeterminationApplications(applications) {
  const rows = [];
  const groupsByReference = new Map();

  applications.forEach(application => {
    if (!application.isRedetermination) {
      rows.push(application);
      return;
    }

    let group = groupsByReference.get(application.ref);
    if (!group) {
      group = { ...application, redeterminations: [], redeterminationRequestCount: 0 };
      groupsByReference.set(application.ref, group);
      rows.push(group);
    }
    group.redeterminations.push(application);
    group.redeterminationRequestCount += 1;
    group.redeterminationOrder = Math.min(group.redeterminationOrder, application.redeterminationOrder);
  });

  groupsByReference.forEach(group => {
    group.redeterminations.sort((left, right) => left.redeterminationOrder - right.redeterminationOrder);
    const pendingRequest = group.redeterminations.find(request => !['Granted', 'Refused'].includes(request.status));
    if (pendingRequest) group.redeterminationOrder = pendingRequest.redeterminationOrder;
  });

  return rows;
}

function getRedeterminationsForReference(data, reference) {
  const collections = [
    data['open-applications-all'] || [],
    data['open-applications'] || [],
    data['assigned-applications'] || [],
    data['completed-applications'] || []
  ];
  const requestsById = new Map();
  collections.flat().forEach(application => {
    if (application.ref === reference && application.isRedetermination) {
      requestsById.set(application.redeterminationId, application);
    }
  });

  const assignedRequestIds = new Set((data['assigned-applications'] || [])
    .filter(application => application.ref === reference && application.isRedetermination)
    .map(application => application.redeterminationId));
  const decisionStore = data['redetermination-decision-store'] || {};

  return Array.from(requestsById.values())
    .filter(application => !decisionStore[reference + '|' + application.redeterminationOrder]?.replacedByNewProceedings)
    .sort((left, right) => left.redeterminationOrder - right.redeterminationOrder)
    .map(application => {
      const index = application.redeterminationOrder;
      const storedDecision = decisionStore[reference + '|' + index];
      const status = (storedDecision && storedDecision.status)
        || (['Granted', 'Refused'].includes(application.status) ? application.status : null)
        || (assignedRequestIds.has(application.redeterminationId) ? 'In progress' : 'Submitted');
      return {
        ...application,
        ...(application.groupedRedeterminationFlow && storedDecision ? {
          redeterminationProceeding: storedDecision.redeterminationProceeding,
          redeterminationClientRole: storedDecision.redeterminationClientRole,
          newProceedingDetails: storedDecision.newProceedingDetails
        } : {}),
        index,
        status,
        statusClass: status === 'Granted'
          ? 'govuk-tag--green'
          : status === 'Refused'
            ? 'govuk-tag--red'
            : status === 'In progress'
              ? 'govuk-tag--light-blue'
              : 'govuk-tag--pink'
      };
    });
}

module.exports = { groupRedeterminationApplications, getRedeterminationsForReference };
