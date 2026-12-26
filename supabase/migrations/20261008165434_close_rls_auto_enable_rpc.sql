-- Fase 1: de auto-RLS-hook van het platform niet via de API bereikbaar.
--
-- public.rls_auto_enable() is de event-trigger-functie achter de projectinstelling
-- "automatische RLS". Hij is SECURITY DEFINER en heeft geen expliciete ACL, dus
-- PUBLIC mag hem uitvoeren: via /rest/v1/rpc/rls_auto_enable aanroepbaar door anon
-- en authenticated (Supabase-advisor 0028 en 0029). Veel kwaad kan hij buiten een
-- DDL-event niet doen (hij zet alleen RLS aan op net aangemaakte tabellen), maar
-- het is een functie in een blootgesteld schema en het botst met "anon krijgt niets".
--
-- Een event trigger controleert EXECUTE niet bij het afvuren, dus de hook blijft
-- werken; de test in supabase/tests/access.sql en een probe bij het toepassen
-- bewijzen dat een nieuwe tabel nog steeds RLS krijgt.
--
-- Teruggedraaid met: grant execute on function public.rls_auto_enable() to public;
--
-- Alleen toepassen op het eigen tracker-project, nooit op een ander project.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end
$$;
