-- Commission paid as the client pays: a commission can be split over the quotation's installments, one row each.
alter table public.commissions add column installment_id uuid references public.installments on delete set null;
create index on public.commissions (installment_id);

-- Split an unpaid commission by the installment plan. The original row becomes the first part and the last part takes the
-- rounding, so the parts add up exactly. Runs as the caller, so row-level security applies.
create function public.split_commission(p_id uuid) returns int language plpgsql security invoker set search_path = '' as $$
declare
  c public.commissions%rowtype;
  i record;
  parts int;
  part int;
  done int := 0;
begin
  select * into c from public.commissions where id = p_id for update;
  if not found then raise exception 'Commission not found.'; end if;
  if c.paid_on is not null then raise exception 'This commission is already marked transferred. Undo that before splitting it.'; end if;
  if c.installment_id is not null then raise exception 'This commission is already split by installment.'; end if;
  if exists (select 1 from public.documents d where d.id = c.quotation_id and d.status = 'void') then
    raise exception 'The quotation is void or missing.';
  end if;
  select count(*) into parts from public.installments where quotation_id = c.quotation_id;
  if parts < 2 then raise exception 'The quotation has no installments to split by.'; end if;
  for i in select id, pct_bps, row_number() over (order by position) as n from public.installments where quotation_id = c.quotation_id order by position loop
    part := case when i.n = parts then c.amount - done else round(c.amount::numeric * i.pct_bps / 10000)::int end;
    if part <= 0 then raise exception 'The commission is too small to split.'; end if;
    done := done + part;
    if i.n = 1 then
      update public.commissions set installment_id = i.id, amount = part, wht = round(part::numeric * c.wht_bps / 10000)::int where id = c.id;
    else
      insert into public.commissions (owner_id, quotation_id, payee_id, payee_name, payee_account, basis, rate_bps, amount, wht_bps, wht, note, created_at, installment_id)
      values (c.owner_id, c.quotation_id, c.payee_id, c.payee_name, c.payee_account, c.basis, c.rate_bps, part, c.wht_bps,
        round(part::numeric * c.wht_bps / 10000)::int, c.note, c.created_at, i.id);
    end if;
  end loop;
  return parts;
end $$;
revoke execute on function public.split_commission(uuid) from public, anon;
grant execute on function public.split_commission(uuid) to authenticated;

-- Fixed search_path on the guards (Supabase linter 0011); they only use built-in functions.
alter function public.guard_issued_document() set search_path = '';
alter function public.guard_contract() set search_path = '';
