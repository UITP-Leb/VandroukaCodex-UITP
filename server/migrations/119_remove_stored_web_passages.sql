-- Passages of web pages were stored between the reference texts of Alesya, without
-- a date and together with the question they were found for. They are a copy of
-- public pages, are no longer written or searched, and outranked the catalog.
DELETE FROM knowledge_chunks WHERE source = 'web_cache';
