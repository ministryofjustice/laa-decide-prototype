(function () {
  const form = document.querySelector('form[data-preview-url]');
  if (!form) return;

  const option = form.querySelector('input[name="review-grant-option"][value="custom"]');
  const hours = document.getElementById('review-grant-hours');
  const minutes = document.getElementById('review-grant-minutes');
  const rate = document.getElementById('review-grant-rate');
  const total = document.getElementById('review-grant-total');
  const enteredAdditional = document.getElementById('review-grant-additional-input');
  const remainingHours = document.getElementById('review-grant-remaining-hours');
  const remainingAmount = document.getElementById('review-grant-remaining-amount');
  const hint = document.getElementById('review-grant-total-hint');
  const status = document.getElementById('review-grant-live-status');
  const button = document.getElementById('review-grant-calculate');
  const previousPreview = document.getElementById('review-grant-calculation');
  let timer;
  let controller;
  let sequence = 0;

  function clearAmounts() {
    for (const field of [total, remainingHours, remainingAmount]) field.value = '';
  }

  function scheduleCalculation() {
    clearTimeout(timer);
    if (controller) controller.abort();
    const request = ++sequence;
    if (!option.checked) return;
    if (previousPreview) previousPreview.hidden = true;
    clearAmounts();
    status.classList.remove('govuk-error-message');
    status.classList.add('govuk-hint');
    status.textContent = 'Calculating grant.';
    timer = setTimeout(async function () {
      controller = new AbortController();
      const inputs = [hours.value, minutes.value, rate.value, enteredAdditional.value].map(value => encodeURIComponent('v' + value));
      try {
        const response = await fetch(form.dataset.previewUrl + '/' + inputs.join('/'), {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: controller.signal
        });
        if (!response.ok) throw new Error('Calculation request failed');
        const result = await response.json();
        if (request !== sequence) return;
        if (!result.errors || typeof result.errors !== 'object') throw new Error('Invalid calculation response');
        const errors = Object.values(result.errors);
        button.hidden = true;
        hint.textContent = 'Amounts are calculated automatically when you select Continue.';
        const details = result.details;
        if (details) {
          if (!['approvedTotal', 'additionalShare', 'remainingHours', 'remainingAmount']
            .every(key => typeof details[key] === 'string')) throw new Error('Invalid calculation response');
          total.value = details.approvedTotal;
          remainingHours.value = details.remainingHours;
          remainingAmount.value = '£' + details.remainingAmount;
        } else if (!errors.length) {
          throw new Error('Invalid calculation response');
        }
        if (errors.length) {
          status.classList.remove('govuk-hint');
          status.classList.add('govuk-error-message');
          status.textContent = 'Error: ' + errors.join(' ');
          return;
        }
        status.textContent = '';
      } catch (error) {
        if (error.name === 'AbortError' || request !== sequence) return;
        clearAmounts();
        button.hidden = false;
        hint.textContent = 'Select Calculate grant to see the amounts. Continue checks the current figures.';
        status.classList.remove('govuk-hint');
        status.classList.add('govuk-error-message');
        status.textContent = 'The automatic calculation is unavailable. Use Calculate grant instead.';
      }
    }, 200);
  }

  for (const field of [hours, minutes, rate, enteredAdditional]) field.addEventListener('input', scheduleCalculation);
  form.querySelectorAll('input[name="review-grant-option"]').forEach(radio => {
    radio.addEventListener('change', scheduleCalculation);
  });
  if (option.checked) scheduleCalculation();
})();
