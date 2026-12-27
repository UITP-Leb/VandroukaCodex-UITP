-- The news admin promises that a smaller number stands higher, the list used the
-- opposite order. The bundled articles turn their numbers round, so the feed looks
-- the same as before. A number that an editor has set is already meant this way.
UPDATE news_articles
SET position = 80 - position
WHERE (id, position) IN (
  ('7-places', 70), ('top-10-sanatoriums', 60), ('with-kids', 50),
  ('gastro-guide', 30), ('cycling-routes', 20), ('castle-ghosts', 10)
);
