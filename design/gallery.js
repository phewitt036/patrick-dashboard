/* The gallery uses the same fixture that is checked against the API contract. */
(() => {
  const report = document.querySelector('#gallery-report');
  const status = document.querySelector('#gallery-status');
  const picker = document.querySelector('#gallery-load');
  const input = document.querySelector('#gallery-file');

  function show(data) {
    picker.hidden = true;
    status.textContent = '';
    PFReport.render(report, data, {
      onPreset: preset => status.textContent = `Preview requested preset: ${preset}. The sample stays on ${data.period.label.toLowerCase()}.`,
      onRange: ({ grain, date }) => status.textContent = `Preview requested ${grain} of ${date}. The sample stays on ${data.period.label.toLowerCase()}.`,
      onSave: () => status.textContent = 'Save as image is handled by the records page.'
    });
  }

  function offerFile(message) {
    status.textContent = message;
    picker.hidden = false;
  }

  input.addEventListener('change', async () => {
    if (!input.files.length) return;
    try {
      show(JSON.parse(await input.files[0].text()));
    } catch {
      offerFile('Could not render that fixture. Choose the report fixture from the project.');
    }
  });

  if (location.protocol === 'file:') {
    offerFile('Choose the sample fixture to preview the report.');
  } else {
    fetch('fixtures/report.json')
      .then(response => {
        if (!response.ok) throw new Error('Fixture unavailable');
        return response.json();
      })
      .then(show)
      .catch(() => offerFile('Could not load the sample fixture.'));
  }
})();
