const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://radio-example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'eyJ-test-service-role';
process.env.CLAVE_ADMIN = 'test-admin-secret';

const handler = require('../api/[...path].js');

test('API de radio sobre Vercel', async t => {
  let data;
  const storageRequests = [];
  const rooms = [];
  const peers = [];
  const signals = [];
  const originalFetch = global.fetch;
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('/rest/v1/estado?')) {
      return new Response(JSON.stringify(data ? [{ datos: data }] : []), { status: 200 });
    }
    if (url.endsWith('/rest/v1/estado') && options.method === 'POST') {
      data = JSON.parse(options.body).datos;
      return new Response(null, { status: 201 });
    }
    if (url.includes('/rest/v1/radio_rooms')) {
      const id = new URL(url).searchParams.get('id');
      if (options.method === 'POST') {
        const room = JSON.parse(options.body);
        rooms.push(room);
        return new Response(JSON.stringify([room]), { status: 201 });
      }
      if (options.method === 'DELETE') {
        const index = rooms.findIndex(room => room.id === id.replace('eq.', ''));
        if (index >= 0) rooms.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      const roomId = new URL(url).searchParams.get('id');
      const matched = rooms.filter(room => !roomId || room.id === roomId.replace('eq.', ''));
      return new Response(JSON.stringify(matched), { status: 200 });
    }
    if (url.includes('/rest/v1/radio_room_peers')) {
      const parsed = new URL(url);
      if (options.method === 'POST') {
        const peer = JSON.parse(options.body);
        const previous = peers.find(item => item.room_id === peer.room_id && item.peer_id === peer.peer_id);
        if (previous) Object.assign(previous, peer);
        else peers.push(peer);
        return new Response(null, { status: 201 });
      }
      if (options.method === 'DELETE') {
        const roomId = parsed.searchParams.get('room_id').replace('eq.', '');
        const peerId = parsed.searchParams.get('peer_id').replace('eq.', '');
        for (let index = peers.length - 1; index >= 0; index--) {
          if (peers[index].room_id === roomId && peers[index].peer_id === peerId) peers.splice(index, 1);
        }
        return new Response(null, { status: 204 });
      }
      const roomId = parsed.searchParams.get('room_id').replace('eq.', '');
      return new Response(JSON.stringify(peers.filter(peer => peer.room_id === roomId)), { status: 200 });
    }
    if (url.includes('/rest/v1/radio_signals')) {
      const parsed = new URL(url);
      if (options.method === 'POST') {
        const signal = { id: signals.length + 1, ...JSON.parse(options.body) };
        signals.push(signal);
        return new Response(JSON.stringify([{ id: signal.id }]), { status: 201 });
      }
      if (options.method === 'DELETE') return new Response(null, { status: 204 });
      const roomId = parsed.searchParams.get('room_id').replace('eq.', '');
      const targetId = parsed.searchParams.get('target_id').replace('eq.', '');
      const cursor = Number(parsed.searchParams.get('id').replace('gt.', ''));
      return new Response(JSON.stringify(signals.filter(item => item.room_id === roomId && item.target_id === targetId && item.id > cursor)), { status: 200 });
    }
    if (url.includes('/storage/v1/object/upload/sign/')) {
      storageRequests.push({ url, options });
      return new Response(JSON.stringify({ token: 'signed-test-token' }), { status: 200 });
    }
    if (url.endsWith('/storage/v1/object/radio-media') && options.method === 'DELETE') {
      storageRequests.push({ url, options });
      return new Response('{}', { status: 200 });
    }
    throw Error(`Solicitud Supabase inesperada: ${url}`);
  };

  function call(path, { method = 'GET', body, admin = true, query = {} } = {}) {
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      end(value) { this.body = value; },
    };
    return handler({
      method,
      url: `/api/${path}`,
      query: { path: path.split('/'), ...query },
      headers: admin ? { 'x-radio-admin': process.env.CLAVE_ADMIN } : {},
      body,
    }, response).then(() => ({
      status: response.statusCode,
      json: JSON.parse(response.body || 'null'),
    }));
  }

  try {
    data = {
      nombre: 'Radio test',
      auto: true,
      fuente: 'mp3',
      programas: [],
      videos: [],
      tracks: [{
        path: 'musica/tema.mp3',
        nombre: 'tema.mp3',
        carpeta: 'musica',
        tipo: 'audio',
        duracion: 180,
      }],
      imagenes: [],
      cola: [],
      colaInicio: null,
      playlists: [],
      session: null,
      callRoom: null,
      rotacionInicio: new Date().toISOString(),
      videoInicio: new Date().toISOString(),
      jingleCada: 0,
      top: [],
      artistas: [],
      noticias: [],
      aviso: '',
      chat: [],
      reacciones: [],
      votados: [],
      rateLimits: [],
    };

    await t.test('protege las rutas de administración', async () => {
      const result = await call('admin', { admin: false });
      assert.equal(result.status, 401);
    });

    await t.test('expone estado sincronizado y una URL pública del MP3', async () => {
      const result = await call('estado', { admin: false });
      assert.equal(result.status, 200);
      assert.equal(result.json.cancion, 'tema');
      assert.match(result.json.pista.url, /storage\/v1\/object\/public\/radio-media\/musica\/tema\.mp3$/);
    });

    await t.test('resuelve la ruta catch-all desde la URL si falta el parámetro path', async () => {
      const result = await call('estado', { admin: false, query: { path: undefined } });
      assert.equal(result.status, 200);
      assert.equal(result.json.cancion, 'tema');
    });

    await t.test('gestiona la cola sin perder la duración de la pista', async () => {
      const add = await call('cola', { method: 'POST', body: { path: 'musica/tema.mp3' } });
      assert.equal(add.status, 200);
      let admin = await call('admin');
      assert.equal(admin.json.cola.length, 1);
      assert.equal(admin.json.cola[0].nombre, 'tema.mp3');
      assert.equal((await call('cola/quitar', { method: 'POST', body: { indice: 0 } })).status, 200);
      assert.equal((await call('cola/quitar', { method: 'POST', body: { indice: 0 } })).status, 400);
      await call('cola', { method: 'POST', body: { path: 'musica/tema.mp3' } });
      await call('cola/vaciar', { method: 'POST', body: {} });
      admin = await call('admin');
      assert.equal(admin.json.cola.length, 0);
    });

    await t.test('guarda sesiones de biblioteca y las sincroniza al iniciar', async () => {
      const invalid = await call('playlist', { method: 'POST', body: { nombre: 'Sesión inválida', paths: ['no-existe.mp3'] } });
      assert.equal(invalid.status, 400);
      const saved = await call('playlist', {
        method: 'POST',
        body: { nombre: 'Turno de noche', paths: ['musica/tema.mp3'] },
      });
      assert.equal(saved.status, 200);
      const started = await call('sesion/iniciar', { method: 'POST', body: { id: saved.json.playlist.id } });
      assert.equal(started.status, 200);
      const state = await call('estado', { admin: false });
      assert.equal(state.json.sesion.nombre, 'Turno de noche');
      assert.equal(state.json.pista.nombre, 'tema.mp3');
      data.session.startedAt = new Date(Date.now() - 181000).toISOString();
      const after = await call('estado', { admin: false });
      assert.equal(after.json.sesion, null);
      assert.equal(data.session, null);
      assert.equal((await call('sesion/parar', { method: 'POST' })).status, 200);
    });

    await t.test('permite buscar y seleccionar videos guardados para emitirlos', async () => {
      data.videos = [
        { id: 'aaaaaaaaaaa', dur: 120, titulo: 'Primera canción' },
        { id: 'bbbbbbbbbbb', dur: 150, titulo: 'Video elegido' },
      ];
      const selected = await call('video/seleccionar', {
        method: 'POST',
        body: { id: 'bbbbbbbbbbb' },
      });
      assert.equal(selected.status, 200);
      assert.deepEqual(data.videos.map(video => video.id), ['bbbbbbbbbbb', 'aaaaaaaaaaa']);
      const admin = await call('admin');
      assert.equal(admin.json.fuente, 'youtube');
      assert.equal(admin.json.video.id, 'bbbbbbbbbbb');
      const removed = await call('video/quitar', {
        method: 'POST',
        body: { id: 'aaaaaaaaaaa' },
        query: { path: ['estado'], route: 'video/quitar' },
      });
      assert.equal(removed.status, 200);
      assert.deepEqual(data.videos.map(video => video.id), ['bbbbbbbbbbb']);
      assert.equal((await call('video/seleccionar', {
        method: 'POST',
        body: { id: 'ccccccccccc' },
      })).status, 404);
    });

    await t.test('crea salas P2P y enruta señales solo a participantes', async () => {
      assert.equal((await call('sala/crear', { method: 'POST', admin: false })).status, 401);
      const created = await call('sala/crear', {
        method: 'POST',
        query: { path: ['estado'], route: 'sala/crear' },
      });
      assert.equal(created.status, 200);
      const roomId = created.json.id;
      const alice = 'a3d19e8e-4e77-45a1-8ac5-a17eab85c101';
      const bob = 'b3d19e8e-4e77-45a1-8ac5-a17eab85c102';
      assert.equal((await call(`sala/${roomId}/presencia`, { method: 'POST', body: { peerId: alice, name: 'Ana' }, admin: false })).status, 200);
      assert.equal((await call(`sala/${roomId}/presencia`, { method: 'POST', body: { peerId: bob, name: 'Luis' }, admin: false })).status, 200);
      for (const peerId of [
        'c3d19e8e-4e77-45a1-8ac5-a17eab85c103',
        'd3d19e8e-4e77-45a1-8ac5-a17eab85c104',
        'e3d19e8e-4e77-45a1-8ac5-a17eab85c105',
        'f3d19e8e-4e77-45a1-8ac5-a17eab85c106',
      ]) assert.equal((await call(`sala/${roomId}/presencia`, { method: 'POST', body: { peerId, name: 'Invitado' }, admin: false })).status, 200);
      const overflow = await call(`sala/${roomId}/presencia`, {
        method: 'POST', admin: false, body: { peerId: '03d19e8e-4e77-45a1-8ac5-a17eab85c107', name: 'Extra' },
      });
      assert.equal(overflow.status, 409);
      const room = await call(`sala/${roomId}`, { admin: false, query: { peerId: alice, since: '0' } });
      assert.ok(room.json.participantes.some(person => person.name === 'Luis'));
      const invalid = await call(`sala/${roomId}/senal`, {
        method: 'POST',
        admin: false,
        body: { from: alice, to: bob, kind: 'arbitrary', payload: {} },
      });
      assert.equal(invalid.status, 400);
      const sent = await call(`sala/${roomId}/senal`, {
        method: 'POST',
        admin: false,
        body: { from: alice, to: bob, kind: 'offer', payload: { type: 'offer', sdp: 'test' } },
      });
      assert.equal(sent.status, 200);
      const received = await call(`sala/${roomId}`, { admin: false, query: { peerId: bob, since: 0 } });
      assert.equal(received.json.senales[0].sender_id, alice);
      assert.equal((await call(`sala/${roomId}/salir`, { method: 'POST', admin: false, body: { peerId: bob } })).status, 200);
      assert.equal((await call(`sala/${roomId}`, { admin: false, query: { peerId: bob, since: 0 } })).status, 200);
      assert.equal((await call('sala/cerrar', { method: 'POST' })).status, 200);
      assert.equal((await call(`sala/${roomId}`, { admin: false, query: { peerId: bob, since: 0 } })).status, 404);
    });

    await t.test('emite URLs firmadas para subida y registra la biblioteca', async () => {
      const signed = await call('upload-url', {
        method: 'POST',
        body: { nombre: 'nuevo.mp3', carpeta: 'sesiones' },
      });
      assert.equal(signed.status, 200);
      assert.equal(signed.json.token, 'signed-test-token');
      assert.match(signed.json.path, /^sesiones\/\d+-[a-f0-9]+-nuevo\.mp3$/);
      const saved = await call('medios', {
        method: 'POST',
        body: { path: signed.json.path, nombre: signed.json.nombre, carpeta: 'sesiones', duracion: 95 },
      });
      assert.equal(saved.status, 200);
      const admin = await call('admin');
      assert.ok(admin.json.biblioteca.some(track => track.path === signed.json.path));
      assert.equal(storageRequests.length, 1);
    });

    await t.test('rechaza una franja horaria inválida y limita el chat', async () => {
      const invalid = await call('programas', {
        method: 'POST',
        body: { programas: [{ dia: 'Lunes', hora: '99:99', fin: '24:00', titulo: 'Mal' }] },
      });
      assert.equal(invalid.status, 400);
      const valid = await call('programas', {
        method: 'POST',
        body: { programas: [{ dia: 'Lunes', hora: '22:00', fin: '23:00', titulo: 'Noche' }] },
      });
      assert.equal(valid.status, 200);
      assert.equal((await call('chat', { method: 'POST', admin: false, body: { texto: 'hola' } })).status, 200);
      assert.equal((await call('chat', { method: 'POST', admin: false, body: { texto: 'spam' } })).status, 429);
    });
  } finally {
    global.fetch = originalFetch;
  }
});
