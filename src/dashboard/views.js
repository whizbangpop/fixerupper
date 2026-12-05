// HTML pages for the dashboard, written as plain template strings so there is
// no template language to learn. Anything that came from a user (names, bios,
// descriptions) MUST go through esc() so it can't inject HTML or scripts.

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Dates from SQLite look like "2026-12-05 17:03:00" (UTC); Mongo gives Date objects.
function when(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(`${String(value).replace(' ', 'T')}Z`);
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

const csrfField = (csrf) => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;

function layout({ title, user, csrf, body, flash }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)} · fixerupper</title>
<link rel="icon" href="/static/logo-mark.svg">
<link rel="stylesheet" href="/static/style.css">
</head>
<body>
<header class="top">
  <a class="brand" href="/"><img src="/static/logo-mark.svg" alt="" width="36" height="36"><span>fixerupper</span></a>
  ${user ? `<nav>
    <a href="/">Roleplays</a>
    <a href="/restore">Restore</a>
    <a href="/invite">Add to server</a>
    <span class="who">${esc(user.globalName || user.username)}</span>
    <form method="post" action="/logout">${csrfField(csrf)}<button class="link">Log out</button></form>
  </nav>` : ''}
</header>
<main>
${flash ? `<p class="flash ${esc(flash.kind)}">${esc(flash.text)}</p>` : ''}
${body}
</main>
<footer>fixerupper is free software under the GNU AGPL v3. <a href="https://github.com/whizbangpop/fixerupper">Source code</a></footer>
</body>
</html>`;
}

function landing() {
  return `<section class="hero">
  <img src="/static/logo-mark.svg" alt="" width="120" height="120">
  <h1>fixerupper</h1>
  <p class="tagline">worlds, characters and stories, all in one trolley</p>
  <p class="actions"><a class="button" href="/login">Log in with Discord</a>
  <a class="button secondary" href="/invite">Add to your server</a></p>
</section>`;
}

function home({ servers }) {
  if (!servers.length) {
    return `<h1>Your roleplays</h1>
<p>fixerupper isn't in any of your servers yet, or you haven't joined one it's in.</p>
<p><a class="button" href="/invite">Add fixerupper to a server</a></p>`;
  }
  return `<h1>Your roleplays</h1>
${servers.map((s) => `<section class="card">
  <h2>${esc(s.name)}</h2>
  ${s.worlds.length ? `<table>
    <thead><tr><th>World</th><th>Characters</th><th>Yours</th><th>Created</th></tr></thead>
    <tbody>${s.worlds.map((w) => `<tr${w.my_character_count ? ' class="mine"' : ''}>
      <td><a href="/worlds/${w.id}">${esc(w.name)}</a></td>
      <td>${w.character_count}</td>
      <td>${w.my_character_count || ''}</td>
      <td>${esc(when(w.created_at))}</td>
    </tr>`).join('')}</tbody>
  </table>` : '<p class="muted">No worlds yet. Make one in Discord with <code>/world create</code>.</p>'}
</section>`).join('')}`;
}

function characterRow(c, { userId, activeId, csrf }) {
  const mine = c.owner_id === userId;
  return `<li class="character${mine ? ' mine' : ''}">
  <div>${c.avatar_url ? `<img class="avatar" src="${esc(c.avatar_url)}" alt="" width="40" height="40" referrerpolicy="no-referrer">` : ''}<strong>${esc(c.name)}</strong>${c.id === activeId ? ' <span class="pill">playing</span>' : ''}
    <span class="muted">${mine ? 'yours' : 'another player'}</span>
    ${c.needs_owner ? ' <span class="pill">imported, waiting for a player</span>' : ''}
    ${c.bio ? `<p>${esc(c.bio)}</p>` : ''}
    ${c.needs_owner && mine ? `<p class="muted">You're holding this character from an import. Hand it to its player in Discord with
      <code>/character assign</code>.</p>` : ''}</div>
  ${mine ? `<details><summary>Edit</summary>
    <form method="post" action="/characters/${c.id}/edit" class="stack">${csrfField(csrf)}
      <label>Name <input name="name" value="${esc(c.name)}" maxlength="64" required></label>
      <label>Bio <textarea name="bio" maxlength="1000" rows="3">${esc(c.bio)}</textarea></label>
      <label>Picture link <input name="avatar" type="url" value="${esc(c.avatar_url)}" maxlength="500" placeholder="https://..."></label>
      <button>Save</button>
    </form>
    <div class="row">
      ${c.id === activeId ? '' : `<form method="post" action="/characters/${c.id}/use">${csrfField(csrf)}<button class="secondary">Play as ${esc(c.name)}</button></form>`}
      <form method="post" action="/characters/${c.id}/delete">${csrfField(csrf)}<button class="danger">Delete</button></form>
    </div>
  </details>` : ''}
</li>`;
}

function channelRow(c, { world, canManage, csrf }) {
  return `<tr><td><a href="https://discord.com/channels/${esc(world.guild_id)}/${esc(c.channel_id)}">#${esc(c.name)}</a></td>
    <td>${c.message_count}</td>
    <td>${canManage ? `<details><summary>Change</summary>
      <form method="post" action="/worlds/${world.id}/channels/${esc(c.channel_id)}/rename" class="row">${csrfField(csrf)}
        <input name="name" value="${esc(c.name)}" maxlength="100" required aria-label="New name"><button class="secondary">Rename</button>
      </form>
      <form method="post" action="/worlds/${world.id}/channels/${esc(c.channel_id)}/delete" class="row">${csrfField(csrf)}
        <label><input type="checkbox" name="confirm" value="yes" required> Delete it from Discord (the story stays saved)</label>
        <button class="danger">Delete</button>
      </form>
    </details>` : ''}</td></tr>`;
}

function deleteWorldCard(world, { csrf, hasBackup }) {
  return `<section class="card danger-zone">
  <h2>Delete this world</h2>
  <p>fixerupper forgets its characters and saved story. This can't be undone.
  ${hasBackup ? 'Backups are kept, so it can be restored later with the world\'s key.'
    : '<strong>This world has no backup</strong>, so its story will be gone for good.'}</p>
  <details><summary>Delete ${esc(world.name)}…</summary>
    <form method="post" action="/worlds/${world.id}/delete" class="stack" autocomplete="off">${csrfField(csrf)}
      <label>Type the world's name to confirm <input name="confirmName" required placeholder="${esc(world.name)}"></label>
      <label><input type="checkbox" name="keepChannels" value="yes"> Keep its category and channels in Discord</label>
      <button class="danger">Delete world</button>
    </form>
  </details>
</section>`;
}

function world({ world, serverName, characters, activeId, channels, canManageChannels, canDelete, messageCount, backups, canBackUp, isCreator, userId, csrf }) {
  const last = backups.list[0];
  return `<p class="crumbs"><a href="/">Roleplays</a> / ${esc(serverName)}</p>
<h1>${esc(world.name)}</h1>
<p>${world.description ? esc(world.description) : '<span class="muted">No description.</span>'}</p>

<section class="card">
  <h2>Backups</h2>
  ${!backups.enabled ? '<p class="muted">Backups aren\'t set up on this bot.</p>'
    : last ? `<p>Last backup: <strong>${esc(when(last.createdAt))}</strong>
        (${last.counts.characters} characters, ${last.counts.channels ?? last.counts.sessions ?? 0} channels, ${last.counts.messages} messages)</p>`
      : '<p class="warn">This world has never been backed up.</p>'}
  ${!world.public_key ? '<p class="warn">This world has no encryption key yet, so it can\'t be backed up.</p>'
    : `<p class="muted">Encryption key ID: <code>${esc(world.key_id)}</code></p>`}
  ${isCreator ? `<details><summary>${world.public_key ? 'Lost your key? Make a new one' : 'Make an encryption key'}</summary>
    <p>You'll get a one-time link to your new private key. New backups use the new key;
    ${world.public_key ? '<strong>older backups still need the old key</strong>.' : 'keep it somewhere safe.'}</p>
    <form method="post" action="/worlds/${world.id}/newkey">${csrfField(csrf)}<button class="secondary">Make a new key</button></form>
  </details>` : ''}
  ${canBackUp && backups.enabled && world.public_key ? `
    <form method="post" action="/worlds/${world.id}/backups" class="spaced">${csrfField(csrf)}<button>Back up now</button></form>
    ${backups.list.length ? `<table>
      <thead><tr><th>When</th><th>Messages</th><th>Backup ID</th><th></th></tr></thead>
      <tbody>${backups.list.map((b) => `<tr>
        <td>${esc(when(b.createdAt))}</td><td>${b.counts.messages}</td><td><code>${esc(b._id)}</code></td>
        <td><a href="/restore?backup=${esc(b._id)}">Restore…</a></td></tr>`).join('')}</tbody>
    </table>` : ''}` : ''}
</section>

<section class="card">
  <h2>Characters</h2>
  <p class="muted">Messages you write in this world's channels are posted as the character you're playing.
    Start a message with <code>//</code> or <code>((</code> to talk out of character.</p>
  ${characters.length ? `<ul class="characters">${characters.map((c) => characterRow(c, { userId, activeId, csrf })).join('')}</ul>`
    : '<p class="muted">No characters yet.</p>'}
  ${activeId ? `<form method="post" action="/worlds/${world.id}/play-as-myself">${csrfField(csrf)}<button class="secondary">Write as myself instead</button></form>` : ''}
  <details class="new"><summary>New character</summary>
    <form method="post" action="/worlds/${world.id}/characters" class="stack">${csrfField(csrf)}
      <label>Name <input name="name" maxlength="64" required></label>
      <label>Bio <textarea name="bio" maxlength="1000" rows="3"></textarea></label>
      <label>Picture link <input name="avatar" type="url" maxlength="500" placeholder="https://..."></label>
      <button>Create</button>
    </form>
  </details>
</section>

<section class="card">
  <h2>Channels</h2>
  ${!world.category_id ? '<p class="warn">This world\'s category was deleted in Discord, so it has no channels.</p>' : ''}
  ${channels.length ? `<table>
    <thead><tr><th>Channel</th><th>Saved messages</th><th></th></tr></thead>
    <tbody>${channels.map((c) => channelRow(c, { world, canManage: canManageChannels, csrf })).join('')}</tbody>
  </table>` : '<p class="muted">No channels yet.</p>'}
  <p class="muted">${messageCount} messages saved in this world's log.</p>
  ${canManageChannels && world.category_id ? `<details class="new"><summary>New channel</summary>
    <form method="post" action="/worlds/${world.id}/channels" class="row">${csrfField(csrf)}
      <input name="name" maxlength="100" required placeholder="e.g. the-docks" aria-label="Channel name"><button>Add channel</button>
    </form>
  </details>` : ''}
</section>
${canDelete ? deleteWorldCard(world, { csrf, hasBackup: backups.list.length > 0 }) : ''}`;
}

function restore({ enabled, backupId, targets, recent, csrf }) {
  if (!enabled) return '<h1>Restore a backup</h1><p class="muted">Backups aren\'t set up on this bot.</p>';
  return `<h1>Restore a backup</h1>
<p>Restoring always makes a <strong>new</strong> world, so nothing is overwritten. You can restore into a
different server, for example if the old one is gone. You need the world's private key: the one
fixerupper sent its creator once, starting <code>fxu1_</code>.</p>
<section class="card">
  <form method="post" action="/restore" class="stack" autocomplete="off">${csrfField(csrf)}
    <label>Backup ID <input name="backupId" value="${esc(backupId)}" required pattern="[a-f0-9]{24}"></label>
    <label>Private key <textarea name="privateKey" rows="3" required spellcheck="false"></textarea></label>
    <label>Restore into
      ${targets.length ? `<select name="guildId" required>${targets.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select>`
        : '<em class="warn">You need Manage Server in a server fixerupper is in.</em>'}
    </label>
    <label>Name for the new world (optional) <input name="name" maxlength="64"></label>
    <button${targets.length ? '' : ' disabled'}>Restore</button>
  </form>
</section>
${recent.length ? `<section class="card"><h2>Recent backups in servers you manage</h2><table>
  <thead><tr><th>World</th><th>Server</th><th>When</th><th></th></tr></thead>
  <tbody>${recent.map((b) => `<tr><td>${esc(b.worldName)}</td><td>${esc(b.serverName)}</td><td>${esc(when(b.createdAt))}</td>
    <td><a href="/restore?backup=${esc(b._id)}">Use</a></td></tr>`).join('')}</tbody>
</table></section>` : ''}`;
}

function keyPage({ state, csrf, token, privateKey, worldName }) {
  if (state === 'gone') {
    return `<h1>This link has already been used or has expired</h1>
<p>Each key link works once. If you saved the key, you're all set. If not, ask in Discord for a new key for the world.</p>`;
  }
  if (state === 'login') {
    return `<h1>Your world key is waiting</h1>
<p>Log in with the Discord account this link was sent to.</p>
<a class="button" href="/login">Log in with Discord</a>`;
  }
  if (state === 'wrong-user') {
    return `<h1>This key isn't for you</h1>
<p>This link was sent to a different Discord account. Log out and log in as that account.</p>`;
  }
  if (state === 'ready') {
    return `<h1>Your key for ${esc(worldName)}</h1>
<p>You'll only see this once. When you press the button, the key is shown and the link stops working.</p>
<p>Have a password manager open so you can save it straight away.</p>
<form method="post" action="/key/${esc(token)}">${csrfField(csrf)}<button>Reveal key</button></form>`;
  }
  return `<h1>Your key for ${esc(worldName)}</h1>
<p class="warn"><strong>Save this now.</strong> It won't be shown again, and fixerupper doesn't keep a copy.
Without it, this world's backups can't be restored.</p>
<textarea class="key" rows="4" readonly>${esc(privateKey)}</textarea>`;
}

function error({ status, message }) {
  return `<h1>${status === 404 ? 'Not found' : 'Something went wrong'}</h1><p>${esc(message)}</p><p><a href="/">Back to your roleplays</a></p>`;
}

module.exports = { esc, when, layout, landing, home, world, restore, keyPage, error };
