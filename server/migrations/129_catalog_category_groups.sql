-- The catalog, its filters and the admin form know four categories. An import
-- release stored detailed ones ("church", "palace") in the same column; keep the
-- detail in source_category, where the other imports have it.
-- The mapping is the one of normalizeCatalogCategory in src/catalog/contracts.ts.
UPDATE location_catalog
SET source_category = COALESCE(NULLIF(btrim(source_category), ''), btrim(category)),
    category = CASE
      WHEN lower(btrim(category)) IN (
        'food', 'restaurant', 'cafe', 'market', 'farm-tasting', 'food-workshop',
        'food-production-tour', 'beverage-production-tour'
      ) THEN 'food'
      WHEN lower(btrim(category)) IN (
        'entertainment', 'theatre', 'circus', 'zoo', 'water-park', 'karting', 'active-recreation'
      ) THEN 'entertainment'
      WHEN lower(btrim(category)) IN ('nature', 'park', 'reserve', 'lake', 'forest', 'trail') THEN 'nature'
      ELSE 'culture'
    END
WHERE category NOT IN ('culture', 'food', 'nature', 'entertainment');
