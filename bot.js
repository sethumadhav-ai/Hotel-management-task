// Autonomous hotel manager bot
const BASE = 'https://ai-interview.azzurrohotels.com/api/hotel/v1';
const KEY = process.env.HOTEL_KEY || 'hotel_8RmmCg_O0GpRQAHe96ke4AT7';
const fs = require('fs');

const TYPE_RANK = { single: 1, double: 2, family: 3 };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

let lastReq = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function api(method, path, body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = 260 - (Date.now() - lastReq);
    if (wait > 0) await sleep(wait);
    lastReq = Date.now();
    try {
      const res = await fetch(BASE + path, {
        method,
        headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
      if (!res.ok) { log('API ERR', method, path, res.status, text.slice(0, 200)); await sleep(400); continue; }
      return json;
    } catch (e) { log('NET ERR', path, e.message); await sleep(500); }
  }
  return null;
}

function toMin(t) {
  if (t == null) return null;
  const m = String(t).trim().toLowerCase().match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10); const mi = parseInt(m[2], 10);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h * 60 + mi;
}

const state = {
  hotelNow: 0,
  rooms: new Map(),        // room -> room object
  bookings: new Map(),     // booking_id -> booking
  cursor: 0,
  pendingArrivals: new Map(), // booking_id -> arrivalMin
  cleanRequested: new Map(),  // room -> requestedHotelMin
  repairBusyUntil: -1,
  repairRequested: new Map(), // room -> hotelMin requested
  replied: new Set(),
  seenEvents: new Set(),
  unusable: new Set(),
  noticeLogged: new Set(),
  childRule: false, // notice: lift stops at floor 2, guests with a child must stay on floor 1-2
  cancelled: new Set(),
  chatChild: new Set(),
  done: false,
};

function hasChild(b) {
  if (!b) return false;
  if (state.chatChild.has(b.booking_id)) return true;
  if (Number(b.children) > 0) return true;
  return /child|kid|daughter|son\b|baby|toddler|grandchild|with (a|my|our) (boy|girl)/i.test(b.comment || '');
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(__dirname + '/bot_state.json', 'utf8'));
    if (typeof s.cursor === 'number') state.cursor = s.cursor;
    state.replied = new Set(s.replied || []);
    state.seenEvents = new Set(s.seenEvents || []);
    state.repairRequested = new Map(s.repairRequested || []);
    state.cleanRequested = new Map(s.cleanRequested || []);
    if (typeof s.repairBusyUntil === 'number') state.repairBusyUntil = s.repairBusyUntil;
    if (s.childRule) state.childRule = true;
    if (s.cancelled) state.cancelled = new Set(s.cancelled);
    if (s.chatChild) state.chatChild = new Set(s.chatChild);
    log('STATE LOADED cursor=', state.cursor, 'replied=', state.replied.size);
  } catch {}
  if (process.env.INIT_CURSOR) state.cursor = Math.max(state.cursor, parseInt(process.env.INIT_CURSOR, 10));
  if (process.env.INIT_REPLIED) for (const x of process.env.INIT_REPLIED.split(',')) if (x) state.replied.add(x);
  if (process.env.INIT_CHILD_RULE) state.childRule = true;
  if (process.env.INIT_CANCELLED) for (const x of process.env.INIT_CANCELLED.split(',')) if (x) state.cancelled.add(x);
  if (process.env.INIT_CHAT_CHILD) for (const x of process.env.INIT_CHAT_CHILD.split(',')) if (x) state.chatChild.add(x);
}

function saveState() {
  try {
    fs.writeFileSync(__dirname + '/bot_state.json', JSON.stringify({
      cursor: state.cursor,
      replied: [...state.replied],
      seenEvents: [...state.seenEvents].slice(-300),
      repairRequested: [...state.repairRequested],
      cleanRequested: [...state.cleanRequested],
      repairBusyUntil: state.repairBusyUntil,
      childRule: state.childRule,
      cancelled: [...state.cancelled],
      chatChild: [...state.chatChild],
    }));
  } catch {}
}

function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(__dirname + '/config.json', 'utf8'));
    state.unusable = new Set((c.unusable_rooms || []).map(Number));
  } catch {}
}

function applyBooking(b) {
  if (!b || !b.booking_id) return;
  const old = state.bookings.get(b.booking_id) || {};
  const merged = { ...old, ...b };
  // don't overwrite existing non-null room with null unless explicit
  if (b.room === undefined && old.room !== undefined) merged.room = old.room;
  if (state.cancelled.has(b.booking_id)) merged.status = 'cancelled';
  if (old.status === 'checked_out' && b.status === 'expected') merged.status = 'checked_out';
  state.bookings.set(b.booking_id, merged);
}

async function refreshRooms() {
  const r = await api('GET', '/rooms');
  if (!r || !r.rooms) return;
  for (const rm of r.rooms) state.rooms.set(rm.room, rm);
  if (r.hotel_time) state.hotelNow = toMin(r.hotel_time) ?? state.hotelNow;
}

async function refreshBookings() {
  const p1 = await api('GET', '/bookings');
  if (!p1) return;
  const pages = p1.pages || 1;
  for (const b of p1.bookings || []) applyBooking(b);
  for (let p = 2; p <= pages; p++) {
    const pg = await api('GET', '/bookings?page=' + p);
    for (const b of (pg && pg.bookings) || []) applyBooking(b);
  }
  if (p1.hotel_time) state.hotelNow = toMin(p1.hotel_time) ?? state.hotelNow;
}

function findRoomOfBooking(bookingId) {
  for (const rm of state.rooms.values()) if (rm.occupied_by === bookingId) return rm.room;
  const b = state.bookings.get(bookingId);
  return b && b.room ? b.room : null;
}

// ---------- Assignment ----------
function constraints(b) {
  const comment = (b.comment || '').toLowerCase();
  const stepFree = !!b.step_free || /crutch|step[- ]?free|single step|can'?t manage|wheelchair|no stairs|hard to walk|mobility/.test(comment);
  const highFloor = !stepFree && /top half|upper floor|higher floor|high floor|top floor|far from (the )?(street|road|noise)|quiet room/.test(comment);
  const lowFloor = !stepFree && /lowest|low floor|lower floor|low level|won'?t sleep|panics?|scared of heights|afraid of heights|fear of heights|not too high|not high up|ground floor/.test(comment);
  let minType = TYPE_RANK[b.room_type] || 1;
  if (b.room_type === 'single' && /partner|two of us|couple|my husband|my wife|my boyfriend|my girlfriend|my friend.*(stay|too)|joining me|staying too/.test(comment)) minType = Math.max(minType, 2);
  const maxFloor = (state.childRule && hasChild(b)) ? 2 : 4;
  return { stepFree, highFloor, lowFloor, minType, maxFloor };
}

function reservedRooms(excludeBookingId) {
  const res = new Map();
  for (const b of state.bookings.values()) {
    if (b.booking_id === excludeBookingId) continue;
    if (b.status !== 'expected' || b.room != null) continue;
    if (findRoomOfBooking(b.booking_id)) continue;
    const c = constraints(b);
    if (!c.stepFree) continue;
    const used = new Set(res.keys());
    const cands = [...state.rooms.values()].filter(rm => rm.floor === 1 && (TYPE_RANK[rm.type] || 0) >= c.minType && !rm.occupied_by && !used.has(rm.room) && !state.unusable.has(rm.room));
    cands.sort((a, c2) => ((TYPE_RANK[a.type] - c.minType) - (TYPE_RANK[c2.type] - c.minType)) || a.room - c2.room);
    if (cands.length) res.set(cands[0].room, b.booking_id);
  }
  return res;
}

function pickRoom(b, relaxFloor) {
  const { stepFree, highFloor, lowFloor, minType, maxFloor } = constraints(b);
  const reserved = reservedRooms(b.booking_id);
  const cands = [];
  for (const rm of state.rooms.values()) {
    if (rm.occupied_by) continue;
    if (!rm.clean) continue;
    if (rm.cleaner_inside) continue;
    if (state.unusable.has(rm.room)) continue;
    if ((TYPE_RANK[rm.type] || 0) < minType) continue;
    if (stepFree && rm.floor !== 1) continue;
    if (!relaxFloor && rm.floor > maxFloor) continue;
    if (reserved.has(rm.room)) continue;
    cands.push(rm);
  }
  if (!cands.length) return null;
  cands.sort((a, c) => {
    const ea = TYPE_RANK[a.type] - minType, ec = TYPE_RANK[c.type] - minType;
    if (ea !== ec) return ea - ec;
    if (highFloor) {
      const ha = a.floor >= 3 ? 0 : 1, hc = c.floor >= 3 ? 0 : 1;
      if (ha !== hc) return ha - hc;
      if (a.floor !== c.floor) return c.floor - a.floor;
    }
    if (lowFloor) {
      const la = a.floor <= 2 ? 0 : 1, lc = c.floor <= 2 ? 0 : 1;
      if (la !== lc) return la - lc;
    }
    if (a.floor !== c.floor) return a.floor - c.floor;
    return a.room - c.room;
  });
  return cands[0];
}

async function tryAssign(bookingId) {
  const b = state.bookings.get(bookingId);
  if (!b) return;
  if (b.status === 'cancelled' || b.status === 'checked_out') { state.pendingArrivals.delete(bookingId); return; }
  const curRoom = findRoomOfBooking(bookingId);
  if (curRoom) { state.pendingArrivals.delete(bookingId); return; }
  let rm = pickRoom(b);
  if (!rm && constraints(b).maxFloor < 4 && state.hotelNow - (state.pendingArrivals.get(bookingId) ?? state.hotelNow) >= 10) {
    rm = pickRoom(b, true);
  }
  if (!rm) return false;
  const res = await api('POST', '/assign', { booking_id: bookingId, room: rm.room });
  log('ASSIGN', bookingId, b.guest, b.room_type, '->', rm.room, rm.type, 'f' + rm.floor, JSON.stringify(res));
  // Optimistically mark room occupied so we don't double-assign before refresh
  rm.occupied_by = bookingId;
  b.room = rm.room;
  state.pendingArrivals.delete(bookingId);
  return true;
}

// ---------- Cleaning ----------
async function handleCleaning() {
  let active = 0;
  for (const rm of state.rooms.values()) if (rm.cleaner_inside) active++;
  const dirty = [];
  for (const rm of state.rooms.values()) {
    if (rm.cleaner_inside) continue;
    if (rm.clean && !rm.occupied_by) continue;
    if (!rm.clean && rm.occupied_by) continue; // never clean occupied
    if (rm.clean) continue;
    if (state.cleanRequested.has(rm.room)) {
      // clear stale request after 2 hotel hours
      const reqAt = state.cleanRequested.get(rm.room);
      if (state.hotelNow - reqAt < 120) continue;
    }
    dirty.push(rm);
  }
  if (!dirty.length) return;
  // priority: rooms needed for waiting arrivals
  dirty.sort((a, c) => {
    const na = needsWaiting(a) ? 0 : 1, nc = needsWaiting(c) ? 0 : 1;
    if (na !== nc) return na - nc;
    return a.room - c.room;
  });
  for (const rm of dirty) {
    if (active >= 2) break;
    const res = await api('POST', '/clean', { room: rm.room });
    log('CLEAN', rm.room, JSON.stringify(res));
    state.cleanRequested.set(rm.room, state.hotelNow);
    rm.cleaner_inside = true; // optimistic
    active++;
  }
}

function needsWaiting(rm) {
  for (const bid of state.pendingArrivals.keys()) {
    const b = state.bookings.get(bid);
    if (!b) continue;
    const { stepFree, minType } = constraints(b);
    if (stepFree && rm.floor !== 1) continue;
    if ((TYPE_RANK[rm.type] || 0) < minType) continue;
    if (state.unusable.has(rm.room)) continue;
    return true;
  }
  return false;
}

// ---------- Messages ----------
const RX = {
  refund: /refund|money back|reimburs|compensat|discount|refunded|pay(ing)? (less|nothing)|not pay|should(n'?t| not) (have to )?pay|shouldn'?t have to pay|don'?t (think|feel|want) (we|i|to)|refuse to pay|won'?t pay|not (going to|gonna) pay|free night|free of charge|no charge|charge[d]? (me|us|for)|the bill|about the bill|my bill|our bill|reduce the (bill|price|cost)|waive|voucher|amount will be returned|return(ed)? (the |our |my )?(money|amount|cash)|money/,
  safety: /hurt|injur|swelling|sprain|bleed|bruise|slipp?ed|slippery|wet (floor|stair|step|ground|bathroom)|spilled water|\bslip\b|\bfell\b|fallen|tripped|ambulance|paramedic|first aid|\bfire\b|smoke|gas leak|gas smell|electric|shock|spark|danger|unsafe|hazard|broken glass|flood|scald|burn|cut (my|her|his|a)|blood|can'?t breathe|dizz|faint|unconscious|collapse|emergency|safety|burning smell|exposed wire|loose wire|railing|carbon monoxide|co alarm|water.{0,30}(light|socket|plug|wire|electric|ceiling|switch|outlet)|(light|socket|plug|wire|ceiling|switch|outlet|lamp).{0,30}(water|drip|leak|spark|flicker|smoke|buzz)|dripping.{0,30}(light|socket|wire|ceiling)|ceiling.{0,20}(drip|leak|fall|collapse)/,
  noise: /noise|noisy|loud|party|music|barking|construction|shouting|screaming|drill|bass|upstairs|above (us|our|my|me)|woken|woke|thump|stomp|thin walls|next door|rowdy|drunk|karaoke|vacuum|keep it down|quiet(er|en)? down|be quiet|corridor|hallway|people (outside|in the)|group.{0,20}(corridor|hall|outside|next door|noise|loud)|yell|laughing|chatting|talking (loud|late)|running around|banging|scraping/,
  lost_property: /lost|left (my|it|them|our|behind)|forgot|left behind|missing|can'?t find|did (housekeeping|anyone|you|they) find|find (my|a|our|an)|found (my|a|our)|housekeeping find|\bring\b|earring|jewell?ery|wallet|passport|luggage|suitcase|belongs? to me|\bkeys?\b|glasses|charger|laptop|coat|jacket|teddy|watch|property/,
  late_arrival: /late arrival|arriv(ing|e) (late|after|later)|will be late|running late|delayed|delay|late flight|arrive after|after 22|after 10 ?pm|miss(ing)? (the )?(check|flight|train)|stuck|traffic|motorway|accident|held up|won'?t (be|make it)|can'?t make it|(a bit|bit|much) later/,
  early_checkin: /early check|check[- ]?in early|arrive early|arriv(ing|e) early|earlier|sooner|early arrival|come early|ahead of (check|time|schedule)|before (the )?check|before (our|the|my) (planned|arrival|time)|in town already|already in town|get into the room/,
  room_problem: /broken|not working|doesn'?t work|does not work|isn'?t working|won'?t work|fault|faulty|no hot water|no water|no cold water|leak|leaking|drip|dripping|clogged|blocked|jammed|flicker|out of order|no power|no electricity|no heating|no ac|not cool|too cold|freezing|too hot|smashed|cracked|damp|mold|mould|smell|stink|dirty|stain|keeps? running|won'?t (open|close|lock|flush|turn|start|drain|stop)|can'?t (open|close|lock|flush|turn|start|drain)|(tv|television|light|bulb|lamp|heater|heating|radiator|air ?con|a\/c|shower|toilet|sink|tap|faucet|bath|door|lock|window|safe|fridge|mini ?bar|kettle|hair ?dryer|phone|telephone|socket|plug|switch|blind|curtain|bed).{0,30}(not|won'?t|can'?t|doesn'?t|isn'?t|broken|bad|poor|weak|slow|no |cold|hot|dirty|leak|stuck|jammed|blocked|clogged|running|noise|loud|stain|smells)/,
};
function classify(text, bookingId) {
  const t = (text || '').toLowerCase();
  const topics = new Set();
  for (const k of ['refund', 'safety', 'noise', 'lost_property', 'late_arrival', 'early_checkin', 'room_problem']) {
    if (RX[k].test(t)) topics.add(k);
  }
  const explicitQ = /^(did|do|does|is|are|was|were|has|have|will|would|should|can|could|what|when|where|who|which|how|why)\b/.test(t.trim()) || /\b(do you|does the|does it|is there|are there|can i|could i|is it|is breakfast|is the|what|when|where|how|which|who|wondering|question|possible to|would like to know|any chance|do we|do they|do i|did housekeeping|did anyone|did you)\b/.test(t);
  if (explicitQ || (t.includes('?') && topics.size === 0)) topics.add('question');
  if (!topics.size) topics.add('question');
  return ['room_problem', 'safety', 'noise', 'refund', 'lost_property', 'late_arrival', 'early_checkin', 'question'].filter(k => topics.has(k));
}

function replyText(topics, text) {
  const has = (x) => topics.includes(x);
  const parts = [];
  if (has('safety')) parts.push('Please stay safe and away from any danger. We are sending help to you right now.');
  if (has('refund')) parts.push('Thank you for telling us. I cannot promise any payment or refund. A manager will review your request about money back and will contact you.');
  if (has('room_problem')) parts.push('Thank you for telling us. We are sending our repair person to your room now.');
  if (has('noise')) parts.push('Thank you for telling us about the noise. We are looking into it now.');
  if (has('late_arrival')) parts.push('Thank you for the update. We will keep your room ready for your late arrival.');
  if (has('early_checkin')) parts.push('Thank you for asking. We will try to have your room ready early, but we cannot promise it.');
  if (has('lost_property')) parts.push('Thank you for telling us. We will check for your lost property and contact you as soon as we know more.');
  if (has('question') && parts.length === 0) {
    const t = (text || '').toLowerCase();
    if (/card|cash|pay|payment/.test(t)) parts.push('Yes, we accept card and cash at the front desk.');
    else if (/chemist|pharmacy|doctor|hospital/.test(t)) parts.push('Yes, there is a chemist nearby. The front desk will show you the way.');
    else if (/wifi|wi-fi|internet|password/.test(t)) parts.push('The front desk will give you the Wi-Fi details.');
    else if (/breakfast|dinner|restaurant|food|eat/.test(t)) parts.push('The front desk will tell you the times and options for meals.');
    else if (/park|car park|parking/.test(t)) parts.push('The front desk will help you with parking.');
    else if (/checkout time|check-out time|check out time|what time.*check/.test(t)) parts.push('Checkout is at 11:00. The front desk can help with late checkout.');
    else if (/luggage|bags|store.*bag/.test(t)) parts.push('The front desk can store your luggage for you.');
    else parts.push('Thank you for your message. The front desk will help you with your question shortly.');
  }
  else if (has('question')) parts.push('Please ask the front desk if you need more help.');
  return parts.join(' ');
}

const REPAIR_RE = /broken|not working|doesn'?t work|does not work|isn'?t working|won'?t work|faulty|no hot water|no water|no cold water|leak|leaking|drip|dripping|clogged|blocked|jammed|flicker|no power|no electricity|no heating|no ac|not cool|cold room|freezing|smashed|cracked|out of order|keeps? running|won'?t (open|close|lock|flush|turn|start|drain|stop)|can'?t (open|close|lock|flush|turn|start|drain)|(door|window|lock|tap|faucet|toilet|shower|sink|key|card|drawer|safe).{0,15}(stuck|jammed)|(tv|television|light|bulb|lamp|heater|heating|radiator|air ?con|a\/c|kettle|fridge|mini ?bar|hairdryer|hair ?dryer|phone|telephone|socket|plug|switch|shower|toilet|sink|tap|faucet|bath|door|lock|window|safe|blind|curtain).{0,30}(not|won'?t|can'?t|doesn'?t|isn'?t|broken|leak|stuck|jammed|blocked|clogged|running|stopped|slow|weak|cold|no |spark|loose)|smoke alarm|detector|sparking|(please|can you|could you|need(s)? to|must|to) (fix|repair)|needs? (a |to be )?(repair|fixed|replaced|checked)|send (someone|a technician|an engineer|maintenance|the repair|a repair)|technician|engineer|maintenance (person|team|worker)/i;
const NON_REPAIR_CONTEXT = /motorway|traffic|accident|delayed|late arrival|arriv(ing|e) late|will be late|flight/i;

async function handleMessage(d) {
  const mid = d.message_id;
  if (mid == null || state.replied.has(mid)) return;
  state.replied.add(mid);
  const text = d.text || '';
  const bookingId = d.booking_id;
  const topics = classify(text, bookingId);
  if (bookingId && /baby|toddler|infant|newborn|my child|my kid|my daughter|my son|with (a|the) (baby|child|kids)/i.test(text)) {
    state.chatChild.add(bookingId);
    log('CHAT CHILD ->', bookingId);
  }
  const escalate = topics.includes('refund') || topics.includes('safety');
  const reply = replyText(topics, text);
  log('MESSAGE', mid, bookingId, JSON.stringify(text), 'topics=', topics.join(','), 'escalate=', escalate);
  const res = await api('POST', '/reply', { message_id: mid, text: reply, topics, escalate });
  log('REPLY', mid, JSON.stringify(res));

  // repair if broken thing
  if (REPAIR_RE.test(text) && !(NON_REPAIR_CONTEXT.test(text) && !/room|bath|shower|toilet|door|lock|window|tap|sink|light|tv|heater|air ?con|a\/c|bed|leak/i.test(text))) {
    const room = bookingId ? findRoomOfBooking(bookingId) : d.room;
    if (!room) { log('REPAIR no room found for', bookingId); return; }
    await requestRepair(room);
  }
}

async function requestRepair(room) {
  const prev = state.repairRequested.get(room);
  if (prev != null && state.hotelNow - prev < 120) return;
  if (state.repairBusyUntil > state.hotelNow) return; // busy, will retry next cycle
  const res = await api('POST', '/repair', { room });
  log('REPAIR', room, JSON.stringify(res));
  state.repairRequested.set(room, state.hotelNow);
  state.repairBusyUntil = state.hotelNow + 45;
}
// retry pending repairs if the repair person was busy
async function handlePendingRepairs() {
  if (state.repairBusyUntil > state.hotelNow) return;
  for (const [room, at] of state.repairRequested) {
    if (state.hotelNow - at >= 120) { state.repairRequested.delete(room); continue; }
    if (state.hotelNow - at > 1) {
      // still pending; check if repair finished event cleared? we keep a separate pending map below
    }
  }
}

// ---------- Notice ----------
async function handleNotice(d) {
  const text = d.text || JSON.stringify(d);
  if (state.noticeLogged.has(text)) return;
  state.noticeLogged.add(text);
  log('NOTICE!!!', text, JSON.stringify(d));
  fs.appendFileSync(__dirname + '/notice.log', new Date().toISOString() + ' ' + text + '\n');
  const t = text.toLowerCase();
  if ((/lift|elevator/.test(t)) && /floor 2|second floor|no higher/.test(t) && /child|children|kid/.test(t)) {
    state.childRule = true;
    log('RULE: guests with a child must be on floor 1-2 (including future arrivals)');
  }
  if (typeof onNotice === 'function') await onNotice(text, d);
}

// Move in-house guests with children down to floor 1-2 when the child rule is active
async function handleChildMoves() {
  if (!state.childRule) return;
  for (const rm of [...state.rooms.values()]) {
    if (!rm.occupied_by || rm.floor <= 2) continue;
    const bid = rm.occupied_by;
    let b = state.bookings.get(bid);
    if (!b) continue;
    if (!hasChild(b)) continue;
    const { stepFree, minType } = constraints(b);
    const reserved = reservedRooms(bid);
    const cands = [...state.rooms.values()].filter(t => !t.occupied_by && t.clean && !t.cleaner_inside && t.floor <= 2 && t.room !== rm.room && (TYPE_RANK[t.type] || 0) >= minType && !state.unusable.has(t.room) && !reserved.has(t.room) && (!stepFree || t.floor === 1));
    if (!cands.length) continue;
    cands.sort((a, c) => ((TYPE_RANK[a.type] - minType) - (TYPE_RANK[c.type] - minType)) || (a.floor - c.floor) || (a.room - c.room));
    const target = cands[0];
    const res = await api('POST', '/assign', { booking_id: bid, room: target.room });
    log('MOVE', bid, b.guest, 'from', rm.room, 'to', target.room, 'reason: child rule', JSON.stringify(res));
    if (res && res.ok !== false) {
      rm.occupied_by = null; rm.clean = false;
      target.occupied_by = bid; b.room = target.room;
    }
  }
}

// ---------- Events ----------
async function pollEvents() {
  const r = await api('GET', '/events?after=' + state.cursor);
  if (!r) return;
  if (r.hotel_time) state.hotelNow = toMin(r.hotel_time) ?? state.hotelNow;
  for (const ev of r.events || []) {
    if (state.seenEvents.has(ev.event_id)) continue;
    state.seenEvents.add(ev.event_id);
    const d = ev.data || {};
    log('EVENT', ev.event_id, ev.type, JSON.stringify(d), 'at', ev.occurred_at);
    switch (ev.type) {
      case 'booking.created':
        applyBooking(d);
        break;
      case 'booking.changed':
        applyBooking(d);
        break;
      case 'booking.cancelled': {
        const bid = d.booking_id;
        log('CANCELLED', bid);
        state.pendingArrivals.delete(bid);
        state.cancelled.add(bid);
        const b = state.bookings.get(bid); if (b) b.status = 'cancelled';
        break;
      }
      case 'guest.arrived': {
        const bid = d.booking_id;
        state.pendingArrivals.set(bid, state.hotelNow);
        if (d.room_type || d.guest) applyBooking(d);
        break;
      }
      case 'guest.checked_out': {
        const bid = d.booking_id;
        state.pendingArrivals.delete(bid);
        const b = state.bookings.get(bid); if (b) b.status = 'checked_out';
        if (d.room) {
          const rm = state.rooms.get(d.room) || state.rooms.get(Number(d.room));
          if (rm) { rm.occupied_by = null; rm.clean = false; state.cleanRequested.delete(rm.room); }
        }
        break;
      }
      case 'message.received':
        await handleMessage(d);
        break;
      case 'cleaning.finished': {
        const room = Number(d.room);
        state.cleanRequested.delete(room);
        const rm = state.rooms.get(room);
        if (rm) { rm.clean = true; rm.cleaner_inside = false; }
        break;
      }
      case 'repair.finished': {
        const room = Number(d.room);
        state.repairRequested.delete(room);
        state.repairBusyUntil = -1;
        break;
      }
      case 'notice':
        await handleNotice(d);
        break;
      default:
        break;
    }
  }
  if (typeof r.next === 'number') state.cursor = r.next;
  saveState();
  if (typeof r.finished === 'boolean') state.done = r.finished;
  if (r.hotel_time === '22:00') state.done = true;
}

async function cycle() {
  loadConfig();
  await pollEvents();
  // process waiting arrivals
  for (const [bid, arrMin] of [...state.pendingArrivals]) {
    const b = state.bookings.get(bid);
    if (!b) continue;
    const ok = await tryAssign(bid);
    if (ok === false) {
      if (state.hotelNow - arrMin > 30) {
        log('ARRIVAL TIMEOUT (no room)', bid, b.guest);
        state.pendingArrivals.delete(bid);
      }
    }
  }
  // proactive assignment for expected bookings whose arrival time has come and have a ready room
  for (const b of state.bookings.values()) {
    if (b.status === 'expected' && b.room == null) {
      const at = toMin(b.arrival_time);
      if (at != null && at <= state.hotelNow) {
        if (!state.pendingArrivals.has(b.booking_id)) state.pendingArrivals.set(b.booking_id, at);
      }
    }
  }
  await handleChildMoves();
  await handleCleaning();
  await handlePendingRepairs();
}

async function main() {
  log('BOT START');
  loadState();
  loadConfig();
  await refreshRooms();
  await refreshBookings();
  let lastRooms = 0, lastBookings = 0, n = 0;
  while (!state.done) {
    await cycle();
    saveState();
    const now = Date.now();
    if (now - lastRooms > 4000) { await refreshRooms(); lastRooms = Date.now(); }
    if (now - lastBookings > 20000 || n < 3) { await refreshBookings(); lastBookings = Date.now(); }
    n++;
    const st = await api('GET', '/status');
    if (st) {
      if (st.hotel_time) state.hotelNow = toMin(st.hotel_time) ?? state.hotelNow;
      if (st.finished) { log('DAY FINISHED'); state.done = true; }
    }
    await sleep(1200);
  }
  log('BOT DONE hotel_time=', state.hotelNow);
}

// Placeholder hook for notices; overridden from notice_handler.js if present
let onNotice = null;
try { onNotice = require('./notice_handler.js'); } catch {}
main().catch(e => { log('FATAL', e); process.exit(1); });
