import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Set SMOKE_URL to test something already running, such as a production build.
// Set SMOKE_PORT when another checkout's dev server already holds 1420.
const port = process.env.SMOKE_PORT ?? '1420';
const url = process.env.SMOKE_URL ?? `http://localhost:${port}`;
const vite = process.env.SMOKE_URL ? null : spawn('npx', ['vite', '--port', port, '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
const stop = () => { if (vite && !vite.killed) vite.kill('SIGTERM'); };
process.on('exit', stop);
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(url); if (r.ok) break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 250));
  if (i === 59) throw new Error(`Nothing is answering at ${url}`);
}
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const errors = [];
async function open(path, time) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...(time && { timezoneId: 'Africa/Cairo' }) });
  if (time) await page.clock.setFixedTime(new Date(time));
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error' && !message.location().url.includes('favicon')) errors.push(`console: ${message.text()}`); });
  await page.goto(url + path, { waitUntil: 'load' });
  return page;
}

// A long, low-priority block must never cover the shorter ones that win over it,
// neither while it is the active block nor while the pointer is on it.
async function calendarFlow() {
  const page = await open('/?section=schedule', '2026-12-22T10:20:00+02:00');
  const block = name => page.getByRole('button', { name: new RegExp(`^Tuesday: ${name}`) });
  const lunchIsOnTop = () => block('Lunch break').evaluate(element => {
    element.scrollIntoView({ block: 'center' });
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  if (!await lunchIsOnTop()) throw new Error('the active block covers a higher-priority one');
  await block('Work hours').hover({ position: { x: 20, y: 40 } });
  if (!await lunchIsOnTop()) throw new Error('the hovered block covers a higher-priority one');
}

// The interface and its default messages are written without em dashes.
async function noDashes(page, where) {
  const found = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input')].flatMap(input => [input.value, input.placeholder])].find(text => text.includes('\u2014')));
  if (found) throw new Error(`em dash on ${where}: ${found.slice(0, 200)}`);
}

async function mainFlow() {
  const page = await open('/');
  const nav = async name => {
    await noDashes(page, `the page before ${name}`);
    await page.getByRole('navigation').getByRole('button', { name }).click();
  };
  await page.getByRole('heading', { name: /Your Teams status/ }).waitFor({ timeout: 5000 });
  await page.getByRole('img', { name: /Today's schedule/ }).waitFor();

  // theme toggle flips the dark class both ways
  const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const darkBecomes = async expected => {
    for (let i = 0; i < 40; i++) { if (await isDark() === expected) return; await page.waitForTimeout(50); }
    throw new Error(`theme toggle did not turn dark ${expected ? 'on' : 'off'}`);
  };
  const initiallyDark = await isDark();
  await page.getByRole('button', { name: /^(Light|Dark) theme$/ }).click();
  await darkBecomes(!initiallyDark);
  await page.getByRole('button', { name: /^(Light|Dark) theme$/ }).click();
  await darkBecomes(initiallyDark);

  // manual status, pause and resume
  await page.getByRole('radio', { name: 'Be right back' }).click();
  await page.getByRole('button', { name: /Show Be right back for 15 min/ }).click();
  await page.getByRole('heading', { name: /Be right back/ }).waitFor();
  await page.getByRole('button', { name: '30 minutes' }).click();
  await page.getByText(/Automation is paused until/).waitFor();
  await page.getByRole('button', { name: 'Resume automation' }).click();
  await page.getByText(/Automation is paused until/).waitFor({ state: 'detached' });

  // rules: an abandoned edit must not come back, a new one must save
  await nav('Schedule');
  const sheet = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Edit Work hours' }).click();
  await sheet.getByLabel('Name').fill('Abandoned');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await sheet.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Edit Work hours' }).click();
  if (await sheet.getByLabel('Name').inputValue() !== 'Work hours') throw new Error('cancelled edit leaked into the next one');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await sheet.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: 'New rule' }).click();
  await sheet.getByRole('button', { name: 'Add rule' }).click();
  await sheet.getByText('Give the rule a name.').waitFor();
  await sheet.getByLabel('Name').fill('Focus block');
  await sheet.getByLabel('Status in Teams').click();
  await page.getByRole('option', { name: 'Do not disturb' }).click();
  await sheet.getByLabel('Starts').fill('22:00');
  await sheet.getByLabel('Ends').fill('01:30');
  await sheet.getByText('Lasts 3 h 30 min').waitFor();
  await sheet.getByRole('button', { name: 'Add rule' }).click();
  await page.getByText('Unsaved changes').waitFor();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Changes saved').waitFor();
  await page.getByRole('button', { name: /Focus block, Do not disturb/ }).first().waitFor();

  await nav('Prayer times');
  await page.getByLabel('Fajr duration in minutes', { exact: true }).fill('35');
  await page.getByRole('button', { name: /Fine-tune/ }).click();
  await page.getByLabel('Fajr angle').waitFor();
  await nav('Connection');
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await page.getByRole('button', { name: /Copy device code/ }).waitFor();
  await nav('Advanced');
  await page.getByText('Last sent to Teams').waitFor();
  await page.getByLabel('Version to go back to').click();
  await page.getByRole('option', { name: /0\.2\.5/ }).click();
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await page.getByRole('button', { name: 'Install 0.2.5 and restart' }).click();
  await page.getByText('Not available in the demo').waitFor();
  await noDashes(page, 'Advanced');
}

// The small window that counts down to an update restart.
async function countdownFlow() {
  const page = await open('/#update-countdown');
  await page.getByText('Restarting in 42 seconds').waitFor();
  await noDashes(page, 'the update countdown');
  await page.getByRole('button', { name: 'Restart now' }).waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
}

// Every page fills the window up to a maximized 1920px one, and no number is cut off in its box.
async function sizesFlow() {
  await Promise.all([[720, 560], [1080, 720], [1180, 820], [1600, 860], [1920, 1040]].map(async ([width, height]) => {
    const page = await open('/?section=prayer');
    await page.setViewportSize({ width, height });
    for (const value of ['-10', '-180']) {
      const box = page.getByRole('spinbutton', { name: 'Asr offset in minutes' });
      await box.fill(value);
      const cut = await box.evaluate((input) => {
        const style = getComputedStyle(input);
        const pen = document.createElement('canvas').getContext('2d');
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const own = input.getBoundingClientRect();
        const control = input.closest('.control').getBoundingClientRect();
        return pen.measureText(input.value).width > own.width || own.left < control.left || own.right > control.right;
      });
      if (cut) throw new Error(`"${value}" is cut off at ${width}px`);
    }
    for (const section of ['Overview', 'Schedule', 'Prayer times', 'Connection', 'Advanced']) {
      await page.getByRole('navigation').getByRole('button', { name: section }).click();
      await page.waitForTimeout(100);
      const gap = await page.evaluate(() => {
        const main = document.querySelector('main').getBoundingClientRect();
        const right = [...document.querySelectorAll('main section, main .bg-surface')].filter((item) => !item.matches('.sky')).map((item) => item.getBoundingClientRect().right);
        const sideways = [...document.querySelectorAll('main, main *')].some((item) => ['auto', 'scroll'].includes(getComputedStyle(item).overflowX) && item.scrollWidth > item.clientWidth + 1);
        return sideways ? Infinity : main.right - Math.max(...right);
      });
      if (gap > 60) throw new Error(`${section} ${gap === Infinity ? 'scrolls sideways' : `leaves ${Math.round(gap)}px empty`} at ${width}px`);
    }
  }));
}

async function onboardingFlow() {
  const page = await open('/?onboarding');
  for (const title of ['Connect to Teams', 'Where you are', 'Prayer times', 'Work hours', 'Launch at login']) {
    await page.getByRole('heading', { name: title }).waitFor();
    await noDashes(page, title);
    await page.getByRole('button', { name: 'Continue' }).click();
  }
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await page.getByRole('heading', { name: /Your Teams status/ }).waitFor();
}

try {
  await Promise.all([mainFlow(), calendarFlow(), countdownFlow(), sizesFlow(), onboardingFlow()]);
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('UI smoke test passed: status, pause, rules, calendar, prayer, connection, advanced, rollback, countdown, window sizes, onboarding');
} finally {
  await browser.close();
  stop();
}
