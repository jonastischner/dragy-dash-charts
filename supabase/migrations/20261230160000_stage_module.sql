-- WP-Modul: Rallyes, Strecken, Läufe, Video-Zuordnungen und Tagesaufzeichnungen
-- im Konto. Wie die cloud_*-Tabellen spiegelt cloud_stage_items den lokalen
-- Speicher (Client-IDs, jsonb, Löschmarken), nur alle Arten in einer Tabelle.
--
-- rev zählt je Datensatz hoch. Der Client schreibt nur auf die Fassung, die er
-- kennt (update … where rev = n) – so überschreibt kein Gerät unbemerkt ein anderes.

CREATE TABLE public.cloud_stage_items (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('rallies', 'courses', 'runs', 'videos', 'recordings')),
  id text NOT NULL,
  data jsonb NOT NULL,
  updated_at bigint NOT NULL,
  deleted boolean NOT NULL DEFAULT false,
  rev bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, kind, id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cloud_stage_items TO authenticated;
GRANT ALL ON public.cloud_stage_items TO service_role;
ALTER TABLE public.cloud_stage_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own stage items" ON public.cloud_stage_items FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Messpunkte als gepackte Dateien (höchstens 5 MB je Teil) unter
-- "<user_id>/<art>/<id>/<teil>-<prüfsumme>.wps", nicht öffentlich.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stage-data', 'stage-data', false, 5242880, array['application/octet-stream'])
on conflict (id) do nothing;

create policy "own stage data select"
on storage.objects for select to authenticated
using (bucket_id = 'stage-data' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "own stage data insert"
on storage.objects for insert to authenticated
with check (bucket_id = 'stage-data' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "own stage data update"
on storage.objects for update to authenticated
using (bucket_id = 'stage-data' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'stage-data' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "own stage data delete"
on storage.objects for delete to authenticated
using (bucket_id = 'stage-data' and (storage.foldername(name))[1] = auth.uid()::text);
