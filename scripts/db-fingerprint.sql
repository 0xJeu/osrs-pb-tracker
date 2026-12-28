\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned

SET TIME ZONE 'UTC';

-- Every table in public, so a newly added table cannot be silently left out.
SELECT table_name || '|' || (xpath('/row/fingerprint/text()', query_to_xml(format(
  'SELECT count(*) || ''|'' || coalesce(md5(string_agg(md5(row_to_json(t)::text), '''' ORDER BY md5(row_to_json(t)::text))), md5('''')) AS fingerprint FROM public.%I t',
  table_name
), false, true, '')))[1]::text
FROM (SELECT tablename AS table_name FROM pg_tables WHERE schemaname = 'public') application_tables
ORDER BY table_name;

SELECT 'constraints|' || count(*) || '|' ||
  coalesce(md5(string_agg(conname || ':' || pg_get_constraintdef(oid), ',' ORDER BY conname)), md5(''))
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace;

SELECT 'indexes|' || count(*) || '|' ||
  coalesce(md5(string_agg(indexname || ':' || indexdef, ',' ORDER BY indexname)), md5(''))
FROM pg_indexes
WHERE schemaname = 'public';

SELECT 'sequences|' || count(*) || '|' ||
  coalesce(
    md5(string_agg(sequencename || ':' || coalesce(last_value::text, 'null'), ',' ORDER BY sequencename)),
    md5('')
  )
FROM pg_sequences
WHERE schemaname = 'public';
