// Serialized rooms stay with the Storyteller. Build a fresh, explicit view for each authenticated seat.
export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'GameError';
    this.status = status;
  }
}

function requireThat(condition, message, status) {
  if (!condition) throw new GameError(message, status);
}

function field(value, label, max, { optional = false, multiline = false } = {}) {
  if (optional && value == null) return '';
  requireThat(typeof value === 'string', `Enter ${label}.`);
  const text = value.trim().normalize('NFC');
  requireThat(optional || text.length > 0, `Enter ${label}.`);
  requireThat(text.length <= max, `Keep ${label} under ${max + 1} characters.`);
  const controls = multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
  requireThat(!controls.test(text), `Remove special control characters from ${label}.`);
  return text;
}

function discordLink(value) {
  const input = field(value, 'a Discord link', 180, { optional: true });
  if (!input) return '';
  let parsed;
  try { parsed = new URL(input); } catch { /* Handled by validation below. */ }
  const invite = parsed && (
    (parsed.hostname === 'discord.gg' && /^\/[\w-]+\/?$/.test(parsed.pathname)) ||
    (['discord.com', 'www.discord.com'].includes(parsed.hostname) &&
      (/^\/invite\/[\w-]+\/?$/.test(parsed.pathname) || /^\/channels\/\d+\/\d+\/?$/.test(parsed.pathname)))
  );
  requireThat(invite && parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port,
    'Enter a Discord HTTPS invite or channel link.');
  return parsed.origin + parsed.pathname;
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function getSeat(room, id) {
  const seat = room.players.find(player => player.id === id);
  requireThat(seat, 'That seat is no longer at this table.', 404);
  return seat;
}

function authenticate(room, token) {
  requireThat(typeof token === 'string' && token.length === 64, 'Rejoin the table to continue.', 401);
  const seat = room.host.token === token ? room.host : room.players.find(player => player.token === token);
  requireThat(seat, 'This session is no longer at the table.', 401);
  return seat;
}

function record(room, text) {
  room.log.push({ id: ++room.sequence, at: Date.now(), phase: room.phase, day: room.day, text });
  if (room.log.length > 180) room.log.shift();
}

function freshPlayer(id, name, token, callOnly = false) {
  return { id, name, token, callOnly, alive: true, ghostVote: true, hasNominated: false, nominated: false,
    role: '', shownRole: '', notes: '' };
}

export function createRoom({ code, name, title, discordUrl } = {}) {
  const roomCode = field(code, 'a room code', 32);
  const host = { id: 'host', name: field(name, 'your name', 32), token: newToken() };
  const room = { code: roomCode, title: field(title || 'Town Square', 'a table name', 64), host,
    discordUrl: discordLink(discordUrl), script: [], phase: 'lobby', day: 0, players: [], ballot: null,
    blockId: null, highVotes: 0, sequence: 0, log: [], messages: [], outcome: '' };
  record(room, `${host.name} opened the table.`);
  return { room, token: host.token };
}

function addSeat(room, name, callOnly) {
  requireThat(room.phase === 'lobby', 'This game has started. Existing players can return using their original browser.', 409);
  const displayName = field(name, 'your name', 32);
  const nameKey = displayName.toLowerCase();
  const existing = room.players.find(seat => seat.name.toLowerCase() === nameKey);
  if (!callOnly && existing?.callOnly) {
    const alternative = room.players.length < 25 ? ' You can also choose a different name.' : '';
    throw new GameError('The Storyteller already added a Discord seat under this name. Ask them to remove that seat before the first night, then join again with this name.' + alternative, 409);
  }
  requireThat(room.players.length < 25, 'This table already has 25 players.', 409);
  requireThat(!existing && room.host.name.toLowerCase() !== nameKey, 'That name is taken. Use another name.', 409);
  const player = freshPlayer(crypto.randomUUID(), displayName, callOnly ? null : newToken(), callOnly);
  room.players.push(player);
  record(room, `${displayName} took a seat.`);
  return player;
}

export function joinRoom(room, { name } = {}) {
  return { token: addSeat(room, name, false).token };
}

export function getView(room, token) {
  const now = Date.now();
  // A suspended host tab may wake up after the deadline. Reads project that
  // result immediately; the transport calls settleRecall to persist it.
  if (room.recall && room.recall.deadline <= now) {
    room = structuredClone(room);
    settleRecall(room, now);
  }
  const me = authenticate(room, token);
  const isHost = room.host === me;
  const players = room.players.map(seat => {
    const { id, name, alive, ghostVote, hasNominated, nominated } = seat;
    const visible = { id, name, alive, ghostVote, hasNominated, nominated };
    if (!isHost && room.phase === 'night' && room.nightVitals?.[id]) {
      Object.assign(visible, room.nightVitals[id]);
    }
    if (isHost) Object.assign(visible, {
      role: seat.role, shownRole: seat.shownRole, notes: seat.notes, callOnly: seat.callOnly === true,
      publicAlive: room.phase === 'night' ? room.nightVitals?.[id]?.alive ?? alive : alive
    });
    return visible;
  });
  const ballot = room.ballot && {
    id: room.ballot.id, nominatorId: room.ballot.nominatorId, nomineeId: room.ballot.nomineeId, threshold: room.ballot.threshold,
    yesIds: [...room.ballot.yesIds], myVote: room.ballot.yesIds.includes(me.id),
    order: [...room.ballot.order], lockedIds: room.ballot.order.slice(0, room.ballot.locked),
    currentId: room.ballot.order[room.ballot.locked] ?? null
  };
  return {
    code: room.code, title: room.title, hostName: room.host.name, discordUrl: room.discordUrl, phase: room.phase,
    day: room.day, me: { id: me.id, name: me.name, isHost, role: isHost ? '' : me.shownRole || me.role, notes: '',
      roomId: chatRoomOf(room, me.id), ...(isHost ? {monitorRoomId: room.monitorRoomId ?? null} : {}) },
    chatOpen: chatOpen(room),
    chatEligibleIds: room.players.filter(p => !p.callOnly).map(p => p.id),
    chatRooms: (room.chatRooms || []).map(chat => ({
      id: chat.id, name: chat.name, creatorId: chat.creatorId, capacity: chat.capacity,
      invitedIds: [...chat.invitedIds], pendingIds: [...chat.pendingIds], memberIds: [...chat.memberIds]
    })),
    townIds: [room.host, ...room.players].filter(p => chatRoomOf(room, p.id) === 'town').map(p => p.id),
    recall: room.recall ? {deadline: room.recall.deadline, endsDay: room.recall.endsDay, serverNow: now} : null,
    players, ballot, script: (room.script || []).map(character => ({ ...character })), blockId: room.blockId, highVotes: room.highVotes, outcome: room.outcome,
    log: room.log.map(entry => ({ ...entry })),
    messages: room.messages.filter(entry => isHost || entry.playerId === me.id).map(entry => ({ ...entry }))
  };
}

function shuffled(items) {
  const result = items.slice();
  const sample = new Uint32Array(1);
  for (let i = result.length - 1; i > 0; i--) {
    const size = i + 1;
    const limit = 2 ** 32 - (2 ** 32 % size);
    do { crypto.getRandomValues(sample); } while (sample[0] >= limit);
    const j = sample[0] % size;
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function beginNight(room) {
  clearChatRooms(room);
  room.day++;
  room.phase = 'night';
  room.nightVitals = Object.fromEntries(room.players.map(({ id, alive, ghostVote }) => [id, { alive, ghostVote }]));
  clearVoting(room);
  record(room, `Night ${room.day} began.`);
}

function clearVoting(room) {
  room.blockId = null;
  room.highVotes = 0;
  room.ballot = null;
  for (const player of room.players) {
    player.nominated = false;
    player.hasNominated = false;
  }
}

function setLife(player, alive) {
  if (player.alive !== alive) {
    player.alive = alive;
    player.ghostVote = true;
  }
}

function setHand(room, voter, yes) {
  requireThat(room.ballot, 'There is no open vote.', 409);
  requireThat(typeof yes === 'boolean', 'Choose whether to raise your hand.');
  requireThat(voter.alive || voter.ghostVote, 'This seat has used its final vote.', 409);
  requireThat(room.ballot.order.indexOf(voter.id) >= room.ballot.locked, 'This hand has already been counted.', 409);
  const yesIds = room.ballot.yesIds;
  if (yes && !yesIds.includes(voter.id)) yesIds.push(voter.id);
  if (!yes) room.ballot.yesIds = yesIds.filter(id => id !== voter.id);
}

function closeBallot(room) {
  const ballot = room.ballot;
  requireThat(ballot, 'There is no open vote.', 409);
  const nominee = getSeat(room, ballot.nomineeId);
  const count = ballot.yesIds.length;
  for (const id of ballot.yesIds) {
    const voter = getSeat(room, id);
    if (!voter.alive) voter.ghostVote = false;
  }
  let result = '';
  if (count >= ballot.threshold && count > room.highVotes) {
    room.highVotes = count;
    room.blockId = nominee.id;
    result = ` ${nominee.name} is up for execution.`;
  } else if (count >= ballot.threshold && count === room.highVotes) {
    room.blockId = null;
    result = ' The high vote is tied. Nobody is up for execution.';
  }
  record(room, `${nominee.name} received ${count} of ${ballot.order.length} votes.${result}`);
  room.ballot = null;
}

function addMessage(room, actor, action, isHost) {
  const recipient = isHost ? getSeat(room, action.playerId) : actor;
  const text = field(action.text, 'your message', 400, { multiline: true });
  const thread = room.messages.filter(entry => entry.playerId === recipient.id);
  if (thread.length >= 32) room.messages.splice(room.messages.indexOf(thread[0]), 1);
  room.messages.push({ id: crypto.randomUUID(), at: Date.now(), playerId: recipient.id, from: isHost ? 'host' : 'player', text });
}

// Membership is stored once, on the side room. An unlisted seat is in town.
export function chatRoomOf(room, seatId) {
  return room.chatRooms?.find(chat => chat.memberIds.includes(seatId))?.id ?? 'town';
}

function chatOpen(room) {
  if (room.phase !== 'day' || room.ballot || room.recall) return false;
  // A day saved by a previous release may already have held nominations.
  return !(room.chatsClosed ?? room.players.some(seat => seat.nominated || seat.hasNominated));
}

function getChat(room, id) {
  const chat = room.chatRooms?.find(candidate => candidate.id === id);
  requireThat(chat, 'That side room has closed.', 409);
  return chat;
}

function clearChatRooms(room) {
  room.chatRooms = [];
  room.monitorRoomId = null;
  room.recall = null;
}

function leaveChat(room, id) {
  const previous = room.chatRooms?.find(chat => chat.memberIds.includes(id));
  if (!previous) return;
  previous.memberIds = previous.memberIds.filter(memberId => memberId !== id);
  if (!previous.memberIds.length) {
    room.chatRooms = room.chatRooms.filter(chat => chat !== previous);
    if (room.monitorRoomId === previous.id) room.monitorRoomId = null;
  }
}

function createChat(room, actor, action) {
  requireThat(chatOpen(room), 'Side rooms are open during daytime discussion.', 409);
  requireThat(actor !== room.host && !actor.callOnly, 'Only a seated online player can create a side room.', 403);
  const name = field(action.name, 'a room name', 48);
  const ids = action.inviteeIds;
  requireThat(Array.isArray(ids) && ids.length <= 24 &&
    new Set(ids).size === ids.length && !ids.includes(actor.id),
    'Choose different players to invite. Your own seat is already included.');
  requireThat(ids.every(id => room.players.some(p => p.id === id && !p.callOnly)),
    'Choose online player seats from this table.');
  const capacity = action.capacity === undefined ? 1 + ids.length : action.capacity;
  requireThat(Number.isInteger(capacity) && capacity >= 2 && capacity <= 25,
    'Choose a room size from 2 to 25 players, including yourself.');
  const chat = {id: crypto.randomUUID(), name, creatorId: actor.id, capacity,
    invitedIds: [...ids], pendingIds: [...ids], memberIds: [actor.id]};
  leaveChat(room, actor.id);
  (room.chatRooms ??= []).push(chat);
}

function joinChat(room, actor, roomId) {
  requireThat(chatOpen(room), 'Side rooms are closed.', 409);
  const chat = getChat(room, roomId);
  if (actor === room.host) room.monitorRoomId = null;
  if (chat.memberIds.includes(actor.id)) return;
  if (actor !== room.host) {
    requireThat(chat.pendingIds.includes(actor.id), 'You need a current invitation to join this room.', 403);
    requireThat(chat.memberIds.filter(id => id !== room.host.id).length < chat.capacity, 'This room is full.', 409);
  }
  // Validate the new room before touching the old one, including when the old
  // room will disappear as its last member leaves.
  leaveChat(room, actor.id);
  chat.pendingIds = chat.pendingIds.filter(id => id !== actor.id);
  chat.memberIds.push(actor.id);
}

function finishDay(room, execute) {
  if (execute) {
    const player = getSeat(room, room.blockId);
    setLife(player, false);
    record(room, `${player.name} was executed.`);
  } else {
    record(room, 'The day ended without an execution.');
  }
  beginNight(room);
}

// Returns true exactly once per countdown, whether called by the timer or by
// the first host RPC after a suspended tab resumes.
export function settleRecall(room, now = Date.now()) {
  const recall = room.recall;
  if (!recall || recall.deadline > now) return false;
  clearChatRooms(room);
  room.chatsClosed = true;
  record(room, 'Everyone returned to the town square.');
  if (recall.endsDay) finishDay(room, recall.execute);
  return true;
}

function recallChats(room, endsDay, execute = false) {
  requireThat(room.phase === 'day' && !room.ballot, 'Finish the open vote before recalling the town.', 409);
  if (room.recall) {
    // A double-click must not extend the ten-second countdown.
    requireThat(room.recall.endsDay === endsDay && room.recall.execute === execute,
      'The town is already being recalled. Wait for the countdown to finish.', 409);
    return;
  }
  if (room.chatRooms?.length) {
    room.recall = {deadline: Date.now() + 10_000, endsDay, execute};
    record(room, 'The Storyteller called everyone back to the town square in ten seconds.');
  } else {
    room.chatsClosed = true;
    if (endsDay) finishDay(room, execute);
  }
}

const playerActions = new Set(['message', 'nominate', 'vote', 'createChat', 'joinChat', 'leaveChat', 'declineChat']);

export function applyAction(room, token, action) {
  const actor = authenticate(room, token);
  settleRecall(room);
  requireThat(action && typeof action === 'object' && typeof action.type === 'string', 'Choose a table action.');
  const isHost = actor === room.host;
  requireThat(isHost || playerActions.has(action.type), 'Only the Storyteller can do that.', 403);
  requireThat(room.phase !== 'ended' || action.type === 'reset', 'This game has ended.', 409);

  if (action.ballotId != null && ['vote', 'advanceVote', 'closeBallot'].includes(action.type)) {
    requireThat(room.ballot?.id === action.ballotId, 'That vote has already closed.', 409);
  }
  if (action.type === 'advanceVote' && action.currentId != null) {
    requireThat(room.ballot?.order[room.ballot.locked] === action.currentId, 'That hand has already been counted.', 409);
  }

  if (room.recall && !['recallChats', 'resolve', 'message', 'assign', 'discord', 'monitorChat'].includes(action.type)) {
    throw new GameError('The town is being recalled. Wait for the countdown to finish.', 409);
  }

  switch (action.type) {
    case 'createChat':
      createChat(room, actor, action);
      break;
    case 'joinChat':
      joinChat(room, actor, action.roomId);
      break;
    case 'leaveChat':
      if (isHost) room.monitorRoomId = null;
      leaveChat(room, actor.id);
      break;
    case 'declineChat': {
      requireThat(chatOpen(room), 'Side rooms are closed.', 409);
      const chat = getChat(room, action.roomId);
      requireThat(chat.pendingIds.includes(actor.id), 'That invitation is no longer pending.', 409);
      chat.pendingIds = chat.pendingIds.filter(id => id !== actor.id);
      break;
    }
    case 'monitorChat': {
      requireThat(action.roomId === null || typeof action.roomId === 'string', 'Choose a room to monitor.');
      if (action.roomId != null && action.roomId !== 'town') getChat(room, action.roomId);
      room.monitorRoomId = action.roomId;
      break;
    }
    case 'recallChats':
      recallChats(room, false);
      break;
    case 'addCallSeat':
      addSeat(room, action.name, true);
      break;
    case 'message':
      addMessage(room, actor, action, isHost);
      break;
    case 'discord':
      room.discordUrl = discordLink(action.url);
      break;
    case 'script': {
      requireThat(room.phase === 'lobby', 'Edit the public script before the first night.', 409);
      requireThat(Array.isArray(action.characters) && action.characters.length <= 80,
        'Add up to 80 characters to the public script.');
      const names = new Set();
      const characters = action.characters.map(character => {
        const name = field(character?.name, 'a character name', 80);
        const ability = field(character?.ability, 'the ability text', 500, { optional: true, multiline: true });
        const key = name.toLowerCase();
        requireThat(!names.has(key), 'Give each character in the public script a unique name.');
        names.add(key);
        return { name, ability };
      });
      room.script = characters;
      break;
    }
    case 'assign': {
      const player = getSeat(room, action.playerId);
      const role = field(action.role, 'a character name', 80, { optional: true });
      const shownRole = field(action.shownRole, 'a displayed character', 80, { optional: true });
      const notes = field(action.notes, 'your notes', 500, { optional: true, multiline: true });
      Object.assign(player, { role, shownRole, notes });
      break;
    }
    case 'deal': {
      requireThat(room.phase === 'lobby', 'Deal a new set of characters before the first night.', 409);
      requireThat(room.players.length > 0 && Array.isArray(action.roles) && action.roles.length === room.players.length,
        'Enter one character per seated player.');
      const roles = shuffled(action.roles.map(value => field(value, 'a character name', 80)));
      room.players.forEach((player, index) => Object.assign(player, { role: roles[index], shownRole: '', notes: '' }));
      break;
    }
    case 'remove': {
      requireThat(room.phase === 'lobby', 'Seats can be removed while the lobby is open.', 409);
      const player = getSeat(room, action.playerId);
      room.players = room.players.filter(seat => seat !== player);
      room.messages = room.messages.filter(entry => entry.playerId !== player.id);
      record(room, `${player.name} left the table.`);
      break;
    }
    case 'reorder': {
      requireThat(room.phase === 'lobby', 'Set the seats before the first night.', 409);
      requireThat(Array.isArray(action.order) && action.order.length === room.players.length &&
        new Set(action.order).size === room.players.length, 'Include each seated player exactly once.');
      room.players = action.order.map(id => getSeat(room, id));
      break;
    }
    case 'life': {
      requireThat(!room.ballot, 'Finish the open vote before changing a seat’s life state.', 409);
      requireThat(typeof action.alive === 'boolean', 'Choose a life state.');
      const player = getSeat(room, action.playerId);
      if (player.alive !== action.alive) {
        setLife(player, action.alive);
        if (room.phase !== 'night') record(room, `${player.name} is now ${player.alive ? 'alive' : 'dead'}.`);
      }
      break;
    }
    case 'phase': {
      if (action.phase === 'night') {
        requireThat(room.phase === 'lobby' || room.phase === 'day', 'Night has already begun.', 409);
        requireThat(room.players.length > 0, 'Seat at least one player before the first night.', 409);
        requireThat(!room.ballot && !room.blockId, 'Finish the vote and resolve the execution before night.', 409);
        if (room.phase === 'day' && room.chatRooms?.length) recallChats(room, true);
        else beginNight(room);
      } else {
        requireThat(action.phase === 'day' && room.phase === 'night', 'Begin the night before opening the day.', 409);
        room.phase = 'day';
        room.chatsClosed = false;
        record(room, `Day ${room.day} began.`);
        for (const seat of room.players) {
          if (room.nightVitals?.[seat.id]?.alive !== seat.alive) {
            record(room, `${seat.name} is now ${seat.alive ? 'alive' : 'dead'}.`);
          }
        }
        delete room.nightVitals;
      }
      break;
    }
    case 'nominate': {
      requireThat(room.phase === 'day' && !room.ballot, 'Nominations open during the day after the previous vote.', 409);
      requireThat(!room.chatRooms?.length, 'Recall everyone to the town square before opening nominations.', 409);
      const nominator = isHost ? getSeat(room, action.nominatorId) : actor;
      const nominee = getSeat(room, action.playerId);
      requireThat(nominator.alive && !nominator.hasNominated, 'That player cannot nominate again today.', 409);
      requireThat(!nominee.nominated, 'That seat has already been nominated today.', 409);
      const seatAfterNominee = room.players.indexOf(nominee) + 1;
      const order = [...room.players.slice(seatAfterNominee), ...room.players.slice(0, seatAfterNominee)];
      room.ballot = { id: crypto.randomUUID(), nominatorId: nominator.id, nomineeId: nominee.id,
        threshold: Math.ceil(room.players.filter(player => player.alive).length / 2),
        yesIds: [], order: order.map(player => player.id), locked: 0 };
      room.chatsClosed = true;
      nominator.hasNominated = true;
      nominee.nominated = true;
      record(room, `${nominator.name} nominated ${nominee.name}.`);
      break;
    }
    case 'vote':
      requireThat(!isHost, 'Only seated players vote.', 403);
      setHand(room, actor, action.yes);
      break;
    case 'callVote': {
      requireThat(room.ballot && room.ballot.id === action.ballotId, 'That vote is no longer open.', 409);
      const voter = getSeat(room, action.playerId);
      requireThat(voter.callOnly === true, 'Connected players control their own hands.', 403);
      setHand(room, voter, action.yes);
      break;
    }
    case 'advanceVote':
      requireThat(room.ballot, 'There is no open vote.', 409);
      room.ballot.locked++;
      if (room.ballot.locked === room.ballot.order.length) closeBallot(room);
      break;
    case 'closeBallot':
      closeBallot(room);
      break;
    case 'resolve': {
      requireThat(room.phase === 'day' && !room.ballot, 'Finish the current vote before ending the day.', 409);
      requireThat(typeof action.execute === 'boolean', 'Choose whether to execute.');
      if (action.execute) requireThat(room.blockId, 'Nobody is up for execution.', 409);
      recallChats(room, true, action.execute);
      break;
    }
    case 'end': {
      const outcome = field(action.outcome, 'a game result', 120);
      clearChatRooms(room);
      room.phase = 'ended';
      delete room.nightVitals;
      room.outcome = outcome;
      room.ballot = null;
      record(room, `Game ended. ${outcome}`);
      break;
    }
    case 'reset':
      requireThat(room.phase === 'ended', 'Finish this game before starting another.', 409);
      clearChatRooms(room);
      room.chatsClosed = false;
      room.players = room.players.map(player => freshPlayer(player.id, player.name, player.token, player.callOnly === true));
      Object.assign(room, { phase: 'lobby', day: 0, ballot: null, blockId: null, highVotes: 0,
        outcome: '', log: [], messages: [] });
      record(room, 'A new game opened at this table.');
      break;
    default:
      throw new GameError('Unknown table action.');
  }
}
