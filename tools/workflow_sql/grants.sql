set role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-7333-8333-333333333333',false);
do $$ begin perform cascade_flow_open('cccccccc-0000-7000-8000-000000000001', now()); raise exception 'NOT REFUSED'; exception when insufficient_privilege then raise notice 'ok: authenticated cannot call cascade_flow_open'; end $$;
reset role; set role anon;
do $$ begin perform cascade_flow_tick(); raise exception 'NOT REFUSED'; exception when insufficient_privilege then raise notice 'ok: anon cannot tick'; end $$;
