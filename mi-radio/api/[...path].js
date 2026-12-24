const crypto = require('node:crypto');

const BUCKET = 'radio-media';
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

function reply(res, status, value) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}

function configuration() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
  if (!url || !key) throw Object.assign(new Error('Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY.'), { status: 503 });
  return { url: url.replace(/\/+$/, ''), key };
}

function supabaseHeaders(key, extra = {}) {
  return {
    apikey: key,
    ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    ...extra,
  };
}

async function supabase(path, options = {}) {
  const { url, key } = configuration();
  const response = await fetch(`${url}${path}`, {
    ...options,
    headers: supabaseHeaders(key, options.headers),
  });
  if (!response.ok) {
    const message = await response.text();
    throw Object.assign(new Error(`Supabase respondió ${response.status}: ${message.slice(0, 300)}`), { status: 502 });
  }
  return response;
}

function defaults() {
  return {
    nombre: 'Mi Radio',
    auto: true,
    fuente: 'mp3',
    programas: [],
    videos: [],
    tracks: [],
    imagenes: [],
    cola: [],
    colaInicio: null,
    playlists: [],
    session: null,
    callRoom: null,
    rotacionInicio: new Date().toISOString(),
    videoInicio: new Date().toISOString(),
    jingleCada: 4,
    top: [],
    artistas: [],
    noticias: [],
    aviso: '',
    chat: [],
    reacciones: [],
    votados: [],
    rateLimits: [],
  };
}

async function loadData() {
  const response = await supabase('/rest/v1/estado?id=eq.radio&select=datos');
  const rows = await response.json();
  if (rows.length) return { ...defaults(), ...rows[0].datos };
  const data = defaults();
  await saveData(data);
  return data;
}

async function saveData(data) {
  await supabase('/rest/v1/estado', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 'radio', datos: data }),
  });
}

function equalSecret(actual, expected) {
  if (!actual || !expected) return false;
  const a = Buffer.from(String(actual));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isAdmin(req) {
  const key = process.env.CLAVE_ADMIN;
  if (!key) return null;
  return equalSecret(req.headers['x-radio-admin'], key);
}

function routeName(req) {
  const route = req.query && req.query.route;
  if (route !== undefined && route !== null && route !== '') {
    return Array.isArray(route) ? route.join('/') : String(route);
  }
  const segments = req.query && req.query.path;
  if (segments !== undefined && segments !== null && segments !== '') {
    return Array.isArray(segments) ? segments.join('/') : String(segments);
  }
  return String(req.url || '').split('?')[0].replace(/^\/api\/?/, '');
}

function bodyOf(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) return JSON.parse(req.body);
  return {};
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

function mediaUrl(path) {
  const { url } = configuration();
  return `${url}/storage/v1/object/public/${BUCKET}/${encodePath(path)}`;
}

function localClock(now) {
  const zone = process.env.RADIO_TIME_ZONE || 'Europe/Madrid';
  const parts = new Intl.DateTimeFormat('es-ES', {
    timeZone: zone,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { dia: values.weekday, hora: `${values.hour}:${values.minute}` };
}

function activeProgram(programs, now) {
  const clock = localClock(now);
  return programs.find(program => {
    const start = program.hora || '00:00';
    const end = program.fin || '24:00';
    return String(program.dia || '').toLowerCase() === clock.dia && start <= clock.hora && clock.hora < end;
  }) || null;
}

function makeRotation(tracks, program, jingleEvery) {
  const music = tracks.filter(track => track.tipo === 'audio' && track.carpeta !== 'jingles');
  const selected = program && program.carpeta
    ? music.filter(track => track.carpeta === program.carpeta)
    : music;
  const base = selected.length ? selected : music;
  const jingles = tracks.filter(track => track.tipo === 'audio' && track.carpeta === 'jingles');
  if (!jingles.length || !jingleEvery || !base.length) return base.length ? base : jingles;
  const rotation = [];
  base.forEach((track, index) => {
    rotation.push(track);
    if ((index + 1) % jingleEvery === 0) rotation.push(jingles[Math.floor(index / jingleEvery) % jingles.length]);
  });
  return rotation;
}

function trackAt(tracks, startedAt, now) {
  if (!tracks.length) return null;
  const durations = tracks.map(track => Math.max(1, Number(track.duracion) || 1));
  const total = durations.reduce((sum, duration) => sum + duration, 0);
  const anchor = Date.parse(startedAt) || now.getTime();
  let offset = ((now.getTime() - anchor) / 1000) % total;
  if (offset < 0) offset += total;
  for (let index = 0; index < tracks.length; index++) {
    if (offset < durations[index]) return { track: tracks[index], seg: Math.floor(offset), dur: durations[index] };
    offset -= durations[index];
  }
  return { track: tracks[0], seg: 0, dur: durations[0] };
}

function sessionAt(session, now) {
  if (!session || !session.tracks || !session.tracks.length) return { current: null, finished: true, total: 0 };
  const durations = session.tracks.map(track => Math.max(1, Number(track.duracion) || 1));
  const total = durations.reduce((sum, duration) => sum + duration, 0);
  const elapsed = (now.getTime() - (Date.parse(session.startedAt) || now.getTime())) / 1000;
  if (elapsed < 0) return { current: null, finished: false };
  if (elapsed >= total) return { current: null, finished: true, total };
  let offset = elapsed;
  for (let index = 0; index < session.tracks.length; index++) {
    if (offset < durations[index]) {
      return {
        current: { track: session.tracks[index], seg: Math.floor(offset), dur: durations[index] },
        finished: false,
        total,
      };
    }
    offset -= durations[index];
  }
  return { current: null, finished: true, total };
}

function videoAt(videos, now, startedAt) {
  const total = videos.reduce((sum, video) => sum + Math.max(0, Number(video.dur) || 0), 0);
  if (!total) return null;
  const anchor = Date.parse(startedAt) || now.getTime();
  let offset = ((now.getTime() - anchor) / 1000) % total;
  if (offset < 0) offset += total;
  for (const video of videos) {
    const duration = Math.max(0, Number(video.dur) || 0);
    if (offset < duration) return { id: video.id, titulo: video.titulo, seg: Math.floor(offset), dur: duration };
    offset -= duration;
  }
  return null;
}

function publicTrack(track, seg) {
  return {
    path: track.path,
    nombre: track.nombre,
    carpeta: track.carpeta || '',
    duracion: Number(track.duracion) || 0,
    seg,
    url: mediaUrl(track.path),
    portada: track.portada || null,
  };
}

async function currentState(data, persistQueue = true) {
  const now = new Date();
  const program = activeProgram(data.programas || [], now);
  let current = null;
  if (data.auto) {
    const rotation = makeRotation(data.tracks || [], program, Number(data.jingleCada) || 0);
    current = trackAt(rotation, data.rotacionInicio, now);
  }

  let activeSession = null;
  if (data.session) {
    const playback = sessionAt(data.session, now);
    if (playback.finished) {
      data.rotacionInicio = new Date(Date.parse(data.session.startedAt) + playback.total * 1000).toISOString();
      data.session = null;
      if (persistQueue) await saveData(data);
    } else if (playback.current) {
      current = playback.current;
      activeSession = {
        id: data.session.id,
        nombre: data.session.nombre,
        startedAt: data.session.startedAt,
      };
    }
  }

  if (!activeSession && data.auto && data.cola.length && data.colaInicio) {
    let queueStart = Date.parse(data.colaInicio);
    let elapsed = (now.getTime() - queueStart) / 1000;
    let changed = false;
    while (data.cola.length && elapsed >= Math.max(1, Number(data.cola[0].duracion) || 1)) {
      elapsed -= Math.max(1, Number(data.cola[0].duracion) || 1);
      queueStart += Math.max(1, Number(data.cola[0].duracion) || 1) * 1000;
      data.cola.shift();
      changed = true;
    }
    if (changed) {
      data.colaInicio = data.cola.length ? new Date(queueStart).toISOString() : null;
      if (persistQueue) await saveData(data);
    }
    if (data.cola.length && now.getTime() >= Date.parse(data.colaInicio)) {
      const track = data.cola[0];
      const seg = Math.floor((now.getTime() - Date.parse(data.colaInicio)) / 1000);
      current = { track, seg, dur: Number(track.duracion) || 1 };
    }
  }

  const video = data.auto && data.fuente === 'youtube' ? videoAt(data.videos || [], now, data.videoInicio) : null;
  const currentTrack = current ? publicTrack(current.track, current.seg) : null;
  if (currentTrack) currentTrack.portada = current.track.portada || withCover(data, current.track);
  return {
    nombre: data.nombre,
    auto: !!data.auto,
    fuente: data.fuente || 'mp3',
    live: null,
    cancion: current ? current.track.nombre.replace(/\.mp3$/i, '') : null,
    portada: currentTrack && currentTrack.portada,
    pista: currentTrack,
    video,
    oyentes: null,
    programas: data.programas || [],
    programa: program && program.titulo || null,
    jingleCada: data.jingleCada ?? 4,
    historial: [],
    chat: data.chat || [],
    hablando: [],
    grabaciones: [],
    efectos: [],
    reacciones: data.reacciones || [],
    cola: data.cola || [],
    sesion: activeSession,
  };
}

function safeFilename(value) {
  const name = String(value || '').split(/[\\/]/).pop().trim();
  if (!name || name.length > 180 || name === '.' || name === '..') return null;
  return name.replace(/[^\p{L}\p{N} ._()-]/gu, '_');
}

function safeFolder(value) {
  const folder = String(value || '').trim().replace(/\\/g, '/').split('/').filter(Boolean)
    .map(part => part.replace(/[^\p{L}\p{N}._-]/gu, '_')).filter(part => part !== '.' && part !== '..');
  return folder.slice(0, 4).join('/');
}

function typeFor(name) {
  const extension = name.toLowerCase().split('.').pop();
  if (extension === 'mp3') return { tipo: 'audio', mime: 'audio/mpeg' };
  if (extension === 'jpg' || extension === 'jpeg') return { tipo: 'imagen', mime: 'image/jpeg' };
  if (extension === 'png') return { tipo: 'imagen', mime: 'image/png' };
  if (extension === 'webp') return { tipo: 'imagen', mime: 'image/webp' };
  return null;
}

function withCover(data, track) {
  const stem = track.nombre.replace(/\.[^.]+$/, '').toLowerCase();
  const image = (data.imagenes || []).find(item =>
    item.carpeta === track.carpeta && item.nombre.replace(/\.[^.]+$/, '').toLowerCase() === stem
  ) || (data.imagenes || []).find(item => item.nombre.toLowerCase() === 'logo.png');
  return image ? mediaUrl(image.path) : null;
}

async function signedUpload(body) {
  const name = safeFilename(body.nombre);
  const fileType = name && typeFor(name);
  if (!name || !fileType) throw Object.assign(new Error('Solo se aceptan MP3, JPG, PNG o WebP.'), { status: 400 });
  const folder = safeFolder(body.carpeta);
  const unique = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}-${name}`;
  const path = folder ? `${folder}/${unique}` : unique;
  const response = await supabase(`/storage/v1/object/upload/sign/${BUCKET}/${encodePath(path)}`, {
    method: 'POST',
    headers: { 'x-upsert': 'false' },
  });
  const result = await response.json();
  if (!result.token) throw Object.assign(new Error('Supabase no devolvió un token de subida.'), { status: 502 });
  const { url } = configuration();
  return {
    path,
    tipo: fileType.tipo,
    mime: fileType.mime,
    token: result.token,
    uploadUrl: `${url}/storage/v1/object/upload/sign/${BUCKET}/${encodePath(path)}?token=${encodeURIComponent(result.token)}`,
    publicUrl: mediaUrl(path),
    carpeta: folder,
    nombre: name,
  };
}

function requireAdmin(req, res) {
  const authorized = isAdmin(req);
  if (authorized === null) {
    reply(res, 503, { error: 'Configura CLAVE_ADMIN en Vercel antes de usar el panel.' });
    return false;
  }
  if (!authorized) {
    reply(res, 401, { error: 'Clave de administrador incorrecta.' });
    return false;
  }
  return true;
}

function rateLimit(data, req, now, interval = 800) {
  const remote = String(req.headers['x-forwarded-for'] || 'anonymous').split(',')[0].trim();
  const key = crypto.createHash('sha256').update(remote).digest('hex').slice(0, 24);
  const limits = (data.rateLimits || []).filter(entry => now - entry.at < 60000);
  if (limits.some(entry => entry.key === key && now - entry.at < interval)) return false;
  data.rateLimits = [...limits.filter(entry => entry.key !== key), { key, at: now }].slice(-500);
  return true;
}

function validProgram(program) {
  if (!program || !DAYS.includes(String(program.dia || '').toLowerCase()) || !String(program.titulo || '').trim()) return false;
  const minutes = (value, allowEnd) => {
    if (allowEnd && value === '24:00') return 1440;
    const match = /^(\d{2}):(\d{2})$/.exec(value || '');
    if (!match) return -1;
    const hours = Number(match[1]), mins = Number(match[2]);
    return hours < 24 && mins < 60 ? hours * 60 + mins : -1;
  };
  const start = minutes(program.hora, false), end = minutes(program.fin || '24:00', true);
  return start >= 0 && end > start;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

async function roomExists(roomId) {
  const response = await supabase(`/rest/v1/radio_rooms?id=eq.${roomId}&select=id,name&limit=1`);
  return (await response.json())[0] || null;
}

async function roomPeers(roomId, cutoff) {
  const response = await supabase(`/rest/v1/radio_room_peers?room_id=eq.${roomId}&seen_at=gt.${encodeURIComponent(cutoff)}&select=peer_id,name,seen_at&order=seen_at.desc&limit=6`);
  return response.json();
}

async function touchRoomPeer(roomId, peerId, name) {
  const room = await roomExists(roomId);
  if (!room) return false;
  const cutoff = new Date(Date.now() - 20000).toISOString();
  const peers = await roomPeers(roomId, cutoff);
  if (!peers.some(peer => peer.peer_id === peerId) && peers.length >= 6) {
    throw Object.assign(new Error('La sala alcanzó el límite de 6 participantes.'), { status: 409 });
  }
  await supabase('/rest/v1/radio_room_peers?on_conflict=room_id%2Cpeer_id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      room_id: roomId,
      peer_id: peerId,
      name,
      seen_at: new Date().toISOString(),
    }),
  });
  return { room, peers };
}

module.exports = async function handler(req, res) {
  try {
    const route = routeName(req);
    if (route === 'estado' && req.method === 'GET') {
      const data = await loadData();
      return reply(res, 200, await currentState(data));
    }
    if (route === 'web' && req.method === 'GET') {
      const data = await loadData();
      return reply(res, 200, {
        artistas: data.artistas || [],
        top: data.top || [],
        noticias: data.noticias || [],
        aviso: data.aviso || '',
      });
    }
    if (route === 'chat' && req.method === 'POST') {
      const data = await loadData();
      if (!rateLimit(data, req, Date.now())) return reply(res, 429, { error: 'Espera un momento antes de enviar otro mensaje.' });
      const body = bodyOf(req);
      const texto = String(body.texto || '').trim().slice(0, 200);
      if (texto) {
        data.chat = [...(data.chat || []), {
          nombre: String(body.nombre || 'Oyente').trim().slice(0, 30) || 'Oyente',
          texto,
          peticion: !!body.peticion,
        }].slice(-40);
        await saveData(data);
      }
      return reply(res, 200, { ok: true });
    }
    if (route === 'reaccion' && req.method === 'POST') {
      const body = bodyOf(req);
      if (!['🔥', '❤️', '👏', '😂'].includes(body.e)) return reply(res, 400, { error: 'Reacción no válida.' });
      const data = await loadData();
      if (!rateLimit(data, req, Date.now())) return reply(res, 429, { error: 'Espera un momento antes de enviar otra reacción.' });
      const next = Math.max(0, ...(data.reacciones || []).map(item => Number(item.id) || 0)) + 1;
      data.reacciones = [...(data.reacciones || []), { id: next, e: body.e }].slice(-20);
      await saveData(data);
      return reply(res, 200, { ok: true });
    }
    if (route === 'voto' && req.method === 'POST') {
      const body = bodyOf(req);
      const data = await loadData();
      const entry = (data.top || []).find(item => item.id === body.id);
      if (!entry) return reply(res, 404, { error: 'La canción no existe.' });
      const day = new Date().toISOString().slice(0, 10);
      const remote = String(req.headers['x-forwarded-for'] || 'anonymous').split(',')[0].trim();
      const ip = crypto.createHash('sha256').update(remote).digest('hex').slice(0, 24);
      const key = `${day}:${ip}:${body.id}`;
      data.votados = (data.votados || []).filter(item => item.slice(0, 10) >= day);
      if (data.votados.includes(key)) return reply(res, 429, { error: 'Ya has votado hoy por esta canción.' });
      data.votados.push(key);
      entry.votos = (Number(entry.votos) || 0) + 1;
      await saveData(data);
      return reply(res, 200, { ok: true });
    }

    const roomRoute = /^sala\/([0-9a-f-]{36})(?:\/(presencia|senal|salir))?$/i.exec(route);
    if (roomRoute) {
      const roomId = roomRoute[1].toLowerCase();
      const action = roomRoute[2] || '';
      if (!isUuid(roomId)) return reply(res, 400, { error: 'Identificador de sala no válido.' });
      if (req.method === 'GET' && !action) {
        const peerId = String(req.query && req.query.peerId || '');
        const cursor = Math.max(0, Number(req.query && req.query.since) || 0);
        if (!isUuid(peerId)) return reply(res, 400, { error: 'Participante no válido.' });
        const name = String(req.query && req.query.name || 'Invitado').trim().slice(0, 30) || 'Invitado';
        const presence = await touchRoomPeer(roomId, peerId, name);
        if (!presence) return reply(res, 404, { error: 'La sala ya no existe.' });
        const signalsResponse = await supabase(`/rest/v1/radio_signals?room_id=eq.${roomId}&target_id=eq.${peerId}&id=gt.${cursor}&select=id,sender_id,kind,payload&order=id.asc&limit=50`);
        return reply(res, 200, {
          sala: presence.room,
          participantes: presence.peers.filter(peer => peer.peer_id !== peerId),
          senales: await signalsResponse.json(),
        });
      }
      if (req.method === 'POST' && action === 'presencia') {
        const body = bodyOf(req);
        if (!isUuid(body.peerId)) return reply(res, 400, { error: 'Identificador de participante no válido.' });
        if (!await touchRoomPeer(roomId, body.peerId, String(body.name || 'Invitado').trim().slice(0, 30) || 'Invitado')) {
          return reply(res, 404, { error: 'La sala ya no existe.' });
        }
        return reply(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'senal') {
        const body = bodyOf(req);
        const kinds = ['offer', 'answer', 'candidate'];
        if (!isUuid(body.from) || !isUuid(body.to) || body.from === body.to || !kinds.includes(body.kind) ||
          !body.payload || JSON.stringify(body.payload).length > 12000) {
          return reply(res, 400, { error: 'Señal de conexión no válida.' });
        }
        const cutoff = new Date(Date.now() - 20000).toISOString();
        const peers = await roomPeers(roomId, cutoff);
        if (!peers.some(peer => peer.peer_id === body.from) || !peers.some(peer => peer.peer_id === body.to)) {
          return reply(res, 404, { error: 'Uno de los participantes ya no está en la sala.' });
        }
        const inserted = await supabase('/rest/v1/radio_signals?select=id', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({
            room_id: roomId,
            sender_id: body.from,
            target_id: body.to,
            kind: body.kind,
            payload: body.payload,
          }),
        });
        return reply(res, 200, { id: (await inserted.json())[0].id });
      }
      if (req.method === 'POST' && action === 'salir') {
        const body = bodyOf(req);
        if (!isUuid(body.peerId)) return reply(res, 400, { error: 'Identificador de participante no válido.' });
        await supabase(`/rest/v1/radio_room_peers?room_id=eq.${roomId}&peer_id=eq.${body.peerId}`, { method: 'DELETE' });
        await supabase(`/rest/v1/radio_signals?room_id=eq.${roomId}&sender_id=eq.${body.peerId}`, { method: 'DELETE' });
        await supabase(`/rest/v1/radio_signals?room_id=eq.${roomId}&target_id=eq.${body.peerId}`, { method: 'DELETE' });
        return reply(res, 200, { ok: true });
      }
      return reply(res, 405, { error: 'Método no permitido.' });
    }

    if (!requireAdmin(req, res)) return;
    if (route === 'admin' && req.method === 'GET') {
      const data = await loadData();
      const state = await currentState(data);
      return reply(res, 200, {
        ...state,
        biblioteca: (data.tracks || []).map(track => ({
          ...track,
          portada: track.portada || withCover(data, track),
          url: mediaUrl(track.path),
        })),
        videos: data.videos || [],
        imagenes: data.imagenes || [],
        playlists: data.playlists || [],
        sesion: state.sesion,
        sala: data.callRoom,
      });
    }
    if (req.method !== 'POST') return reply(res, 405, { error: 'Método no permitido.' });

    const body = bodyOf(req);
    const data = await loadData();
    if (route === 'upload-url') return reply(res, 200, await signedUpload(body));
    if (route === 'playlist') {
      const nombre = String(body.nombre || '').trim().slice(0, 80);
      const paths = Array.isArray(body.paths) ? body.paths : [];
      if (!nombre || !paths.length || paths.length > 100 || paths.some(path => typeof path !== 'string')) {
        return reply(res, 400, { error: 'La sesión necesita un nombre y entre 1 y 100 canciones.' });
      }
      const tracks = paths.map(path => (data.tracks || []).find(track => track.path === path && track.tipo === 'audio'));
      if (tracks.some(track => !track)) return reply(res, 400, { error: 'La sesión contiene canciones que no están en la biblioteca.' });
      const existing = body.id && (data.playlists || []).find(item => item.id === body.id);
      if (body.id && !existing) return reply(res, 404, { error: 'La sesión no existe.' });
      if (!existing && (data.playlists || []).length >= 50) return reply(res, 400, { error: 'Ya hay 50 sesiones guardadas; elimina una antes de crear otra.' });
      const playlist = {
        id: existing ? existing.id : crypto.randomUUID(),
        nombre,
        tracks: tracks.map(track => ({
          path: track.path,
          nombre: track.nombre,
          carpeta: track.carpeta || '',
          duracion: Number(track.duracion) || 0,
          portada: track.portada || null,
        })),
      };
      data.playlists = existing
        ? data.playlists.map(item => item.id === existing.id ? playlist : item)
        : [...(data.playlists || []), playlist].slice(-50);
      await saveData(data);
      return reply(res, 200, { ok: true, playlist });
    }
    if (route === 'playlist/eliminar') {
      data.playlists = (data.playlists || []).filter(item => item.id !== body.id);
    } else if (route === 'sesion/iniciar') {
      const playlist = (data.playlists || []).find(item => item.id === body.id);
      if (!playlist || !playlist.tracks.length) return reply(res, 404, { error: 'La sesión guardada no tiene canciones.' });
      data.session = {
        id: crypto.randomUUID(),
        playlistId: playlist.id,
        nombre: playlist.nombre,
        tracks: playlist.tracks,
        startedAt: new Date().toISOString(),
      };
      data.rotacionInicio = new Date(Date.now() + playlist.tracks.reduce((sum, track) => sum + Math.max(1, Number(track.duracion) || 1), 0) * 1000).toISOString();
      data.auto = true;
      data.fuente = 'mp3';
      data.cola = [];
      data.colaInicio = null;
    } else if (route === 'sesion/parar') {
      data.session = null;
      data.rotacionInicio = new Date().toISOString();
    } else if (route === 'sala/crear') {
      if (data.callRoom) {
        await supabase(`/rest/v1/radio_rooms?id=eq.${data.callRoom}`, { method: 'DELETE' });
      }
      const roomId = crypto.randomUUID();
      const created = await supabase('/rest/v1/radio_rooms?select=id,name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ id: roomId, name: `${data.nombre || 'Mi Radio'} · Directo` }),
      });
      data.callRoom = (await created.json())[0].id;
      await saveData(data);
      return reply(res, 200, { ok: true, id: data.callRoom });
    } else if (route === 'sala/cerrar') {
      if (data.callRoom) await supabase(`/rest/v1/radio_rooms?id=eq.${data.callRoom}`, { method: 'DELETE' });
      data.callRoom = null;
    } else if (route === 'medios') {
      const entry = signedUploadMetadata(body, data);
      if (entry.tipo === 'audio' && !(entry.duracion > 0)) return reply(res, 400, { error: 'No se pudo leer la duración del MP3.' });
      if (entry.tipo === 'audio') data.tracks = [...(data.tracks || []).filter(track => track.path !== entry.path), entry];
      else data.imagenes = [...(data.imagenes || []).filter(image => image.path !== entry.path), entry];
      await saveData(data);
      return reply(res, 200, { ok: true });
    }
    else if (route === 'auto') {
      data.auto = !!body.auto;
      if (data.auto) {
        if (!data.session) data.rotacionInicio = new Date().toISOString();
        if (data.cola.length) data.colaInicio = new Date().toISOString();
        data.videoInicio = new Date().toISOString();
      } else {
        data.session = null;
        data.colaInicio = data.cola.length ? new Date(Date.now() + 86400000).toISOString() : null;
      }
    } else if (route === 'saltar') {
      const state = await currentState(data, false);
      if (data.fuente === 'youtube' && state.video) {
        const elapsed = (Date.now() - Date.parse(data.videoInicio)) / 1000;
        data.videoInicio = new Date(Date.now() - (elapsed + state.video.dur - state.video.seg) * 1000).toISOString();
      } else if (data.session && state.pista) {
        const remaining = Math.max(0, state.pista.duracion - state.pista.seg);
        data.session.startedAt = new Date(Date.parse(data.session.startedAt) - remaining * 1000).toISOString();
        if (data.colaInicio) data.colaInicio = new Date(Date.parse(data.colaInicio) - remaining * 1000).toISOString();
      } else if (data.cola.length && data.colaInicio && Date.now() >= Date.parse(data.colaInicio)) {
        data.cola.shift();
        if (data.cola.length) data.colaInicio = new Date().toISOString();
        else data.colaInicio = null;
      } else if (state.pista) {
        const elapsed = (Date.now() - Date.parse(data.rotacionInicio)) / 1000;
        data.rotacionInicio = new Date(Date.now() - (elapsed + state.pista.duracion - state.pista.seg) * 1000).toISOString();
      }
    } else if (route === 'cola') {
      const track = (data.tracks || []).find(item => item.path === body.path);
      if (!track) return reply(res, 404, { error: 'La canción no existe en la biblioteca.' });
      if (!data.cola.length) {
        const state = await currentState(data, false);
        let remaining = state.pista ? Math.max(0, state.pista.duracion - state.pista.seg) : 0;
        if (data.session) {
          const total = data.session.tracks.reduce((sum, item) => sum + Math.max(1, Number(item.duracion) || 1), 0);
          const elapsed = Math.max(0, (Date.now() - Date.parse(data.session.startedAt)) / 1000);
          remaining = Math.max(remaining, total - elapsed);
        }
        data.colaInicio = new Date(Date.now() + remaining * 1000).toISOString();
      }
      data.cola.push(track);
    } else if (route === 'cola/quitar') {
      if (!Number.isInteger(body.indice) || body.indice < 0 || body.indice >= data.cola.length) {
        return reply(res, 400, { error: 'Posición de cola no válida.' });
      }
      data.cola.splice(body.indice, 1);
      if (!data.cola.length) data.colaInicio = null;
    } else if (route === 'cola/vaciar') {
      data.cola = [];
      data.colaInicio = null;
    } else if (route === 'video') {
      const id = String(body.id || '');
      const dur = Math.round(Number(body.dur));
      if (!/^[\w-]{11}$/.test(id) || !(dur > 0)) return reply(res, 400, { error: 'Video no válido.' });
      data.videos = [...(data.videos || []).filter(video => video.id !== id), {
        id, dur, titulo: String(body.titulo || id).slice(0, 100),
      }].slice(-100);
    } else if (route === 'video/seleccionar') {
      const index = (data.videos || []).findIndex(video => video.id === String(body.id || ''));
      if (index < 0) return reply(res, 404, { error: 'El video no existe en la biblioteca.' });
      data.videos = [...data.videos.slice(index), ...data.videos.slice(0, index)];
      data.auto = true;
      data.fuente = 'youtube';
      data.session = null;
      data.rotacionInicio = new Date().toISOString();
      data.videoInicio = new Date().toISOString();
    } else if (route === 'video/quitar') {
      data.videos = (data.videos || []).filter(video => video.id !== body.id);
    } else if (route === 'fuente') {
      data.fuente = body.fuente === 'youtube' ? 'youtube' : 'mp3';
      if (data.fuente === 'youtube') data.session = null;
    } else if (route === 'borrar') {
      const path = String(body.path || '');
      const track = (data.tracks || []).some(item => item.path === path);
      const image = (data.imagenes || []).some(item => item.path === path);
      if (!path || (!track && !image)) return reply(res, 404, { error: 'El archivo no existe.' });
      await supabase(`/storage/v1/object/${BUCKET}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [path] }),
      });
      data.tracks = (data.tracks || []).filter(item => item.path !== path);
      data.imagenes = (data.imagenes || []).filter(item => item.path !== path);
      data.cola = (data.cola || []).filter(item => item.path !== path);
      data.playlists = (data.playlists || []).map(playlist => ({
        ...playlist,
        tracks: playlist.tracks.filter(item => item.path !== path),
      })).filter(playlist => playlist.tracks.length);
      if (data.session && data.session.tracks.some(item => item.path === path)) {
        data.session = null;
        data.rotacionInicio = new Date().toISOString();
      }
      if (!data.cola.length) data.colaInicio = null;
    } else if (route === 'web') {
      for (const field of ['artistas', 'top', 'noticias']) {
        if (Array.isArray(body[field])) data[field] = body[field].slice(0, 60);
      }
      if (typeof body.aviso === 'string') data.aviso = body.aviso.slice(0, 160);
    } else if (route === 'jingles') {
      data.jingleCada = Math.max(0, Math.min(100, parseInt(body.cada, 10) || 0));
    } else if (route === 'programas') {
      if (!Array.isArray(body.programas) || body.programas.length > 100 || !body.programas.every(validProgram)) {
        return reply(res, 400, { error: 'La programación contiene datos no válidos.' });
      }
      data.programas = body.programas.map(program => ({
        dia: program.dia,
        hora: program.hora,
        fin: program.fin || '24:00',
        carpeta: safeFolder(program.carpeta),
        titulo: String(program.titulo).trim().slice(0, 100),
      }));
    } else if (route === 'nombre') {
      data.nombre = String(body.nombre || '').trim().slice(0, 80) || 'Mi Radio';
    } else {
      return reply(res, 404, { error: 'Ruta no encontrada.' });
    }
    await saveData(data);
    return reply(res, 200, { ok: true });
  } catch (error) {
    if (!error.status || error.status >= 500) console.error(error);
    return reply(res, error.status || 500, { error: error.status ? error.message : 'Error interno del servidor.' });
  }
};

function signedUploadMetadata(body, data) {
  const path = String(body.path || '');
  const name = safeFilename(body.nombre);
  const fileType = name && typeFor(name);
  if (!path || path.split('/').includes('..') || !name || !fileType) {
    throw Object.assign(new Error('Metadatos de archivo no válidos.'), { status: 400 });
  }
  const folder = safeFolder(body.carpeta);
  return {
    path,
    nombre: name,
    carpeta: folder,
    tipo: fileType.tipo,
    duracion: Math.round(Number(body.duracion) || 0),
    portada: fileType.tipo === 'imagen' ? mediaUrl(path) : withCover(data, { nombre: name, carpeta: folder }),
  };
}
