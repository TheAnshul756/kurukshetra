// Avalon client. State-driven renderer over a WebSocket to the authoritative
// server. The client NEVER computes hidden info — it only draws what arrives.

// ---------------------------------------------------------------------------
// Static copy: How to play (per mode)
// ---------------------------------------------------------------------------
const HOWTO = {
  classic: {
    title: 'How to play',
    teams: 'Good vs Evil',
    lede: 'Everyone gets a secret role. Good wants quests to succeed. Evil secretly wants them to fail. First side to 3 quests is ahead — but the Assassin may get one last chance.',
    quest: [
      'The leader picks a team.',
      'Everyone votes on the team. If it is rejected, the next player leads.',
      'The chosen team secretly plays Success or Fail. Good must play Success.',
      'One Fail is enough to lose the quest. With 7 or more players, quest 4 needs two.',
    ],
    rejects: 'Five rejected teams in a row: Evil wins that quest.',
    sides: [
      ['Good side', [
        ['Merlin', 'knows the Evil players, except Mordred. Must stay hidden.'],
        ['Percival', 'sees two Merlins. One is really Morgana.'],
        ['Loyal Servant', 'knows nobody. Watch, discuss and vote wisely.'],
      ]],
      ['Evil side', [
        ['Assassin', 'gets the final guess at who Merlin is.'],
        ['Morgana', 'appears as Merlin to Percival.'],
        ['Mordred', 'hidden from Merlin.'],
        ['Oberon', 'blind. He doesn\'t know the other Evil players, and they don\'t know him.'],
        ['Minion', 'no special power.'],
      ]],
    ],
    evilNote: 'Except for Oberon, the Evil players know each other and their roles.',
    end: [
      '3 failed quests: Evil wins.',
      '3 successful quests: the Assassin guesses who Merlin is. Right → Evil wins. Wrong → Good wins.',
    ],
    remember: 'You can say anything about your role, true or false, but never show your screen.',
  },
  mahabharat: {
    title: 'How to play',
    teams: 'Pandavas vs Kauravas',
    lede: 'Everyone gets a secret character. The Pandavas want quests to succeed. The Kauravas secretly want them to fail. First side to 3 quests is ahead, but Duryodhan may get one last chance.',
    quest: [
      'The leader picks a team.',
      'Everyone votes on the team. If it is rejected, the next player leads.',
      'The chosen team secretly plays Success or Fail. Pandavas must play Success.',
      'One Fail is enough to lose the quest. With 7 or more players, quest 4 needs two.',
    ],
    rejects: 'Five rejected teams in a row: the Kauravas win that quest.',
    sides: [
      ['Pandava side', [
        ['Krishna', 'knows the Kauravas, except Karna. Must stay hidden.'],
        ['Arjun', 'sees two Krishnas. One is really Shakuni.'],
        ['Pandava', 'knows nobody. Watch, discuss and vote wisely.'],
      ]],
      ['Kaurava side', [
        ['Duryodhan', 'gets the final guess at who Krishna is.'],
        ['Shakuni', 'appears as Krishna to Arjun.'],
        ['Karna', 'hidden from Krishna.'],
        ['Dhritarashtra', 'blind. He doesn\'t know the other Kauravas, and they don\'t know him.'],
        ['Kaurava', 'no special power.'],
      ]],
    ],
    evilNote: 'Except for Dhritarashtra, the Kauravas know each other and their characters.',
    end: [
      '3 failed quests: the Kauravas win.',
      '3 successful quests: Duryodhan guesses who Krishna is. If he is right, the Kauravas win. If he is wrong, the Pandavas win.',
    ],
    remember: 'You can say anything about your character, true or false, but never show your screen.',
  },
};

// ---------------------------------------------------------------------------
// Client state
// ---------------------------------------------------------------------------
const S = {
  ws: null,
  connected: false,
  screen: 'landing',   // landing | howto | game
  pendingMode: 'classic',
  session: null,       // {roomCode, playerId, token}
  state: null,         // latest server view
  // local-only UI state
  teamPick: new Set(),
  roleRevealed: false,
  reconnectTimer: null,
};
// Per-browser session (default). A `?seat=<id>` URL param namespaces the key so
// several tabs in ONE browser act as distinct players — used only for testing;
// real players never pass it, so default behaviour is unchanged.
const _seat = new URLSearchParams(location.search).get('seat');
const SAVE_KEY = 'avalon.session' + (_seat ? '.' + _seat : '');

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
let toastTimer;
function toast(msg, isErr) {
  $toast.textContent = msg;
  $toast.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.className = 'toast'; }, 2600);
}
const h = (tag, attrs = {}, children = []) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const initials = (name) => name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}`);
  S.ws = ws;
  ws.onopen = () => {
    S.connected = true;
    if (S.session) send('rejoin', { ...S.session });
    render();
  };
  ws.onclose = () => {
    S.connected = false;
    render();
    // auto-reconnect
    clearTimeout(S.reconnectTimer);
    S.reconnectTimer = setTimeout(connect, 1200);
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    onMessage(m);
  };
}
function send(type, payload = {}) {
  if (S.ws && S.ws.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify({ type, ...payload }));
}

function onMessage(m) {
  switch (m.type) {
    case 'joined':
      S.session = { roomCode: m.roomCode, playerId: m.playerId, token: m.token };
      localStorage.setItem(SAVE_KEY, JSON.stringify(S.session));
      S.screen = 'game';
      break;
    case 'state':
      S.state = m.state;
      S.screen = 'game';
      // Clear team pick when leaving team building.
      if (m.state.phase !== 'teamBuilding') S.teamPick = new Set();
      break;
    case 'left':
      localStorage.removeItem(SAVE_KEY);
      S.session = null; S.state = null; S.screen = 'landing';
      break;
    case 'error':
      toast(m.message, true);
      if (m.fatal) {
        localStorage.removeItem(SAVE_KEY);
        S.session = null; S.state = null; S.screen = 'landing';
      }
      break;
  }
  render();
}

// Leave the current room. Clears local session immediately so the UI responds
// even if the socket is slow; the server also removes/marks the seat.
function leaveRoom(confirmMsg) {
  if (confirmMsg && !confirm(confirmMsg)) return;
  send('leave');
  localStorage.removeItem(SAVE_KEY);
  S.session = null; S.state = null; S.screen = 'landing';
  render();
}

// ---------------------------------------------------------------------------
// Landing
// ---------------------------------------------------------------------------
function screenLanding() {
  const urlRoom = new URLSearchParams(location.search).get('room');
  document.body.dataset.mode = S.pendingMode;

  const nameInput = h('input', { type: 'text', id: 'name', placeholder: 'Your name', maxlength: 24, value: localStorage.getItem('avalon.name') || '' });
  const codeInput = h('input', { type: 'text', id: 'code', placeholder: 'Room code', maxlength: 4, value: urlRoom ? urlRoom.toUpperCase() : '', style: 'text-transform:uppercase;letter-spacing:4px;font-family:var(--font-display)' });

  const modeBtn = (mode, label, sub) => h('button', {
    'aria-pressed': S.pendingMode === mode,
    onclick: () => { S.pendingMode = mode; render(); },
  }, [h('span', {}, label), h('span', { class: 'sub' }, sub)]);

  const nameVal = () => document.getElementById('name').value.trim();
  const remember = () => localStorage.setItem('avalon.name', nameVal());

  const doCreate = () => {
    if (!nameVal()) return toast('Enter your name', true);
    remember();
    send('createRoom', { name: nameVal(), mode: S.pendingMode });
  };
  const doJoin = () => {
    if (!nameVal()) return toast('Enter your name', true);
    const code = document.getElementById('code').value.trim().toUpperCase();
    if (code.length !== 4) return toast('Room codes are 4 letters', true);
    remember();
    send('joinRoom', { name: nameVal(), code });
  };

  // When arriving via a shared link (?room=CODE), lead with JOIN so nobody
  // accidentally spins up their own separate room.
  const joinFirst = !!urlRoom;

  const createBlock = [
    h('button', { class: joinFirst ? 'btn secondary' : 'btn', onclick: doCreate }, 'Create a new room'),
  ];
  let joinBlock;
  if (joinFirst) {
    codeInput.style.display = 'none'; // code is known from the link; keep it for its value
    joinBlock = [
      h('div', { class: 'banner info', style: 'text-align:center' }, `Joining room ${urlRoom.toUpperCase()}`),
      codeInput,
      h('button', { class: 'btn', onclick: doJoin }, `Join room ${urlRoom.toUpperCase()}`),
    ];
  } else {
    joinBlock = [
      h('label', { class: 'field' }, 'Room code'),
      codeInput,
      h('button', { class: 'btn secondary', onclick: doJoin }, 'Join room'),
    ];
  }

  return h('div', { class: 'fade-in' }, [
    h('div', { class: 'brand' }, [
      h('div', { class: 'crest' }, S.pendingMode === 'classic' ? '🜲' : '🪔'),
      h('h1', {}, 'Kurukshetra'),
      h('div', { class: 'tag' }, 'An Avalon-inspired game of hidden loyalty & betrayal'),
      h('div', { class: 'tag', style: 'font-size:.82rem;color:var(--faint)' }, '5–15 players · one device each'),
    ]),
    h('div', { class: 'panel stack' }, [
      h('div', { class: 'faint', style: 'text-align:center;margin-bottom:-4px' }, 'Choose a theme'),
      h('div', { class: 'mode-toggle' }, [
        modeBtn('classic', 'Classic', 'Merlin · Assassin'),
        modeBtn('mahabharat', 'Mahabharat', 'Krishna · Duryodhan'),
      ]),
      h('label', { class: 'field' }, 'Name'),
      nameInput,
      ...(joinFirst
        ? [...joinBlock, h('div', { class: 'divider' }, 'or'), ...createBlock]
        : [...createBlock, h('div', { class: 'divider' }, 'or join one'), ...joinBlock]),
    ]),
    h('div', { class: 'center', style: 'margin-top:16px' }, [
      h('button', { class: 'link-btn', onclick: () => { S.screen = 'howto'; render(); } }, 'How to play'),
    ]),
    !S.connected && h('div', { class: 'waiting' }, [h('span', { class: 'spinner' }), 'Connecting…']),
  ]);
}

// ---------------------------------------------------------------------------
// How to play
// ---------------------------------------------------------------------------
function screenHowto(backTo) {
  const mode = (S.state && S.state.mode) || S.pendingMode;
  document.body.dataset.mode = mode;
  const c = HOWTO[mode];
  return h('div', { class: 'fade-in howto' }, [
    h('div', { class: 'topnav' }, [
      h('button', { class: 'link-btn', onclick: () => { S.screen = backTo; render(); } }, '← Back'),
      h('div', { class: 'mode-badge', style: 'font-size:.7rem;color:var(--muted)' }, c.teams),
    ]),
    h('div', { class: 'panel' }, [
      h('h1', { style: 'color:var(--gold);font-size:1.8rem' }, c.title),
      h('p', { class: 'lede' }, c.lede),
      h('h3', {}, 'Each quest'),
      h('ol', { style: 'padding-left:18px' }, c.quest.map((q) => h('li', {}, q))),
      h('div', { class: 'banner warn', style: 'margin-top:10px' }, c.rejects),
      ...c.sides.map(([title, roles]) => h('div', {}, [
        h('h3', {}, title),
        h('ul', {}, roles.map(([r, d]) => h('li', { html: `<strong>${esc(r)}:</strong> ${esc(d)}` }))),
      ])),
      h('p', { class: 'faint' }, c.evilNote),
      h('h3', {}, 'How it ends'),
      h('ul', {}, c.end.map((e) => h('li', {}, e))),
      h('div', { class: 'banner info', style: 'margin-top:12px' }, c.remember),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Game screens (dispatch by phase)
// ---------------------------------------------------------------------------
function screenGame() {
  const st = S.state;
  if (!st) return h('div', { class: 'waiting' }, [h('span', { class: 'spinner' }), 'Loading game…']);
  document.body.dataset.mode = st.mode;

  switch (st.phase) {
    case 'lobby': return viewLobby(st);
    case 'roleReveal': return viewRoleReveal(st);
    case 'gameOver': return viewGameOver(st);
    default: return viewPlay(st);
  }
}

// ---- Lobby ----------------------------------------------------------------
let dragId = null;
function viewLobby(st) {
  const me = st.you;
  const isHost = me.isHost;
  const sp = st.setupPreview;

  const shareLink = `${location.origin}${location.pathname}?room=${st.code}`;

  // Seating list
  const seatRows = st.order.map((pid, i) => {
    const p = st.players.find((x) => x.id === pid);
    const chips = [
      p.isHost && h('span', { class: 'chip host' }, 'Host'),
      p.isYou && h('span', { class: 'chip you' }, 'You'),
      !p.connected && h('span', { class: 'chip off' }, 'offline'),
    ].filter(Boolean);
    const controls = isHost ? h('div', { class: 'moves' }, [
      h('button', { onclick: () => send('movePlayer', { playerId: pid, direction: 'up' }), disabled: i === 0, title: 'Move up' }, '↑'),
      h('button', { onclick: () => send('movePlayer', { playerId: pid, direction: 'down' }), disabled: i === st.order.length - 1, title: 'Move down' }, '↓'),
      !p.isYou && h('button', { class: 'kick', onclick: () => send('removePlayer', { playerId: pid }), title: 'Remove' }, '×'),
    ].filter(Boolean)) : null;

    const row = h('div', {
      class: 'seat', draggable: isHost,
      ondragstart: isHost ? (e) => { dragId = pid; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; } : null,
      ondragend: isHost ? () => { dragId = null; row.classList.remove('dragging'); document.querySelectorAll('.seat').forEach(s=>s.classList.remove('dragover')); } : null,
      ondragover: isHost ? (e) => { e.preventDefault(); row.classList.add('dragover'); } : null,
      ondragleave: isHost ? () => row.classList.remove('dragover') : null,
      ondrop: isHost ? (e) => {
        e.preventDefault(); row.classList.remove('dragover');
        if (!dragId || dragId === pid) return;
        const order = st.order.slice();
        const from = order.indexOf(dragId); order.splice(from, 1);
        order.splice(order.indexOf(pid) + (from < i ? 1 : 0), 0, dragId);
        send('reorder', { order });
      } : null,
    }, [
      h('span', { class: 'num' }, i + 1),
      h('span', { class: 'pname' }, p.name),
      ...chips,
      controls,
    ]);
    return row;
  });

  // Setup preview
  const setupPanel = h('div', { class: 'panel stack' }, [
    h('h3', {}, 'Setup'),
    sp.valid ? h('div', { class: 'stack' }, [
      sp.experimental && h('div', { class: 'banner warn' }, '⚗ Experimental setup (11+ players) — unofficial balance.'),
      h('div', {}, [
        h('div', { class: 'faint', style: 'margin-bottom:4px' }, `${sp.good} ${teamLabel(st.mode,'good')} · ${sp.evil} ${teamLabel(st.mode,'evil')}`),
        h('div', { class: 'pill-row' }, sp.roles.map((r) =>
          h('span', { class: 'rpill ' + (r.evil ? 'evil' : 'good') }, `${r.name}${r.count > 1 ? ' ×' + r.count : ''}`))),
      ]),
      h('div', {}, [
        h('div', { class: 'faint', style: 'margin:8px 0 4px' }, 'Team size per quest'),
        h('div', { class: 'quest-sizes' }, sp.teams.map((t, qi) =>
          h('div', { class: 'qs' + (sp.fourthQuestTwoFails && qi === 3 ? ' two' : '') }, [
            h('div', { class: 'n' }, t), h('div', { class: 'l' }, 'Q' + (qi + 1)),
          ]))),
        sp.fourthQuestTwoFails && h('div', { class: 'faint', style: 'margin-top:4px' }, '×2 = quest 4 needs two Fails'),
      ]),
    ]) : h('div', { class: 'banner err' }, sp.error),

    isHost && h('div', { class: 'toggle-line' }, [
      h('div', {}, [h('div', { style: 'font-weight:600' }, 'Use recommended setup'), h('div', { class: 'faint' }, 'Auto-balances as players join')]),
      labelSwitch(st.useRecommended, (v) => send('setUseRecommended', { flag: v })),
    ]),
    isHost && !st.useRecommended && customEditor(st),
  ].filter(Boolean));

  return h('div', { class: 'fade-in stack' }, [
    h('div', { class: 'topnav' }, [
      h('div', { style: 'display:flex;align-items:center;gap:8px' }, [
        h('div', { class: 'rc', style:'font-family:var(--font-display);color:var(--gold);letter-spacing:2px' }, 'Kurukshetra'),
        h('span', { class: 'mode-badge' }, st.mode === 'classic' ? 'Classic' : 'Mahabharat'),
      ]),
      h('div', { style: 'display:flex;align-items:center;gap:8px' }, [
        h('button', { class: 'link-btn', style: 'padding:2px 4px', onclick: () => { S.screen = 'howto'; render(); } }, 'Rules'),
        h('button', { class: 'link-btn', style: 'padding:2px 4px;color:var(--muted)', onclick: () => leaveRoom() }, 'Leave'),
      ]),
    ]),

    h('div', { class: 'panel stack' }, [
      h('div', { class: 'faint' }, 'Room code — share it with your group'),
      h('div', { class: 'code-box' }, [
        h('span', { class: 'code' }, st.code),
        h('button', { class: 'btn sm secondary', onclick: () => copy(shareLink) }, 'Copy link'),
      ]),
    ]),

    h('div', { class: 'panel stack' }, [
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
        h('h3', {}, `Seating (${st.order.length})`),
        h('span', { class: 'faint' }, `${st.minPlayers}–${st.maxPlayers} players`),
      ]),
      isHost && h('div', { class: 'faint' }, 'Drag, or use ↑ ↓, to match your real seating order.'),
      h('div', { class: 'players' }, seatRows),
    ]),

    setupPanel,

    isHost
      ? h('div', { class: 'sticky-actions' }, [
          h('button', {
            class: 'btn', disabled: !sp.valid,
            onclick: () => send('startGame'),
          }, sp.valid ? 'Start game' : (st.order.length < st.minPlayers ? `Need ${st.minPlayers - st.order.length} more player${st.minPlayers-st.order.length===1?'':'s'}` : 'Fix setup to start')),
        ])
      : h('div', { class: 'waiting' }, [h('span', { class: 'dotpulse' }, [h('i'), h('i'), h('i')]), 'Waiting for host to start…']),
  ]);
}

function customEditor(st) {
  const c = st.custom || { percival: true, morgana: true, mordred: false, oberon: false, minions: 0 };
  const sp = st.setupPreview;
  const set = (patch) => send('setCustom', { custom: { ...c, ...patch } });
  return h('div', { class: 'panel', style: 'background:var(--bg)' }, [
    h('div', { class: 'faint', style: 'margin-bottom:6px' }, 'Merlin and the Assassin are always in play.'),
    toggleLine('Percival', c.percival, (v) => set({ percival: v })),
    toggleLine('Morgana', c.morgana, (v) => set({ morgana: v })),
    toggleLine('Mordred', c.mordred, (v) => set({ mordred: v })),
    toggleLine('Oberon', c.oberon, (v) => set({ oberon: v })),
    h('div', { class: 'toggle-line' }, [
      h('div', { style: 'font-weight:600' }, 'Extra minions'),
      h('div', { class: 'stepper' }, [
        h('button', { onclick: () => set({ minions: Math.max(0, c.minions - 1) }) }, '−'),
        h('span', { style: 'min-width:16px;text-align:center;font-weight:700' }, c.minions),
        h('button', { onclick: () => set({ minions: c.minions + 1 }) }, '+'),
      ]),
    ]),
    !sp.valid && h('div', { class: 'banner err', style: 'margin-top:8px' }, sp.error),
  ]);
}
function toggleLine(label, val, onChange) {
  return h('div', { class: 'toggle-line' }, [h('div', { style: 'font-weight:600' }, label), labelSwitch(val, onChange)]);
}
function labelSwitch(val, onChange) {
  const input = h('input', { type: 'checkbox', onchange: (e) => onChange(e.target.checked) });
  input.checked = val;
  return h('label', { class: 'switch' }, [input, h('span', { class: 'track' })]);
}

// ---- Role reveal ----------------------------------------------------------
function viewRoleReveal(st) {
  const r = st.yourRole;
  const card = h('div', { class: 'hold-card' + (S.roleRevealed ? ' revealed' : ''), id: 'holdcard' }, [
    h('div', { class: 'veil' }, [
      h('div', { class: 'lock' }, '🔒'),
      h('div', { class: 'hint' }, 'Press and hold to see your role'),
      h('div', { class: 'fingers' }, '👆'),
      h('div', { class: 'faint' }, 'Keep it hidden from others'),
    ]),
    h('div', { class: 'role-inner' }, [
      h('div', { class: 'role-team' }, r.teamName),
      h('div', { class: 'role-name ' + (r.isEvil ? 'evil' : 'good') }, r.roleName),
      r.orderNumber != null && h('div', { class: 'role-order' }, `Your number: ${r.orderNumber}`),
      r.sees.length > 0 && h('div', { class: 'sees-list' }, r.sees.map((s) =>
        h('div', { class: 's' }, [
          h('span', { class: 'nm' }, s.name),
          h('span', { style: 'display:flex;gap:6px;align-items:center' }, [
            s.orderNumber != null && h('span', { class: 'on' }, '#' + s.orderNumber),
            h('span', { class: 'lb' }, s.label),
          ].filter(Boolean)),
        ]))),
      r.note && h('div', { class: 'role-note' }, r.note),
    ]),
  ]);
  bindHold(card);

  return h('div', { class: 'fade-in role-stage stack' }, [
    h('div', { class: 'center' }, [
      h('h2', { style: 'color:var(--gold)' }, 'Your secret role'),
      h('div', { class: 'faint' }, 'Only you can see this. Reopen it anytime during the game.'),
    ]),
    card,
    h('div', {}, [
      st.youReady
        ? h('div', { class: 'waiting' }, [h('span', { class: 'dotpulse' }, [h('i'), h('i'), h('i')]), `Ready — ${st.readyCount}/${st.players.length} players ready`])
        : h('button', { class: 'btn', onclick: () => send('ready') }, `I've seen my role (${st.readyCount}/${st.players.length})`),
      st.you.isHost && h('button', { class: 'btn secondary', style: 'margin-top:8px', onclick: () => send('startQuests') }, 'Start quests now'),
    ].filter(Boolean)),
  ]);
}

function bindHold(card) {
  const reveal = (on) => { S.roleRevealed = on; card.classList.toggle('revealed', on); };
  const down = (e) => { e.preventDefault(); reveal(true); };
  const up = () => reveal(false);
  card.addEventListener('pointerdown', down);
  card.addEventListener('pointerup', up);
  card.addEventListener('pointerleave', up);
  card.addEventListener('pointercancel', up);
  // keep revealed only while holding
}

// ---- In-game play (HUD + phase body) --------------------------------------
function viewPlay(st) {
  return h('div', { class: 'fade-in hud' }, [
    hudTop(st),
    hudScore(st),
    hudQuests(st),
    hudRejection(st),
    phaseBody(st),
    circle(st),
    voteHistory(st),
    roleReopen(st),
  ].filter(Boolean));
}

function hudTop(st) {
  return h('div', { class: 'topbar' }, [
    h('div', { class: 'rc' }, st.code),
    h('div', { style: 'display:flex;gap:6px;align-items:center' }, [
      h('span', { class: 'mode-badge' }, st.mode === 'classic' ? 'Classic' : 'Mahabharat'),
      h('button', { class: 'link-btn', style:'padding:2px 6px', onclick: () => { S.screen = 'howto'; render(); } }, 'Rules'),
      h('button', { class: 'link-btn', style:'padding:2px 6px;color:var(--muted)', onclick: () => leaveRoom('Leave the game? Your seat stays until the game ends, but you won\'t be able to act.') }, 'Leave'),
    ]),
  ]);
}
function hudScore(st) {
  return h('div', { class: 'scoreboard' }, [
    h('div', { class: 'score-card good' }, [h('div', { class: 'lab' }, teamLabel(st.mode,'good')), h('div', { class: 'val' }, st.score.good)]),
    h('div', { class: 'score-card evil' }, [h('div', { class: 'lab' }, teamLabel(st.mode,'evil')), h('div', { class: 'val' }, st.score.evil)]),
  ]);
}
function hudQuests(st) {
  const results = {};
  for (const r of st.questResults) results[r.quest] = r;
  const teams = st.round.teams;
  return h('div', { class: 'quest-track' }, teams.map((size, i) => {
    const q = i + 1; const r = results[q];
    let cls = 'qnode';
    if (r) cls += r.result === 'success' ? ' success' : (r.result === 'failedByRejection' ? ' fail rej' : ' fail');
    else if (q === st.round.questNumber) cls += ' current';
    const twoFails = st.round.fourthQuestTwoFails && q === 4;
    return h('div', { class: cls, title: r ? labelResult(r) : `Quest ${q}` }, [
      twoFails && h('span', { class: 'twof' }, '2'),
      h('span', { class: 'qsz' }, r ? (r.result === 'success' ? '✓' : '✕') : size),
      h('span', { class: 'qlab' }, r && r.result === 'failedByRejection' ? 'rejected' : 'Q' + q),
    ].filter(Boolean));
  }));
}
function labelResult(r) {
  if (r.result === 'success') return `Quest ${r.quest}: success`;
  if (r.result === 'failedByRejection') return `Quest ${r.quest}: failed by rejection`;
  return `Quest ${r.quest}: failed (${r.fails} fail${r.fails===1?'':'s'})`;
}
function hudRejection(st) {
  const n = st.round.rejectionCount;
  return h('div', {}, [
    st.round.isFinalVote && h('div', { class: 'banner err', style: 'margin-bottom:8px' },
      '⚠ Final vote — if this team is rejected, ' + teamLabel(st.mode,'evil') + ' win this quest.'),
    h('div', { class: 'rej-track' }, [
      h('span', { class: 'faint', style: 'font-size:.72rem' }, 'Rejections'),
      h('div', { class: 'rej-dots' }, [0,1,2,3,4].map((i) =>
        h('div', { class: 'rdot' + (i < n ? (i === 4 ? ' danger' : ' filled') : '') }))),
    ]),
  ].filter(Boolean));
}

function phaseBody(st) {
  switch (st.phase) {
    case 'teamBuilding': return bodyTeamBuilding(st);
    case 'voting': return bodyVoting(st);
    case 'voteReveal': return bodyVoteReveal(st);
    case 'questPlay': return bodyQuestPlay(st);
    case 'questReveal': return bodyQuestReveal(st);
    case 'assassin': return bodyAssassin(st);
    default: return null;
  }
}

function bodyTeamBuilding(st) {
  const amLeader = st.round.leaderId === st.you.id;
  const need = st.round.teamSize;
  if (!amLeader) {
    return h('div', { class: 'panel prompt' }, [
      h('div', { class: 'big' }, `${st.round.leaderName} is choosing`),
      h('div', { class: 'muted' }, `a team of ${need} for quest ${st.round.questNumber}`),
      h('div', { class: 'waiting' }, [h('span', { class: 'dotpulse' }, [h('i'), h('i'), h('i')]), 'Waiting…']),
    ]);
  }
  const picks = st.players.map((p) => {
    const sel = S.teamPick.has(p.id);
    const full = S.teamPick.size >= need && !sel;
    return h('div', {
      class: 'pick' + (sel ? ' sel' : '') + (full ? ' disabled' : ''),
      onclick: () => { if (sel) S.teamPick.delete(p.id); else if (S.teamPick.size < need) S.teamPick.add(p.id); render(); },
    }, [h('span', { class: 'tick' }, sel ? '✓' : ''), h('span', {}, p.name + (p.isYou ? ' (you)' : ''))]);
  });
  return h('div', { class: 'panel stack' }, [
    h('div', { class: 'prompt' }, [
      h('div', { class: 'big' }, 'You lead quest ' + st.round.questNumber),
      h('div', { class: 'muted' }, `Choose ${need} players (${S.teamPick.size}/${need})`),
    ]),
    h('div', { class: 'select-grid' }, picks),
    h('button', { class: 'btn', disabled: S.teamPick.size !== need, onclick: () => send('proposeTeam', { members: [...S.teamPick] }) },
      'Propose team'),
  ]);
}

function bodyVoting(st) {
  const v = st.voting;
  return h('div', { class: 'panel stack' }, [
    h('div', { class: 'prompt' }, [
      h('div', { class: 'big' }, `${v.leaderName}'s team`),
      h('div', { class: 'pill-row', style: 'justify-content:center;margin-top:6px' }, v.team.map((t) => h('span', { class: 'rpill' }, t.name))),
    ]),
    st.round.isFinalVote && h('div', { class: 'banner err' }, '⚠ Final vote — rejection means ' + teamLabel(st.mode,'evil') + ' win this quest.'),
    v.youVoted
      ? h('div', { class: 'waiting' }, [h('span', { class: 'spinner' }), `Vote cast — ${v.votedCount}/${v.total} in`])
      : h('div', { class: 'btn-row' }, [
          h('button', { class: 'btn good', onclick: () => send('vote', { vote: 'approve' }) }, '👍 Approve'),
          h('button', { class: 'btn evil', onclick: () => send('vote', { vote: 'reject' }) }, '👎 Reject'),
        ]),
  ].filter(Boolean));
}

function bodyVoteReveal(st) {
  const v = st.voteReveal;
  return h('div', { class: 'panel stack' }, [
    h('div', { class: 'verdict ' + (v.approved ? 'approved' : 'rejected') }, v.approved ? 'Team approved' : 'Team rejected'),
    h('div', { class: 'center faint' }, `${v.approvals} approve · ${v.rejections} reject`),
    h('div', { class: 'vote-grid' }, v.votes.map((e) =>
      h('div', { class: 'vrow' }, [h('span', {}, e.name), h('span', { class: 'vb ' + e.vote }, e.vote === 'approve' ? 'Approve' : 'Reject')]))),
    st.you.isHost && h('button', { class: 'btn secondary', onclick: () => send('skipReveal') }, 'Continue'),
  ].filter(Boolean));
}

function bodyQuestPlay(st) {
  const q = st.questPlay;
  if (!q.onTeam) {
    return h('div', { class: 'panel prompt' }, [
      h('div', { class: 'big' }, 'Quest in progress'),
      h('div', { class: 'muted' }, 'The team is playing their cards'),
      h('div', { class: 'waiting' }, [h('span', { class: 'spinner' }), `${q.playedCount}/${q.teamSize} played`]),
    ]);
  }
  if (q.youPlayed) {
    return h('div', { class: 'panel prompt' }, [
      h('div', { class: 'big' }, 'Card locked in'),
      h('div', { class: 'waiting' }, [h('span', { class: 'spinner' }), `${q.playedCount}/${q.teamSize} played`]),
    ]);
  }
  const canFail = st.yourRole.canFail;
  return h('div', { class: 'panel stack' }, [
    h('div', { class: 'prompt' }, [h('div', { class: 'big' }, 'You are on the quest'), h('div', { class: 'muted' }, 'Play your card secretly')]),
    h('div', { class: 'btn-row' }, [
      h('button', { class: 'btn good', onclick: () => send('playCard', { card: 'success' }) }, '✦ Success'),
      canFail
        ? h('button', { class: 'btn evil', onclick: () => send('playCard', { card: 'fail' }) }, '☠ Fail')
        : h('button', { class: 'btn', disabled: true, title: 'Good must play Success' }, 'Fail (locked)'),
    ]),
    !canFail && h('div', { class: 'faint center' }, 'Good players can only play Success.'),
  ].filter(Boolean));
}

function bodyQuestReveal(st) {
  const q = st.questReveal;
  return h('div', { class: 'panel stack center' }, [
    h('div', { class: 'verdict ' + (q.success ? 'approved' : 'rejected') }, q.success ? `Quest ${q.quest} succeeds` : `Quest ${q.quest} fails`),
    h('div', { style: 'font-family:var(--font-display);font-size:2.4rem;color:' + (q.fails ? 'var(--evil)' : 'var(--good)') },
      q.fails === 0 ? 'No fails' : `${q.fails} Fail${q.fails === 1 ? '' : 's'}`),
    q.failsNeeded > 1 && h('div', { class: 'faint' }, `(needed ${q.failsNeeded} to fail)`),
    st.you.isHost && h('button', { class: 'btn secondary', onclick: () => send('skipReveal') }, 'Continue'),
  ].filter(Boolean));
}

function bodyAssassin(st) {
  const a = st.assassin;
  if (!a.youAreAssassin) {
    return h('div', { class: 'panel prompt' }, [
      h('div', { class: 'big', style: 'color:var(--evil)' }, 'The Assassin strikes'),
      h('div', { class: 'muted' }, `${a.assassinName} is choosing who ${roleWord(st.mode,'merlin')} is`),
      h('div', { class: 'waiting' }, [h('span', { class: 'dotpulse' }, [h('i'), h('i'), h('i')]), 'Hold your breath…']),
    ]);
  }
  return h('div', { class: 'panel stack' }, [
    h('div', { class: 'prompt' }, [
      h('div', { class: 'big', style: 'color:var(--evil)' }, 'Good completed 3 quests'),
      h('div', { class: 'muted' }, `Guess who ${roleWord(st.mode,'merlin')} is. Correct, and ${teamLabel(st.mode,'evil')} steal the win.`),
    ]),
    h('div', { class: 'select-grid' }, a.candidates.map((p) =>
      h('div', { class: 'pick', onclick: () => {
        if (confirm(`Accuse ${p.name} of being ${roleWord(st.mode,'merlin')}?`)) send('assassinGuess', { targetId: p.id });
      } }, [h('span', { class: 'tick' }, '🎯'), h('span', {}, p.name)]))),
  ]);
}

// ---- seating circle -------------------------------------------------------
function circle(st) {
  const n = st.order.length;
  const onTeam = new Set();
  if (st.phase === 'questPlay' && st.questPlay) st.questPlay.team.forEach((t) => onTeam.add(t.id));
  if (st.phase === 'voting' && st.voting) st.voting.team.forEach((t) => onTeam.add(t.id));
  if (st.phase === 'voteReveal' && st.proposal) { /* handled via team names only */ }

  const nodes = st.order.map((pid, i) => {
    const p = st.players.find((x) => x.id === pid);
    const angle = (i / n) * 2 * Math.PI - Math.PI / 2;
    const R = 42; // percent radius
    const x = 50 + R * Math.cos(angle);
    const y = 50 + R * Math.sin(angle);
    const isLeader = st.round.leaderId === pid;
    const isNext = st.round.nextLeaderId === pid;
    let cls = 'pnode';
    if (isLeader) cls += ' leader';
    else if (isNext) cls += ' next';
    if (onTeam.has(pid)) cls += ' onteam';
    if (p.isYou) cls += ' you';
    return h('div', { class: cls, style: `left:${x}%;top:${y}%` }, [
      isLeader && h('span', { class: 'crown' }, '👑'),
      h('div', { class: 'avatar' }, [initials(p.name), !p.connected && h('span', { class: 'offdot' })]),
      h('div', { class: 'pn-name' }, p.name),
    ].filter(Boolean));
  });

  return h('div', { class: 'panel' }, [
    h('div', { class: 'circle-wrap' }, [
      h('div', { class: 'circle-center' }, [
        h('div', { class: 'cc-lab' }, 'Leads next'),
        h('div', { class: 'cc-name' }, st.round.nextLeaderName),
      ]),
      ...nodes,
    ]),
    h('div', { class: 'center faint', style:'margin-top:4px' }, '👑 current leader · blue ring = next'),
  ]);
}

// ---- vote history ---------------------------------------------------------
function voteHistory(st) {
  if (!st.voteHistory.length) return null;
  const rows = st.voteHistory.slice().reverse().map((e) =>
    h('div', { class: 'vh-row' }, [
      h('div', { class: 'q' }, 'Q' + e.quest),
      h('div', { class: 'meta' }, [
        h('div', { style: 'font-weight:600' }, `${e.leaderName} · ${e.team.join(', ')}`),
        h('div', { class: 'faint' }, e.votes.filter(v=>v.vote==='approve').map(v=>v.name).join(', ') || 'none approved'),
      ]),
      h('span', { class: 'res ' + e.result }, e.result),
    ]));
  return h('details', { class: 'collapse' }, [
    h('summary', {}, `Vote history (${st.voteHistory.length})`),
    h('div', { class: 'body vh' }, rows),
  ]);
}

// ---- reopen role ----------------------------------------------------------
function roleReopen(st) {
  if (!st.yourRole) return null;
  const r = st.yourRole;
  return h('details', { class: 'collapse' }, [
    h('summary', {}, 'My secret role'),
    h('div', { class: 'body' }, [
      h('div', { class: 'faint', style: 'margin-bottom:8px' }, 'Press and hold the card. Keep it hidden.'),
      (() => {
        const card = h('div', { class: 'hold-card', style: 'min-height:260px' }, [
          h('div', { class: 'veil' }, [h('div', { class: 'lock' }, '🔒'), h('div', { class: 'hint' }, 'Hold to reveal'), h('div', { class: 'fingers' }, '👆')]),
          h('div', { class: 'role-inner' }, [
            h('div', { class: 'role-team' }, r.teamName),
            h('div', { class: 'role-name ' + (r.isEvil ? 'evil' : 'good') }, r.roleName),
            r.orderNumber != null && h('div', { class: 'role-order' }, `Your number: ${r.orderNumber}`),
            r.sees.length > 0 && h('div', { class: 'sees-list' }, r.sees.map((s) =>
              h('div', { class: 's' }, [h('span', { class: 'nm' }, s.name), h('span', { style:'display:flex;gap:6px;align-items:center' }, [
                s.orderNumber != null && h('span', { class: 'on' }, '#' + s.orderNumber), h('span', { class: 'lb' }, s.label)].filter(Boolean))]))),
            r.note && h('div', { class: 'role-note' }, r.note),
          ]),
        ]);
        bindHold(card);
        return card;
      })(),
    ]),
  ]);
}

// ---- Game over ------------------------------------------------------------
function viewGameOver(st) {
  const g = st.gameOver;
  const rows = st.order.map((pid) => g.roles.find((r) => r.id === pid)).map((r) => {
    const tags = [
      r.id === g.merlinId && h('span', { class: 'tag2 merlin' }, roleWord(st.mode,'merlin')),
      r.id === g.assassinTargetId && h('span', { class: 'tag2 target' }, 'accused'),
    ].filter(Boolean);
    return h('div', { class: 'reveal-row ' + r.team }, [
      h('div', { class: 'avatar', style: 'width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:var(--panel-2);font-weight:700;font-size:.8rem;flex:none' }, initials(r.name)),
      h('span', { class: 'nm' }, r.name),
      ...tags,
      h('span', { class: 'rl' }, r.roleName),
    ]);
  });

  let reason = '';
  if (g.assassinTargetId) {
    reason = g.winner === 'evil'
      ? `The Assassin found ${roleWord(st.mode,'merlin')}: ${g.assassinTargetName}.`
      : `The Assassin missed — accused ${g.assassinTargetName}.`;
  } else {
    reason = `${st.score.evil} quests failed.`;
  }

  return h('div', { class: 'fade-in stack' }, [
    h('div', { class: 'result-hero ' + g.winner }, [
      h('div', { class: 'crown' }, g.winner === 'good' ? '🏆' : '🗡'),
      h('div', { class: 'who' }, g.winnerName + ' win'),
      h('div', { class: 'muted' }, reason),
    ]),
    h('div', { class: 'scoreboard' }, [
      h('div', { class: 'score-card good' }, [h('div', { class: 'lab' }, teamLabel(st.mode,'good')), h('div', { class: 'val' }, st.score.good)]),
      h('div', { class: 'score-card evil' }, [h('div', { class: 'lab' }, teamLabel(st.mode,'evil')), h('div', { class: 'val' }, st.score.evil)]),
    ]),
    h('div', { class: 'panel stack' }, [h('h3', {}, 'All roles revealed'), h('div', { class: 'reveal-list' }, rows)]),
    voteHistory(st),
    st.you.isHost
      ? h('div', { class: 'sticky-actions stack' }, [
          h('button', { class: 'btn', onclick: () => send('rematch') }, 'Play again (same players)'),
          h('button', { class: 'btn ghost', onclick: () => leaveRoom() }, 'Leave room'),
        ])
      : h('div', { class: 'stack' }, [
          h('div', { class: 'waiting' }, [h('span', { class: 'dotpulse' }, [h('i'), h('i'), h('i')]), 'Waiting for host to start a rematch…']),
          h('button', { class: 'btn ghost', onclick: () => leaveRoom() }, 'Leave room'),
        ]),
  ]);
}

// ---------------------------------------------------------------------------
// helpers for mode words
// ---------------------------------------------------------------------------
function teamLabel(mode, side) {
  return mode === 'mahabharat' ? (side === 'good' ? 'Pandavas' : 'Kauravas') : (side === 'good' ? 'Good' : 'Evil');
}
function roleWord(mode, which) {
  const map = { merlin: { classic: 'Merlin', mahabharat: 'Krishna' } };
  return map[which][mode] || map[which].classic;
}
function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast('Link copied')).catch(() => toast(text));
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function render() {
  let node;
  if (S.screen === 'howto') node = screenHowto(S.state ? 'game' : 'landing');
  else if (S.screen === 'game') node = screenGame();
  else node = screenLanding();
  $app.replaceChildren(node);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(function boot() {
  const saved = localStorage.getItem(SAVE_KEY);
  if (saved) { try { S.session = JSON.parse(saved); } catch {} }
  render();
  connect();
})();

// Same-origin test/demo hook — LOCAL ONLY. Lets automated harnesses drive the
// client; the server still filters every view per-connection, so it exposes
// nothing a player couldn't already see. Absent in any hosted deployment.
if (['localhost', '127.0.0.1', '::1'].includes(location.hostname)) {
  window.__av = { S, send, render, toast };
}
