// A tiny web server for the one-time key links. The web dashboard can replace this
// by mounting the same two routes in its own app (see src/keys.js).
//
//   GET  /key/:token  -> a page with a "Reveal my key" button (does NOT use up the link,
//                        because Discord fetches links to build previews)
//   POST /key/:token  -> shows the key once, then the link stops working
//   GET  /invite      -> sends people on to Discord to add the bot to a server
//                        (the Developer Portal's Custom URL install link points here)
const http = require('node:http');
const { peekKeyDelivery, claimKeyDelivery } = require('../keys');
const { installUrl } = require('../install');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)} · fixerupper</title>
<style>
  body { font-family: system-ui, sans-serif; background: #1a1a1a; color: #f2f2f2; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { color: #ffd23f; font-size: 1.5rem; }
  code { display: block; background: #000; padding: 1rem; border-radius: 8px; word-break: break-all; font-size: 1rem; user-select: all; }
  button { background: #ffd23f; color: #1a1a1a; border: 0; border-radius: 8px; padding: .75rem 1.25rem; font-size: 1rem; font-weight: 600; cursor: pointer; }
  .warn { background: #3a2f00; border-left: 4px solid #ffd23f; padding: .75rem 1rem; border-radius: 4px; }
</style></head><body><h1>🛒 fixerupper</h1>${body}</body></html>`;
}

const GONE = page('Link expired', '<p>This link has expired or has already been used. Key links only work once.</p>'
  + '<p>If you never saved your key, the world\'s creator can make a new one with <b>/world newkey</b> in Discord.</p>');

function createKeyServer(repo, { clientId = process.env.DISCORD_CLIENT_ID } = {}) {
  return http.createServer((req, res) => {
    const send = (status, html) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
      });
      res.end(html);
    };

    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/invite' && req.method === 'GET' && clientId) {
      res.writeHead(302, { Location: installUrl({ clientId, guildId: url.searchParams.get('guild') ?? undefined }), 'Cache-Control': 'no-store' });
      return res.end();
    }

    const match = /^\/key\/([A-Za-z0-9_-]{20,100})$/.exec(url.pathname);
    if (!match) return send(404, page('Not found', '<p>Nothing here.</p>'));
    const token = match[1];

    if (req.method === 'GET') {
      const info = peekKeyDelivery(repo, token);
      if (!info) return send(410, GONE);
      const world = repo.getWorldById(info.worldId);
      return send(200, page('Your key', `
        <p>This is the encryption key for <b>${escapeHtml(world?.name ?? 'your world')}</b>.</p>
        <p class="warn">You can only see it <b>once</b>. Have a password manager or a safe place ready before you continue.</p>
        <form method="post"><button type="submit">Reveal my key</button></form>`));
    }

    if (req.method === 'POST') {
      const claimed = claimKeyDelivery(repo, token);
      if (!claimed) return send(410, GONE);
      const world = repo.getWorldById(claimed.worldId);
      return send(200, page('Your key', `
        <p>Encryption key for <b>${escapeHtml(world?.name ?? 'your world')}</b>:</p>
        <code>${escapeHtml(claimed.privateKey)}</code>
        <p class="warn">Save this now. It won't be shown again, and fixerupper doesn't keep a copy.
        You'll need it to restore this world's backups.</p>`));
    }

    res.setHeader('Allow', 'GET, POST');
    return send(405, page('Not allowed', '<p>Method not allowed.</p>'));
  });
}

module.exports = { createKeyServer };
