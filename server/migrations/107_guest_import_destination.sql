-- The guest planner stored the code of its region ("belarus", "brest-region") as the
-- destination of an imported trip, where people and Alesya read plain text. Write the
-- name in the language of the import: the generated trip name or the owner's profile tells it.
WITH imported AS (
  SELECT t.id, t.route_json ->> 'destination' AS code,
         CASE
           WHEN t.name LIKE 'Route: %' THEN 'en'
           WHEN t.name LIKE '路线: %' THEN 'zh'
           WHEN lower(u.profile_json ->> 'language') LIKE 'be%' THEN 'be'
           WHEN t.name LIKE 'Маршрут: %' THEN 'ru'
           WHEN lower(u.profile_json ->> 'language') LIKE 'en%' THEN 'en'
           WHEN lower(u.profile_json ->> 'language') LIKE 'zh%' THEN 'zh'
           ELSE 'ru'
         END AS locale
  FROM trips t
  LEFT JOIN users u ON u.id::text = t.owner_id::text
  WHERE t.route_json ->> 'source' = 'guest-planner'
     OR t.creation_state_json #>> '{departureLocation,source}' = 'guest-planner'
),
names (code, locale, name) AS (
  VALUES
    ('belarus', 'ru', 'Беларусь'), ('belarus', 'en', 'Belarus'),
    ('belarus', 'be', 'Беларусь'), ('belarus', 'zh', '白俄罗斯'),
    ('minsk', 'ru', 'Минск'), ('minsk', 'en', 'Minsk'),
    ('minsk', 'be', 'Мінск'), ('minsk', 'zh', '明斯克'),
    ('minsk-region', 'ru', 'Минская область'), ('minsk-region', 'en', 'Minsk Region'),
    ('minsk-region', 'be', 'Мінская вобласць'), ('minsk-region', 'zh', '明斯克州'),
    ('brest-region', 'ru', 'Брестская область'), ('brest-region', 'en', 'Brest Region'),
    ('brest-region', 'be', 'Брэсцкая вобласць'), ('brest-region', 'zh', '布列斯特州'),
    ('grodno-region', 'ru', 'Гродненская область'), ('grodno-region', 'en', 'Grodno Region'),
    ('grodno-region', 'be', 'Гродзенская вобласць'), ('grodno-region', 'zh', '格罗德诺州'),
    ('vitebsk-region', 'ru', 'Витебская область'), ('vitebsk-region', 'en', 'Vitebsk Region'),
    ('vitebsk-region', 'be', 'Віцебская вобласць'), ('vitebsk-region', 'zh', '维捷布斯克州'),
    ('gomel-region', 'ru', 'Гомельская область'), ('gomel-region', 'en', 'Gomel Region'),
    ('gomel-region', 'be', 'Гомельская вобласць'), ('gomel-region', 'zh', '戈梅利州'),
    ('mogilev-region', 'ru', 'Могилёвская область'), ('mogilev-region', 'en', 'Mogilev Region'),
    ('mogilev-region', 'be', 'Магілёўская вобласць'), ('mogilev-region', 'zh', '莫吉廖夫州')
)
UPDATE trips t
SET route_json = jsonb_set(t.route_json, '{destination}', to_jsonb(names.name))
FROM imported
JOIN names ON names.code = imported.code AND names.locale = imported.locale
WHERE t.id = imported.id;
