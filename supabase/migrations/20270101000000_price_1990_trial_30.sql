-- Pro is now ฿1,990 a year before VAT (฿2,129.30 charged); ฿249 a month is unchanged. New accounts get a 30-day trial.
-- Charges already made keep their amounts, and trials already running keep their end dates.
create or replace function public.plan_price(p_plan text) returns int language sql immutable set search_path = '' as $$
  select case p_plan when 'pro_year' then 212930 when 'pro_month' then 26643 end
$$;
alter table public.subscriptions alter column trial_ends_at set default now() + interval '30 days';
