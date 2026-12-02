import * as FDOValidatorAPI from './validator-api.mjs';

(() => {
  const $ = (id) => document.getElementById(id);
  const input = $('pidInput');
  const button = $('validateBtn');
  const activity = $('activity');
  const resultPanel = $('result');

  function renderList(container, title, items, className) {
    container.replaceChildren();
    if (!items.length) return;
    const heading = document.createElement('h3');
    heading.className = 'section-title';
    heading.textContent = `${title} (${items.length})`;
    container.appendChild(heading);
    const list = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.className = className;
      li.textContent = item;
      list.appendChild(li);
    }
    container.appendChild(list);
  }

  
function renderResult(report, rawRecord) {
    resultPanel.hidden = false;
    const status = $('status');
    status.className = `status ${report.errors.length ? 'bad' : (report.warnings.length ? 'warn' : 'good')}`;
    status.textContent = report.errors.length ? `Validation failed – ${report.errors.length} error(s)` : (report.warnings.length ? 'Validation passed with warnings' : 'Validation succeeded');

    const metrics = $('metrics');
    metrics.replaceChildren();
    const entries = [
      ['Identifier', report.identifier],
      ['Profiles resolved', String(report.profiles.length)],
      ['Attributes checked', String(report.attribute_checks.length)],
      ['Identifiers resolved', String(report.resolved_identifiers.length)]
    ];
    for (const [label, value] of entries) {
      const card = document.createElement('div'); card.className = 'metric';
      const strong = document.createElement('strong'); strong.textContent = label;
      const span = document.createElement('span'); span.textContent = value;
      card.append(strong, span); metrics.appendChild(card);
    }

    renderList($('errorsBlock'), 'Errors', report.errors, 'error');
    renderList($('warningsBlock'), 'Warnings', report.warnings, 'warning');
    const checksBlock = $('checksBlock'); checksBlock.replaceChildren();
    const h = document.createElement('h3'); h.className = 'section-title'; h.textContent = 'Attribute checks'; checksBlock.appendChild(h);
    const list = document.createElement('ul');
    for (const check of report.attribute_checks) {
      const li = document.createElement('li');
      const failed = check.value_checks.some((v) => !v.ok);
      li.className = check.cardinality_ok && !failed ? 'success' : 'error';
      const valueStatus = check.value_validation === 'deferred' ? 'value check deferred' :
        (check.value_validation === 'validated-separately' ? 'reference checked separately' : (failed ? 'value check failed' : 'values checked'));
      li.textContent = `${check.attribute}: ${check.found}/${check.cardinality} value(s) – ${check.cardinality_ok ? 'cardinality OK' : 'cardinality FAILED'}; ${valueStatus}`;
      list.appendChild(li);
    }
    checksBlock.appendChild(list);

    // [S-2] to [S-8]: Specification step traceability.
    // This section is intentionally appended after the existing report content.
    const specHeading = document.createElement('h3');
    specHeading.className = 'section-title';
    specHeading.textContent = 'FDO Specification – Implementation status';
    checksBlock.appendChild(specHeading);

    const specList = document.createElement('ul');

    const specificationSteps = [
      {
        id: '[S-2]',
        title: 'Resolution of PIDs',
        coverage: 'Partial',
        details: 'PID resolver selection and record retrieval are implemented. The try_all option and per-resolver result reporting are not yet implemented.'
      },
      {
        id: '[S-3]',
        title: 'Parsing the PID Record into FDO Attributes',
        coverage: 'Implemented',
        details: 'The Handle adapter normalizes provider-specific PID records into the canonical FDO record model.'
      },
      {
        id: '[S-4]',
        title: 'Locating Mandatory Attributes in the FDO Record',
        coverage: 'Partial',
        details: 'Checks for the presence of the mandatory Type, Profile and Data attributes. Profile-specific attribute requirements are validated separately in [S-7].'
      },
      {
        id: '[S-5]',
        title: 'FDO Types Inspection',
        coverage: 'Planned',
        details: 'Expected FDO type comparison and the ACCEPT_ANY, EXACT_MATCH and DERIVED_MATCH modes are not yet implemented.'
      },
      {
        id: '[S-6]',
        title: 'FDO Profiles Inspection',
        coverage: 'Partial',
        details: 'Referenced profiles are resolved and their inheritance is inspected. Client-specific profile matching is not yet implemented.'
      },
      {
        id: '[S-7]',
        title: 'FDO Profiles Validation',
        coverage: 'Partial',
        details: 'Profile attribute cardinalities are checked. The complete per-profile validation result structure is not yet implemented.'
      },
      {
        id: '[S-8]',
        title: 'FDO Attributes Validation',
        coverage: 'Partial',
        details: 'Attribute value validation mechanisms are implemented. The complete specification result statuses and independent value validation when cardinality fails are not yet implemented.'
      }
    ];

    for (const step of specificationSteps) {
      const li = document.createElement('li');
      const heading = document.createElement('strong');
      heading.textContent = `${step.id} ${step.title} – ${step.coverage}`;
      const details = document.createElement('div');
      details.textContent = step.details;
      li.append(heading, details);
      specList.appendChild(li);
    }

    checksBlock.appendChild(specList);

    $('jsonReport').textContent = JSON.stringify(report, null, 2);
    $('rawRecord').textContent = JSON.stringify(rawRecord, null, 2);
  }


  async function runValidation() {
    // Application wiring: the generic validator is currently configured with
    // the Handle adapter. Other implementations can be selected here later.
    const resolver = FDOValidatorAPI.createHandleResolver();
    let pid;
    try {
      pid = resolver.canonicalizePid(input.value);
      input.setCustomValidity('');
    } catch (error) {
      if (jsonMode) { renderJSON({ identifier: input.value, result: 'not_completed', error: error.message }); return; }
      input.setCustomValidity(error.message);
      input.reportValidity();
      input.focus();
      return;
    }
    button.disabled = true;
    activity.textContent = resolver.activityLabel || 'Resolving identifier…';
    resultPanel.hidden = true;
    try {
      const { report, rawInstance } = await FDOValidatorAPI.validateFDOWithRecord(pid, resolver);
      if (jsonMode) renderJSON(report);
      else renderResult(report, rawInstance);
    } catch (error) {
      if (jsonMode) { renderJSON({ identifier: pid, result: 'not_completed', error: error.message }); return; }
      resultPanel.hidden = false;
      $('status').className = 'status bad';
      $('status').textContent = 'Validation could not be completed';
      $('metrics').replaceChildren();
      renderList($('errorsBlock'), 'Errors', [error.message], 'error');
      $('warningsBlock').replaceChildren();
      $('checksBlock').replaceChildren();
      $('jsonReport').textContent = JSON.stringify({ identifier: pid, result: 'not_completed', error: error.message }, null, 2);
      $('rawRecord').textContent = '';
    } finally {
      button.disabled = false;
      activity.textContent = '';
    }
  }

  const urlParams = new URLSearchParams(window.location.search);
  const jsonMode = urlParams.get('format') === 'json';
  function renderJSON(report) {
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(report, null, 2);
    document.body.replaceChildren(pre);
  }

  button.addEventListener('click', runValidation);
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') runValidation(); });
  if (urlParams.has('pid')) { input.value = urlParams.get('pid'); runValidation(); }
})();
