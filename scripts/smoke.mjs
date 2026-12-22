import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Set SMOKE_PORT when another checkout's dev server already holds 1420.
const port = process.env.SMOKE_PORT ?? '1420';
const url = `http://localhost:${port}`;
const vite = spawn('npx', ['vite', '--port', port, '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
const stop = () => { if (!vite.killed) vite.kill('SIGTERM'); };
process.on('exit', stop);
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(url); if (r.ok) break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 250));
  if (i === 59) throw new Error('Vite did not start on port ' + port);
}
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error' && !message.location().url.includes('favicon')) errors.push(`console: ${message.text()}`) });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByText('Current Teams presence').waitFor({ timeout: 5000 });
  // theme toggle flips the dark class both ways
  const initiallyDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  await page.waitForTimeout(200);
  const flipped = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if (flipped === initiallyDark) throw new Error('theme toggle did not flip the dark class');
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  await page.waitForTimeout(200);
  const restored = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if (restored !== initiallyDark) throw new Error('theme toggle did not restore the original theme');
  await page.getByText('Schedule', { exact: true }).first().click();
  await page.getByLabel('Name').fill('Focus block');
  await page.getByRole('button', { name: /Add rule/ }).click();
  await page.getByText('Focus block').waitFor();
  await page.getByText('Unsaved changes').waitFor();
  await page.getByRole('button', { name: /Save/ }).click();
  await page.getByText('Settings saved').waitFor();
  await page.getByText('Prayer times', { exact: true }).first().click();
  await page.getByText('Prayer automation rules').waitFor();
  await page.getByText('Advanced', { exact: true }).first().click();
  await page.getByText('Runtime telemetry').waitFor();
  await page.getByLabel('Version to go back to').selectOption('0.2.5');
  await page.getByRole('button', { name: 'Roll back', exact: true }).click();
  await page.getByRole('button', { name: 'Install v0.2.5 and restart' }).click();
  await page.getByText('Not available in the demo').waitFor();
  await page.getByText('Connection', { exact: true }).first().click();
  await page.getByText('Microsoft Graph connection').waitFor();
  await page.goto(`${url}/#update-countdown`);
  await page.reload();
  await page.getByText('Restarting in 42 seconds').waitFor();
  await page.getByRole('button', { name: 'Restart now' }).waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('UI smoke test passed: navigation, rule create/save, prayer, advanced, connection');
} finally {
  await browser.close();
  stop();
}
