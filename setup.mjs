import { createHash, createHmac, randomBytes } from 'node:crypto';

const { BOT_TOKEN, WORKER_URL, TELEGRAM_OWNER_ID } = process.env;
const owner = Number(TELEGRAM_OWNER_ID);

async function main() {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(BOT_TOKEN ?? '') ||
      !/^\d+$/.test(TELEGRAM_OWNER_ID ?? '') ||
      !Number.isSafeInteger(owner) || owner <= 0) {
    throw new Error('Set BOT_TOKEN and a numeric TELEGRAM_OWNER_ID in .env.');
  }

  const worker = URL.parse(WORKER_URL ?? '');
  if (!worker || worker.protocol !== 'https:' || worker.username ||
      worker.password || worker.pathname !== '/' || worker.search || worker.hash) {
    throw new Error('Set WORKER_URL to the HTTPS origin of your deployed Worker.');
  }

  const sign = (label) => createHmac('sha256', BOT_TOKEN).update(label).digest('hex');
  const nonce = randomBytes(24).toString('hex');
  const verification = await post(new URL('/verify', worker), 'Worker verification', {
    body: nonce,
  });
  if (await verification.text() !== sign('verify:' + nonce)) {
    throw new Error('The Worker did not verify with the supplied bot token.');
  }

  const fingerprint = createHash('sha256').update('empty-catalog:' + owner).digest('hex');
  const install = async (action) => {
    const response = await post(new URL('/install', worker), 'Catalog setup (' + action.action + ')', {
      headers: {
        Authorization: 'Bearer ' + sign('install'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...action, fingerprint }),
    });
    return response.json();
  };

  const initial = await install({ action: 'begin' });
  if (initial.ready !== true) {
    const finished = await install({
      action: 'finish',
      owner,
      active: null,
      subjects: 0,
      documents: 0,
      maxSubject: 0,
      maxDocument: 0,
    });
    if (finished.ready !== true) {
      throw new Error('The catalog is still awaiting initialization.');
    }
  }

  const webhook = await post('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook', 'Telegram webhook setup', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: new URL('/telegram', worker).href,
      secret_token: sign('telegram'),
      allowed_updates: ['message', 'callback_query'],
    }),
  });
  if ((await webhook.json()).ok !== true) {
    throw new Error('Telegram rejected the webhook.');
  }

  console.log('Catalog and webhook are ready. Open the bot in Telegram and send /start.');
}

async function post(url, label, options) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      ...options,
    });
  } catch {
    throw new Error(label + ' could not reach the service.');
  }
  if (!response.ok) {
    const hint = response.status === 409
      ? ' Use a fresh D1 database, or rerun with the original owner ID.'
      : '';
    throw new Error(label + ' failed (HTTP ' + response.status + ').' + hint);
  }
  return response;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
