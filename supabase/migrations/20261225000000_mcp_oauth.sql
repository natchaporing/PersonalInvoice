-- MCP connector (Claude and other AI assistants): OAuth 2.1 clients, authorization codes and grants.
-- The server has no service key, so these tables live in the private schema and are reached only through the
-- functions below. Tokens are stored as SHA-256 hashes; the Supabase session behind a grant is stored encrypted
-- by the app (MCP_SECRET), so a copy of the database alone cannot act for the owner.

create table private.mcp_clients (
  id text primary key check (length(id) >= 20),
  name text not null check (length(name) between 1 and 200),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  created_at timestamptz not null default now()
);

create table private.mcp_codes (
  code_hash text primary key,
  client_id text not null references private.mcp_clients on delete cascade,
  owner_id uuid not null references auth.users on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text,
  session text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table private.mcp_grants (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references private.mcp_clients on delete cascade,
  owner_id uuid not null references auth.users on delete cascade,
  scope text,
  access_hash text not null unique,
  access_expires_at timestamptz not null,
  refresh_hash text not null unique,
  session text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index mcp_grants_owner on private.mcp_grants (owner_id);

-- Dynamic client registration (RFC 7591). Anyone may register; only the owner's password grants access.
create function public.mcp_register_client(p_id text, p_name text, p_redirect_uris text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from private.mcp_clients) >= 500 then raise exception 'too many registered clients'; end if;
  if exists (select 1 from unnest(p_redirect_uris) u where u !~ '^(https://|http://localhost(:\d+)?/|http://127\.0\.0\.1(:\d+)?/)') then
    raise exception 'redirect_uris must be https (or http on localhost)';
  end if;
  insert into private.mcp_clients (id, name, redirect_uris) values (p_id, left(coalesce(nullif(trim(p_name), ''), 'MCP client'), 200), p_redirect_uris);
end $$;

create function public.mcp_client(p_id text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', id, 'name', name, 'redirect_uris', to_jsonb(redirect_uris)) from private.mcp_clients where id = p_id;
$$;

-- Called with the session the owner just signed in with on the consent page.
create function public.mcp_create_code(p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text, p_scope text, p_session text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from private.mcp_clients where id = p_client_id and p_redirect_uri = any (redirect_uris)) then
    raise exception 'unknown client or redirect_uri';
  end if;
  delete from private.mcp_codes where expires_at < now();
  insert into private.mcp_codes (code_hash, client_id, owner_id, redirect_uri, code_challenge, scope, session, expires_at)
  values (p_code_hash, p_client_id, auth.uid(), p_redirect_uri, p_challenge, p_scope, p_session, now() + interval '10 minutes');
end $$;

-- Authorization code → grant. The code is single-use: it is deleted whether or not the checks pass.
create function public.mcp_exchange_code(p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text,
  p_access_hash text, p_refresh_hash text, p_ttl_seconds int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c private.mcp_codes%rowtype;
begin
  delete from private.mcp_codes where code_hash = p_code_hash returning * into c;
  if not found or c.expires_at < now() or c.client_id <> p_client_id or c.redirect_uri <> p_redirect_uri or c.code_challenge <> p_challenge then
    return null;
  end if;
  insert into private.mcp_grants (client_id, owner_id, scope, access_hash, access_expires_at, refresh_hash, session)
  values (c.client_id, c.owner_id, c.scope, p_access_hash, now() + make_interval(secs => p_ttl_seconds), p_refresh_hash, c.session);
  return jsonb_build_object('scope', c.scope);
end $$;

-- Refresh-token rotation: the old refresh token stops working.
create function public.mcp_refresh(p_refresh_hash text, p_client_id text, p_access_hash text, p_new_refresh_hash text, p_ttl_seconds int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g private.mcp_grants%rowtype;
begin
  update private.mcp_grants
     set access_hash = p_access_hash, access_expires_at = now() + make_interval(secs => p_ttl_seconds), refresh_hash = p_new_refresh_hash
   where refresh_hash = p_refresh_hash and client_id = p_client_id
  returning * into g;
  if not found then return null; end if;
  return jsonb_build_object('scope', g.scope);
end $$;

-- The grant behind an access token, for one MCP request.
create function public.mcp_grant(p_access_hash text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g private.mcp_grants%rowtype;
begin
  update private.mcp_grants set last_used_at = now() where access_hash = p_access_hash and access_expires_at > now() returning * into g;
  if not found then return null; end if;
  return jsonb_build_object('id', g.id, 'owner_id', g.owner_id, 'scope', g.scope, 'session', g.session,
    'client', (select name from private.mcp_clients where id = g.client_id));
end $$;

-- Store the Supabase session after the app refreshed it.
create function public.mcp_save_session(p_access_hash text, p_session text) returns void language sql security definer set search_path = '' as $$
  update private.mcp_grants set session = p_session where access_hash = p_access_hash and access_expires_at > now();
$$;

-- Settings: the owner's connected apps, and disconnecting one.
create function public.mcp_my_grants() returns table (id uuid, client text, created_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.id, c.name, g.created_at, g.last_used_at
  from private.mcp_grants g join private.mcp_clients c on c.id = g.client_id
  where g.owner_id = auth.uid() order by g.created_at desc;
$$;

create function public.mcp_revoke_grant(p_id uuid) returns void language sql security definer set search_path = '' as $$
  delete from private.mcp_grants where id = p_id and owner_id = auth.uid();
$$;

revoke execute on function public.mcp_register_client(text, text, text[]) from public;
revoke execute on function public.mcp_client(text) from public;
revoke execute on function public.mcp_create_code(text, text, text, text, text, text) from public;
revoke execute on function public.mcp_exchange_code(text, text, text, text, text, text, int) from public;
revoke execute on function public.mcp_refresh(text, text, text, text, int) from public;
revoke execute on function public.mcp_grant(text) from public;
revoke execute on function public.mcp_save_session(text, text) from public;
revoke execute on function public.mcp_my_grants() from public;
revoke execute on function public.mcp_revoke_grant(uuid) from public;
grant execute on function public.mcp_register_client(text, text, text[]) to anon, authenticated;
grant execute on function public.mcp_client(text) to anon, authenticated;
grant execute on function public.mcp_create_code(text, text, text, text, text, text) to authenticated;
grant execute on function public.mcp_exchange_code(text, text, text, text, text, text, int) to anon, authenticated;
grant execute on function public.mcp_refresh(text, text, text, text, int) to anon, authenticated;
grant execute on function public.mcp_grant(text) to anon, authenticated;
grant execute on function public.mcp_save_session(text, text) to anon, authenticated;
grant execute on function public.mcp_my_grants() to authenticated;
grant execute on function public.mcp_revoke_grant(uuid) to authenticated;
-- Hosted Supabase also grants new functions to anon directly (default privileges), not only through public.
revoke execute on function public.mcp_create_code(text, text, text, text, text, text) from anon;
revoke execute on function public.mcp_my_grants() from anon;
revoke execute on function public.mcp_revoke_grant(uuid) from anon;
