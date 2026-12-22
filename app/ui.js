// Paperclip Pro screen: form, live conversation, votes, and the link between real events and neurons.
{
  const $ = (id) => document.getElementById(id);
  const token = document.querySelector('meta[name=token]').content;
  const api = (url, body) => fetch(url, { method: body ? 'POST' : 'GET', headers: { 'x-token': token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const SKILLS = ['Split goal', 'Choose agent', 'Run tasks', 'Merge work', 'Review', 'Vote', 'Rework', 'Safety check', 'Smart mode', 'Full control', 'AI plan', 'Fast cache', 'Transcript', 'Final answer', 'Save PDF'];
  const SHORT = { lead: 'Lead', speed: 'Speed', consensus: 'Votes', safety: 'Safety', integrator: 'Merge', router: 'Router', providers: 'Plans', subs: 'Subs', pdf: 'PDF', docs: 'Docs' };
  const WORD = { system: 'started', task: 'gives a task', result: 'result', approve: 'approves', reject: 'rejects', rework: 'rework', final: 'final answer', error: 'problem', review: 'review' };
  let agents = [], byId = {}, count = {}, running = false, used = [], t0 = 0, status = '';

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const nameOf = (id) => (byId[id] ? byId[id].name : id === 'system' ? 'Paperclip' : id === '*' ? 'everyone' : id);

  function light(label) {
    Scene.fire(label);
    used = [...used.filter((x) => x !== label), label].slice(-4);
    showUsing();
  }
  function showUsing() { $('using').textContent = running ? (status ? status + '. ' : '') + (used.length ? 'Using: ' + used.join(', ') : '') : status; }

  function setRunning(on) {
    running = on;
    $('stop').hidden = !on;
  }
  // idle = start screen, work = the team's panel, explore = only the neurons
  function setMode(m) {
    document.body.dataset.mode = m;
    $('more').textContent = m === 'explore' ? 'Back' : 'Explore the neurons';
    Scene.view(m, m === 'work' && innerWidth > 900 ? 446 : 0);
  }
  function grow() { const g = $('goal'); g.style.height = '40px'; g.style.height = Math.min(200, g.scrollHeight) + 'px'; }
  function vote(id, cls) { const b = $('v-' + id); if (b) { b.className = cls; b.title = nameOf(id) + ': ' + ({ approve: 'approved', reject: 'rejected', busy: 'working' }[cls] || 'waiting'); } }
  const allVotes = (cls) => agents.forEach((a) => vote(a.id, cls));

  function addMsg(m) {
    const feed = $('feed'), atEnd = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    const a = el('article', m.kind), head = el('div');
    head.append(el('b', '', nameOf(m.from)), ' ', el('span', 'k', WORD[m.kind] || m.kind));
    if (m.kind === 'task') head.append(' to ', el('b', '', nameOf(m.to)));
    a.append(head);
    if (m.text.length > 260) { const d = el('details'); d.append(el('summary', '', m.text.slice(0, 150).trim() + '... (show all)'), el('p', '', m.text)); a.append(d); } else a.append(el('p', '', m.text));
    feed.append(a);
    if (atEnd) feed.scrollTop = feed.scrollHeight;
  }

  function show(tab) {
    const ans = tab === 'answer';
    $('t1').setAttribute('aria-selected', !ans); $('t2').setAttribute('aria-selected', ans);
    $('feed').hidden = ans; $('votes').hidden = false; $('answer').hidden = !ans;
  }

  function onEvent(e) {
    if (e.type === 'hello') { // (re)connected: the server sends the whole run again
      count = {}; used = []; status = ''; setRunning(false); $('feed').replaceChildren(); $('foot').replaceChildren(); allVotes('');
      if (document.body.dataset.mode === 'work') setMode('idle');
      showUsing();
    } else if (e.type === 'start') {
      $('feed').replaceChildren(); $('foot').replaceChildren(); $('answer').firstChild.textContent = 'The answer shows here when the team finishes.'; show('talk');
      count = {}; used = []; t0 = performance.now(); allVotes(''); setRunning(true); setMode('work'); $('task').firstChild.textContent = e.goal; $('goal').value = e.goal; grow(); status = 'Starting';
      Scene.burst(); light('AI plan'); light(e.mode === 'full' ? 'Full control' : 'Smart mode');
    } else if (e.type === 'log') {
      if (e.text.startsWith('split')) { status = 'Splitting the goal'; light('Split goal'); vote('lead', 'busy'); }
      else if (e.text.startsWith('tasks')) { status = 'Working'; allVotes(''); light('Run tasks'); light('Fast cache'); }
      else if (e.text.startsWith('review')) { status = 'All 10 agents are reviewing'; allVotes('busy'); light('Review'); }
      else if (e.text.startsWith('consensus')) { status = 'Saving'; light('Safety check'); }
      showUsing();
    } else if (e.type === 'msg') {
      count[e.from] = (count[e.from] || 0) + 1; addMsg(e);
      if (byId[e.from]) light(nameOf(e.from));
      if (e.kind === 'task') { light('Choose agent'); vote(e.to, 'busy'); }
      else if (e.kind === 'approve' || e.kind === 'reject') { vote(e.from, e.kind); light('Vote'); }
      else if (e.kind === 'rework') { status = 'Someone said no. Fixing it'; light('Rework'); }
      else if (e.kind === 'result' && e.to === '*') { if (status.startsWith('Someone')) { status = 'All 10 agents are voting again'; allVotes('busy'); } light('Merge work'); }
      else if (e.kind === 'result' || e.kind === 'error') vote(e.from, '');
      else if (e.kind === 'final') { light('Final answer'); light('Transcript'); }
      showUsing(); showInfo(Scene.selected);
    } else if (e.type === 'done') {
      setRunning(false); $('answer').firstChild.textContent = e.final;
      status = e.approved ? 'All 10 agents approved' : 'Finished, but not everyone approved';
      const f = $('foot');
      f.append(el('span', '', `${status}. ${Math.round(e.ms / 1000)} s, ${e.calls} AI calls.`));
      if (e.pdf) { const a = el('a', '', 'Open PDF'); a.href = '/pdf?t=' + token; a.target = '_blank'; f.append(a); light('Save PDF'); }
      const c = el('button', '', 'Copy answer'); c.type = 'button';
      c.onclick = () => navigator.clipboard.writeText(e.final).then(() => { c.textContent = 'Copied'; }, () => { c.textContent = 'Could not copy'; });
      f.append(c, newTask()); show('answer'); showUsing();
    } else if (e.type === 'stopped' || e.type === 'failed') {
      setRunning(false); allVotes(''); status = e.type === 'stopped' ? 'Stopped' : 'Something went wrong';
      $('foot').append(el('span', '', e.type === 'stopped' ? 'You stopped the team. Nothing was saved.' : 'Problem: ' + e.text), newTask()); showUsing();
    }
  }

  function newTask() { const b = el('button', 'blue', 'New task'); b.type = 'button'; b.onclick = () => { $('goal').value = ''; grow(); setMode('idle'); $('goal').focus(); }; return b; }

  async function listen() {
    for (;;) {
      try {
        const res = await api('/events'); if (res.status === 403) { location.reload(); return; } if (!res.ok) throw new Error('closed');
        $('err').textContent = '';
        const r = res.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
        for (;;) {
          const { value, done } = await r.read(); if (done) break;
          buf += value; const lines = buf.split('\n'); buf = lines.pop();
          for (const l of lines) if (l) onEvent(JSON.parse(l));
        }
      } catch { /* the message below tells the user */ }
      $('err').textContent = 'Paperclip Pro is not running. Open Paperclip-Pro.cmd again.';
      await new Promise((f) => setTimeout(f, 3000));
    }
  }

  function showInfo(n) {
    const box = $('info'); box.hidden = !n; if (!n) return;
    const a = agents.find((x) => x.name === n.label), rows = [n.name + (n.label ? ' - ' + n.label : '')];
    if (a) rows.push('Model: ' + a.model, 'Messages: ' + (count[a.id] || 0)); else rows.push('Layer: ' + ['HL 1', 'Agents & skills', 'HL 2'][n.layer]);
    rows.push('Fired: ' + n.fired + ', links out: ' + n.out.length);
    box.replaceChildren(...rows.map((t) => el('div', '', t)));
  }
  // ---------- subscriptions ----------
  const HOW = {
    'codex-cli': ['ChatGPT', 'Uses your own ChatGPT plan through OpenAI\'s official Codex program.', 'npm install -g @openai/codex', 'codex'],
    'gemini-cli': ['Gemini', 'Uses your own Google account through Google\'s official Gemini program.', 'npm install -g @google/gemini-cli', 'gemini'],
    'anthropic-api': ['Claude API', 'Uses a Claude API key. This is billed for each use and is separate from your Claude plan. Do not type the key here. Only the name of the Windows setting that holds it is saved.'],
  };
  let plans = [], autoName = '';
  function setPlans(list, pick) {
    plans = list; const now = pick || $('provider').value;
    $('provider').replaceChildren(...list.map((p) => { const o = el('option', '', p.label + (p.missing ? ' (not ready)' : '')); o.value = p.id; return o; }));
    $('provider').value = list.some((p) => p.id === now) ? now : 'claude-cli';
    $('plans').replaceChildren(...list.filter((p) => p.kind !== 'fake').map((p) => {
      const row = el('div'), text = el('span', '', p.label);
      text.append(el('small', p.missing ? 'bad' : 'ok', p.missing ? 'Not ready. ' + p.missing : p.kind === 'anthropic-api' ? 'Key setting found (key not checked)' : 'Program found (sign-in not checked)')); row.append(text);
      if (p.saved) {
        const b = el('button', 'plain', 'Remove'); b.type = 'button';
        b.onclick = async () => {
          if (b.textContent === 'Remove') { b.textContent = 'Sure? Remove'; setTimeout(() => { b.textContent = 'Remove'; }, 4000); return; }
          await subCall('/subs/remove', { id: p.id });
        };
        row.append(b);
      }
      return row;
    }));
  }
  async function subCall(url, body) {
    $('subErr').textContent = '';
    try {
      const res = await api(url, body), d = await res.json();
      if (!res.ok) { $('subErr').textContent = d.error; return null; }
      setPlans(d.providers, d.id); return d;
    } catch { $('subErr').textContent = 'Paperclip Pro is not running. Open Paperclip-Pro.cmd again.'; return null; }
  }
  const kindNow = () => document.querySelector('[name=kind]:checked').value;
  function showKind() {
    const k = kindNow(), [name, text, install, run] = HOW[k], how = $('how');
    how.replaceChildren(el('p', '', text));
    if (install) { const p = el('p', ''); p.append('First time only: install it with ', el('code', '', install), ', then type ', el('code', '', run), ' and sign in there.'); how.append(p); }
    $('modelsBox').hidden = k === 'anthropic-api'; $('envBox').hidden = k !== 'anthropic-api'; $('subErr').textContent = '';
    if (!$('subName').value || $('subName').value === autoName) $('subName').value = autoName = 'My ' + name;
  }
  document.querySelectorAll('[name=kind]').forEach((r) => { r.onchange = showKind; });
  $('addSub').onclick = () => { showKind(); $('subs').showModal(); api('/info').then((r) => r.json()).then((d) => setPlans(d.providers)).catch(() => {}); };
  $('subClose').onclick = () => $('subs').close();
  $('subForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const d = await subCall('/subs/add', { kind: kindNow(), label: $('subName').value, models: $('subModels').value, envKey: $('subEnv').value });
    if (d) { $('subName').value = ''; $('subModels').value = ''; $('subSave').textContent = 'Added. It is selected now'; setTimeout(() => { $('subSave').textContent = 'Add subscription'; }, 2000); }
  });

  Scene.onSelect = showInfo;
  Scene.onTick = () => { $('stats').textContent = `signals ${Scene.signals} | fps ${Scene.fps}`; if (Scene.selected) showInfo(Scene.selected); };

  $('form').addEventListener('submit', async (ev) => {
    ev.preventDefault(); $('err').textContent = '';
    if (running) { setMode('work'); return; }
    const goal = $('goal').value.trim();
    if (!goal) { $('err').textContent = 'Type what the team should do first.'; $('goal').focus(); return; }
    try {
      const res = await api('/run', { goal, mode: $('mode').value, provider: $('provider').value, maxRounds: Number($('rounds').value) });
      if (!res.ok) $('err').textContent = (await res.json()).error;
    } catch { $('err').textContent = 'Paperclip Pro is not running. Open Paperclip-Pro.cmd again.'; }
  });
  $('t1').onclick = () => show('talk'); $('t2').onclick = () => show('answer');
  [['hl1', 0], ['hl2', 1]].forEach(([id, i]) => { $(id).onclick = () => { $(id).querySelector('span').textContent = Scene.nextAct(i); }; });
  $('stop').onclick = () => { api('/stop', {}).catch(() => {}); };
  let before = 'idle';
  const explore = () => {
    const now = document.body.dataset.mode;
    if (now === 'explore') setMode(running ? 'work' : before); else { before = now; setMode('explore'); }
  };
  const pause = () => {
    const off = Scene.pause(), t = off ? 'Play background' : 'Pause background';
    $('pause').title = t; $('pause').setAttribute('aria-label', t); $('pause').querySelector('path').setAttribute('d', off ? 'M3 1l10 6-10 6z' : 'M2 1h3.5v12H2zM8.5 1H12v12H8.5z');
  };
  $('more').onclick = explore; $('pause').onclick = pause; $('reset').onclick = Scene.reset;
  $('name').onclick = () => { if (running) setMode('work'); else setMode('idle'); };
  $('goal').addEventListener('input', grow);
  $('goal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
  addEventListener('resize', () => setMode(document.body.dataset.mode));
  setMode('idle');
  addEventListener('keydown', (e) => {
    if ($('subs').open || e.ctrlKey || e.metaKey || e.altKey || /TEXTAREA|SELECT|INPUT|BUTTON|A|SUMMARY/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); pause(); } else if (k === 'h') explore(); else if (k === 'r') Scene.reset(); else if (k === 'f') Scene.burst(); else if (k === '+' || k === '=') Scene.zoomBy(0.9); else if (k === '-') Scene.zoomBy(1.1);
  });

  api('/info').then((r) => r.json()).then((d) => {
    agents = d.agents; byId = Object.fromEntries(agents.map((a) => [a.id, a]));
    Scene.setLabels([...agents.map((a) => a.name), ...SKILLS]);
    setPlans(d.providers);
    $('votes').append(...agents.map((a) => { const b = el('button', '', SHORT[a.id] || a.name); b.type = 'button'; b.id = 'v-' + a.id; b.title = a.name; b.onclick = () => Scene.select(a.name); return b; }));
    listen();
  }).catch(() => { $('err').textContent = 'Could not load. Close this window and open Paperclip-Pro.cmd again.'; });
}
