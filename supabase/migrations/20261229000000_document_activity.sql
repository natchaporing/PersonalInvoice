-- Activity log for every change to a document, whoever makes it: the owner in the web app, an AI app through the
-- MCP connector, or the client signing a contract online. Database triggers write the entries, so no code path
-- can skip them. audit_log stays append-only (no update or delete policy).

alter table audit_log add column via text not null default 'web' check (via in ('web', 'claude', 'customer'));
create index if not exists audit_log_document_idx on audit_log (document_id, at desc);

-- Who is acting, from the PostgREST request: the MCP connector sends "x-tra-via: claude"; an anonymous request
-- can only be the client on a public signing link. Outside a request (migrations, jobs), "web".
create function private.request_via() returns text language plpgsql stable set search_path = '' as $$
declare h json; c json;
begin
  begin h := nullif(current_setting('request.headers', true), '')::json; exception when others then h := null; end;
  if h->>'x-tra-via' = 'claude' then return 'claude'; end if;
  begin c := nullif(current_setting('request.jwt.claims', true), '')::json; exception when others then c := null; end;
  if c->>'role' = 'anon' then return 'customer'; end if;
  return 'web';
end $$;

create function private.audit_log_set_via() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.via := private.request_via();
  return new;
end $$;
create trigger audit_log_via before insert on audit_log for each row execute function private.audit_log_set_via();

create function private.log_activity(p_owner uuid, p_document uuid, p_action text, p_detail jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (owner_id, document_id, action, detail)
  values (p_owner, p_document, p_action, nullif(jsonb_strip_nulls(coalesce(p_detail, '{}'::jsonb)), '{}'::jsonb));
$$;

-- Documents: created, edited (drafts), paid, voided, status changes, delivery, deleted (drafts).
-- Issuing is logged by issue_document() with the number it assigns; PDF signing and e-Tax by the app.
create function private.log_document_change() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  changed text[];
  parent uuid;
  who text;
begin
  if tg_op = 'INSERT' then
    perform private.log_activity(new.owner_id, new.id, 'created', jsonb_build_object('type', new.doc_type, 'total', new.total));
    foreach parent in array array(select distinct x from unnest(array[new.quotation_id, new.source_document_id, new.ref_document_id]) x where x is not null) loop
      perform private.log_activity(new.owner_id, parent, 'derived', jsonb_build_object('id', new.id, 'type', new.doc_type, 'total', new.total));
    end loop;
    return new;
  end if;

  if tg_op = 'DELETE' then
    select name_th into who from public.customers where id = old.customer_id;
    perform private.log_activity(old.owner_id, old.id, 'deleted', jsonb_build_object('type', old.doc_type, 'total', old.total, 'customer', who));
    return old;
  end if;

  if old.status = 'draft' and new.status = 'draft' then
    select array_agg(n.key order by n.key) into changed
      from jsonb_each(to_jsonb(new)) n join jsonb_each(to_jsonb(old)) o using (key)
      where n.value is distinct from o.value;
    perform private.log_activity(new.owner_id, new.id, 'edited', jsonb_build_object(
      'fields', to_jsonb(changed),
      'total_before', case when old.total <> new.total then old.total end,
      'total', case when old.total <> new.total then new.total end,
      'customer', case when old.customer_id is distinct from new.customer_id then (select name_th from public.customers where id = new.customer_id) end));
  elsif old.status <> new.status then
    if new.status = 'paid' then
      perform private.log_activity(new.owner_id, new.id, 'paid', null);
    elsif new.status = 'void' then
      perform private.log_activity(new.owner_id, new.id, 'voided', jsonb_build_object('number', new.number));
    elsif not (old.status = 'draft' and new.status = 'issued') then
      perform private.log_activity(new.owner_id, new.id, 'status', jsonb_build_object('from', old.status, 'to', new.status));
    end if;
  end if;

  if old.delivered_via is distinct from new.delivered_via then
    perform private.log_activity(new.owner_id, new.id, case when new.delivered_via is null then 'delivery_cleared' else 'delivered' end,
      jsonb_build_object('via', new.delivered_via));
  end if;
  return new;
end $$;
create trigger documents_activity after insert or update or delete on documents
  for each row execute function private.log_document_change();

-- Withholding-tax certificates (50 Tawi) received against a document.
create function private.log_wht_certificate() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.document_id is not null then
    perform private.log_activity(new.owner_id, new.document_id, 'wht_certificate',
      jsonb_build_object('certificate_no', new.certificate_no, 'wht', new.wht_amount));
  end if;
  return null;
end $$;
create trigger wht_certificates_activity after insert on wht_certificates
  for each row execute function private.log_wht_certificate();

-- Commissions on a quotation.
create function private.log_commission() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform private.log_activity(new.owner_id, new.quotation_id, 'commission_added', jsonb_build_object('payee', new.payee_name, 'amount', new.amount));
  elsif tg_op = 'DELETE' then
    perform private.log_activity(old.owner_id, old.quotation_id, 'commission_deleted', jsonb_build_object('payee', old.payee_name, 'amount', old.amount));
  elsif old.paid_on is null and new.paid_on is not null then
    perform private.log_activity(new.owner_id, new.quotation_id, 'commission_paid',
      jsonb_build_object('payee', new.payee_name, 'amount', new.amount - new.wht, 'paid_on', new.paid_on, 'reference', new.paid_reference));
  elsif old.paid_on is not null and new.paid_on is null then
    perform private.log_activity(new.owner_id, new.quotation_id, 'commission_unpaid', jsonb_build_object('payee', new.payee_name));
  else
    perform private.log_activity(new.owner_id, new.quotation_id, 'commission_edited', jsonb_build_object('payee', new.payee_name, 'amount', new.amount));
  end if;
  return null;
end $$;
create trigger commissions_activity after insert or update or delete on commissions
  for each row execute function private.log_commission();

-- Contracts made from a quotation.
create function private.log_contract() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform private.log_activity(new.owner_id, new.quotation_id, 'contract_created', jsonb_build_object('number', new.number));
  elsif tg_op = 'DELETE' then
    perform private.log_activity(old.owner_id, old.quotation_id, 'contract_deleted', jsonb_build_object('number', old.number));
  elsif old.status <> new.status then
    perform private.log_activity(new.owner_id, new.quotation_id, 'contract_' || case
        when new.status = 'sent' then 'sent' when new.status = 'signed' then 'signed'
        when new.status = 'void' then 'voided' else 'reopened' end,
      jsonb_build_object('number', new.number, 'signed_via', case when new.status = 'signed' then new.signed_via end,
        'signer', case when new.status = 'signed' then new.client_signer_name end));
  end if;
  return null;
end $$;
create trigger contracts_activity after insert or update or delete on contracts
  for each row execute function private.log_contract();

-- Trigger functions are not meant to be called directly.
revoke all on function private.request_via(), private.audit_log_set_via(), private.log_activity(uuid, uuid, text, jsonb),
  private.log_document_change(), private.log_wht_certificate(), private.log_commission(), private.log_contract() from public, anon, authenticated;

-- Existing documents get the "created" entry they would have had.
insert into audit_log (owner_id, document_id, action, detail, at)
select d.owner_id, d.id, 'created', jsonb_build_object('type', d.doc_type, 'total', d.total), d.created_at
from documents d
where not exists (select 1 from audit_log a where a.document_id = d.id and a.action = 'created');
