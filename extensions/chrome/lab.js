/* global chrome, __MNEMO_BRAVE_CLIENT_ID__ */
const element = selector => document.querySelector(selector);
const form = element('form');
const submit = element('[type=submit]');
const output = element('#status');
const brave = Boolean(__MNEMO_BRAVE_CLIENT_ID__);
const driveEnabled = Boolean(brave || chrome.runtime.getManifest().oauth2);
element('fieldset').hidden = !driveEnabled;
if (brave) {
  element('[value=manual]').defaultChecked = false;
  element('[value=drive]').defaultChecked = true;
}
function clearResult() {
  element('section').hidden = true;
  element('#reply').value = '';
  output.textContent = '';
}
function showMode() {
  const manual = form.elements.mode.value === 'manual';
  clearResult();
  element('#message').hidden = !manual;
  element('#packet').required = manual;
  submit.textContent = manual ? 'Verify and create reply' : 'Connect and send reply';
  if (driveEnabled) element('#hint').textContent = manual
    ? 'This mode works offline. It does not check Google Drive.'
    : brave ? 'Choose the same Google test account as on Android when Google opens. Only hidden app data is requested.'
    : 'Use the Chrome profile with the same test account as Android. Only hidden app data is requested.';
}
showMode();
element('fieldset').onchange = showMode;
form.onreset = () => queueMicrotask(showMode);
form.oninput = clearResult;
form.onsubmit = async event => {
  event.preventDefault();
  clearResult();
  const mode = form.elements.mode.value;
  const code = element('#code').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(code.replace(/[ -]/g, ''))) {
    output.textContent = 'Enter the 32-character code from the phone.';
    return;
  }
  const packet = mode === 'manual' ? element('#packet').value.trim() : '';
  for (const input of form.elements) input.disabled = true;
  output.textContent = 'Checking…';
  try {
    const result = await chrome.runtime.sendMessage({ mode, code, packet });
    if (result.error) {
      output.textContent = result.error;
      return;
    }
    output.textContent = 'Phone message verified · ' + result.sample;
    if (mode === 'manual') {
      element('#reply').value = result.reply;
      element('section').hidden = false;
      element('#reply').select();
    } else {
      output.textContent += '. Reply verified in Drive. Check for the reply on Android to finish.';
    }
  } catch {
    output.textContent = 'Test interrupted. Retry with the same code.';
  } finally {
    for (const input of form.elements) input.disabled = false;
  }
};
