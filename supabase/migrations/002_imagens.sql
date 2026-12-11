-- Bucket público para as imagens dos prêmios (só admin envia)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rifas', 'rifas', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy "rifas_imagens_admin_enviar" on storage.objects
  for insert to authenticated with check (bucket_id = 'rifas' and public.is_admin());
create policy "rifas_imagens_admin_atualizar" on storage.objects
  for update to authenticated using (bucket_id = 'rifas' and public.is_admin());
create policy "rifas_imagens_admin_excluir" on storage.objects
  for delete to authenticated using (bucket_id = 'rifas' and public.is_admin());
