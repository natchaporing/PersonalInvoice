-- A plain receipt (ใบเสร็จรับเงิน): acknowledges payment, is not a tax invoice and never carries VAT.
alter type document_type add value if not exists 'receipt' after 'invoice';

-- issue_document as in 20261017000000, plus the RC number series and the no-VAT rule for plain receipts.
create or replace function issue_document(p_document_id uuid, p_seller jsonb, p_customer jsonb, p_signers jsonb, p_allow_incomplete_buyer boolean)
returns text language plpgsql set search_path = public as $$
declare
  d documents%rowtype; prefix text; yr int; n int; num text;
begin
  select * into d from documents where id = p_document_id and owner_id = auth.uid() for update;
  if not found then raise exception 'document not found'; end if;
  if d.status <> 'draft' then raise exception 'only drafts can be issued'; end if;
  if not exists (select 1 from document_lines where document_id = d.id) then
    raise exception 'document has no lines';
  end if;
  if d.doc_type in ('credit_note','debit_note') and (d.ref_document_id is null or coalesce(d.reason,'') = '') then
    raise exception 'credit/debit note needs a reference document and a reason';
  end if;
  if d.doc_type in ('tax_invoice','receipt_tax_invoice','credit_note','debit_note') and not coalesce(p_allow_incomplete_buyer, false)
     and (coalesce(p_customer->>'tax_id','') = '' or coalesce(p_customer->>'address_th','') = '') then
    raise exception 'tax documents need buyer tax id and address (Revenue Code s.86/4)';
  end if;
  if d.doc_type = 'receipt' and d.vat <> 0 then
    raise exception 'a plain receipt cannot carry VAT; use a receipt/tax invoice';
  end if;
  if coalesce(p_seller->>'tax_id','') = '' or coalesce(p_seller->>'name_th','') = '' then
    raise exception 'complete your business profile before issuing';
  end if;

  yr := extract(year from d.issue_date)::int;
  insert into document_sequences (owner_id, doc_type, year, last_number)
    values (d.owner_id, d.doc_type, yr, 1)
    on conflict (owner_id, doc_type, year) do update set last_number = document_sequences.last_number + 1
    returning last_number into n;

  prefix := case d.doc_type
    when 'quotation' then 'QT' when 'invoice' then 'INV' when 'receipt' then 'RC' when 'tax_invoice' then 'TX'
    when 'receipt_tax_invoice' then 'RTX' when 'credit_note' then 'CN' else 'DN' end;
  num := prefix || yr || '-' || lpad(n::text, 4, '0');

  update documents set status = 'issued', number = num,
    seller_snapshot = p_seller, customer_snapshot = p_customer, signers_snapshot = p_signers,
    verify_code = substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)
    where id = d.id;
  insert into audit_log (owner_id, document_id, action, detail)
    values (d.owner_id, d.id, 'issued', jsonb_build_object('number', num, 'incomplete_buyer', coalesce(p_allow_incomplete_buyer, false)));
  return num;
end $$;
