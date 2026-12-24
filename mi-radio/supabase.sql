create table if not exists estado (
  id text primary key,
  datos jsonb not null
);

alter table estado enable row level security;

create table if not exists radio_rooms (
  id uuid primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists radio_room_peers (
  room_id uuid not null references radio_rooms(id) on delete cascade,
  peer_id uuid not null,
  name text not null,
  seen_at timestamptz not null default now(),
  primary key (room_id, peer_id)
);

create index if not exists radio_room_peers_seen_at_idx
  on radio_room_peers (room_id, seen_at desc);

create table if not exists radio_signals (
  id bigint generated always as identity primary key,
  room_id uuid not null references radio_rooms(id) on delete cascade,
  sender_id uuid not null,
  target_id uuid not null,
  kind text not null check (kind in ('offer', 'answer', 'candidate')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists radio_signals_target_idx
  on radio_signals (room_id, target_id, id);

alter table radio_rooms enable row level security;
alter table radio_room_peers enable row level security;
alter table radio_signals enable row level security;

insert into estado (id, datos)
values (
  'radio',
  jsonb_build_object(
    'nombre', 'Mi Radio',
    'auto', true,
    'fuente', 'mp3',
    'programas', '[]'::jsonb,
    'videos', '[]'::jsonb,
    'tracks', '[]'::jsonb,
    'imagenes', '[]'::jsonb,
    'cola', '[]'::jsonb,
    'colaInicio', null,
    'playlists', '[]'::jsonb,
    'session', null,
    'callRoom', null,
    'rotacionInicio', now(),
    'videoInicio', now(),
    'jingleCada', 4,
    'top', '[]'::jsonb,
    'artistas', '[]'::jsonb,
    'noticias', '[]'::jsonb,
    'aviso', '',
    'chat', '[]'::jsonb,
    'reacciones', '[]'::jsonb,
    'votados', '[]'::jsonb,
    'rateLimits', '[]'::jsonb
  )
)
on conflict (id) do nothing;

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'radio-media',
  'radio-media',
  true,
  52428800,
  array['audio/mpeg', 'image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
