-- Corrects stored catalog content. The bundled catalog no longer rewrites rows
-- that already exist, so its corrections reach a running site through this file.
-- Every statement matches the exact old value: a row that an editor has changed,
-- an empty table and a second run are left as they are.

-- City, region and season were once appended to the descriptions of the bundled
-- places. They have their own columns and their own lines on the card.
UPDATE location_catalog lc
SET description = regexp_replace(lc.description, tail.ru, ''),
    description_ru = regexp_replace(lc.description_ru, tail.ru, ''),
    description_en = regexp_replace(lc.description_en, tail.en, ''),
    description_be = regexp_replace(regexp_replace(lc.description_be, tail.ru, ''), tail.be, ''),
    description_zh = regexp_replace(regexp_replace(lc.description_zh, tail.ru, ''), tail.zh, ''),
    rag_status = 'pending',
    rag_indexed_at = NULL
FROM (VALUES (
  '\s+Город: [^\n]{1,80}\. Область: [^\n]{1,40}\.( Лучший сезон: [^\n]{1,200}\.)?\s*$',
  '\s+(Горад|Населены пункт): [^\n]{1,80}\. (Вобласць|Рэгіён): [^\n]{1,40}\.( Найлепшы сезон: [^\n]{1,200}\.)?\s*$',
  '\s+(City|Locality): [^\n]{1,80}\. Region: [^\n]{1,40}\.( Best season: [^\n]{1,200}\.)?\s*$',
  '(城市|地点)：[^\n]{1,40}[；。]地区：[^\n]{1,120}$'
)) AS tail(ru, be, en, zh)
WHERE lc.description ~ tail.ru OR lc.description_ru ~ tail.ru
   OR lc.description_be ~ tail.ru OR lc.description_be ~ tail.be
   OR lc.description_zh ~ tail.ru OR lc.description_zh ~ tail.zh
   OR lc.description_en ~ tail.en;

-- Working notes and English words left in the texts, and HTML codes that an
-- import stored undecoded.
DO $$
DECLARE
  pair text[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['Главная visitor-точка национального', 'Главный визит-центр национального'],
    ['Visitor-точка национального', 'Визит-центр национального'],
    ['Орнитологическая visitor-точка в Турове', 'Орнитологическая станция в Турове'],
    ['летние площадки и event-инфраструктуру.', 'летние площадки и инфраструктуру для мероприятий.'],
    [' В каталоге отмечено как региональная природная точка.', ''],
    [' Listed as a regional nature point.', ''],
    [' Listed as a regional natural attraction; suggested season: May–September.', ' Suggested season: May–September.'],
    [' У каталогу адзначана як рэгіянальны прыродны аб''ект; рэкамендаваны сезон — май–верасень.', ' Рэкамендаваны сезон — май–верасень.'],
    ['，被列为区域自然景点；建议5月至9月前往。', '，建议5月至9月前往。'],
    [' Найлепшы сезон паводле каталога — красавік–кастрычнік.', ' Найлепшы сезон — красавік–кастрычнік.'],
    ['，目录建议4月至10月游览。', '，建议4月至10月游览。'],
    [' У зыходным каталогу рэкамендаваны сезон наведвання — май–кастрычнік.', ' Рэкамендаваны сезон наведвання — май–кастрычнік.'],
    ['原始目录建议5月至10月前往。', '建议5月至10月前往。'],
    [' У каталогу рэкамендаваны месяцы наведвання — май–верасень.', ' Рэкамендаваныя месяцы наведвання — май–верасень.'],
    [' Координата ведёт к основной мемориальной зоне.', ''],
    [' The coordinates point to the main memorial area.', ''],
    [' The map point indicates the principal memorial area.', ''],
    [' Адзначаная на карце кропка вядзе да асноўнай мемарыяльнай зоны.', ''],
    ['；地图坐标指向主要纪念区域。', '。'],
    ['Высшая точка Гродненской области, расположенная в лесном ландшафте Новогрудской возвышенности. Подходит для короткой природной остановки.', 'Моренный холм у деревни Милидовщина в Сморгонском районе — высшая точка Ошмянской возвышенности. Это геоморфологический памятник природы с открытым обзором сельского ландшафта.'],
    ['The highest point of Grodno Region, located in the forest landscape of the Navahrudak Upland. Suitable for a short nature stop.', 'A moraine hill near the village of Milidovshchina in Smarhon District, the highest point of the Oshmyany Upland. It is a geomorphological natural monument with open views over the rural landscape.'],
    ['Найвышэйшы пункт Гродзенскай вобласці ў лясным краявідзе Навагрудскага ўзвышша; месца для кароткай прагулкі на прыродзе, асабліва з мая да кастрычніка.', 'Марэнны пагорак каля вёскі Мілідаўшчына ў Смаргонскім раёне — найвышэйшы пункт Ашмянскага ўзвышша. Гэта геамарфалагічны помнік прыроды з адкрытым відам на сельскі краявід.'],
    ['格罗德诺州最高点，位于森林环绕的新格鲁多克高地，适合5至10月短途自然游览。', '位于斯莫尔贡区米利多夫希纳村附近的冰碛丘陵，是奥什米亚内高地的最高点。这里是地貌类自然纪念物，可远眺开阔的乡村风光。'],
    ['The highest point of Grodno Region, in the wooded Novogrudok Upland; a short outdoor stop especially suited to May–October.', 'A moraine hill near the village of Milidovshchina in Smarhon District, the highest point of the Oshmyany Upland. It is a geomorphological natural monument with open views over the rural landscape.'],
    ['&shy;', ''],
    ['&thinsp;', ' '],
    ['&ldquo;', '“'],
    ['&rdquo;', '”'],
    ['&bdquo;', '„'],
    ['&rsquo;', '’'],
    ['&deg;', '°'],
    ['&minus;', '−'],
    ['&times;', '×']
  ]
  LOOP
    UPDATE location_catalog
    SET description = replace(description, pair[1], pair[2]),
        description_ru = replace(description_ru, pair[1], pair[2]),
        description_en = replace(description_en, pair[1], pair[2]),
        description_be = replace(description_be, pair[1], pair[2]),
        description_zh = replace(description_zh, pair[1], pair[2]),
        rag_status = 'pending',
        rag_indexed_at = NULL
    WHERE strpos(description, pair[1]) > 0
       OR strpos(description_ru, pair[1]) > 0
       OR strpos(description_en, pair[1]) > 0
       OR strpos(description_be, pair[1]) > 0
       OR strpos(description_zh, pair[1]) > 0;
  END LOOP;
END $$;

-- The Chinese name of Kosava was the name of Kosovo.
UPDATE location_catalog
SET name_zh = replace(name_zh, '科索沃', '科萨瓦'),
    description_zh = replace(description_zh, '科索沃', '科萨瓦'),
    rag_status = 'pending',
    rag_indexed_at = NULL
WHERE strpos(name_zh, '科索沃') > 0 OR strpos(description_zh, '科索沃') > 0;

UPDATE legacy_attractions
SET names = replace(names::text, '科索沃', '科萨瓦')::jsonb,
    descriptions = replace(descriptions::text, '科索沃', '科萨瓦')::jsonb
WHERE strpos(names::text || descriptions::text, '科索沃') > 0;

-- Points that lay 4 to 91 km away from the place. The right values come from the
-- source batches of the bundled catalog.
UPDATE location_catalog lc
SET lat = fix.lat, lng = fix.lng, rag_status = 'pending', rag_indexed_at = NULL
FROM (VALUES
  ('nesvizh-palace-nesvizh-minskaya-oblast', 53.2225, 26.6775, 53.22278, 26.69139),
  ('red-bereg-palace-red-bereg-gomelskaya-oblast', 52.806944, 29.159167, 52.9654, 29.7842),
  ('st-john-baptist-church-kamai-vitebskaya-oblast', 55.032222, 26.651944, 55.0602, 26.6052),
  ('nativity-church-muravanka-grodnenskaya-oblast', 53.7325, 24.998611, 53.6976, 25.0),
  ('strusto-lake-braslav-vitebskaya-oblast', 55.6625, 27.034444, 55.7, 27.016667),
  ('mount-mayak-braslav-vitebskaya-oblast', 55.659722, 27.012222, 55.7199, 27.0558),
  ('richi-lake-verhnedvinsk-vitebskaya-oblast', 55.823333, 28.008611, 55.7, 26.7),
  ('chervonoe-lake-zhitkovichi-gomel-region', 52.110833, 28.391111, 52.404722, 27.973611),
  ('chigirinskoe-reservoir-mogilev-region', 53.6175, 29.564722, 53.476667, 29.835833),
  ('filaret-stone-karchevo-brest-region', 53.084722, 25.946944, 53.373611, 26.111667),
  ('hlybokaye-dendrological-garden-orekhovno-vitebskaya-oblast', 55.157222, 27.989444, 55.148611, 27.735833),
  ('milidovskaya-hill-milidovshchina-grodnenskaya-oblast', 53.603889, 25.727222, 54.330833, 26.375556)
) AS fix(id, old_lat, old_lng, lat, lng)
WHERE lc.id = fix.id
  AND abs(lc.lat - fix.old_lat) < 0.0001
  AND abs(lc.lng - fix.old_lng) < 0.0001;

UPDATE location_catalog
SET city = 'Браслав', rag_status = 'pending', rag_indexed_at = NULL
WHERE id = 'richi-lake-verhnedvinsk-vitebskaya-oblast' AND city = 'Верхнедвинск';

-- Visit durations that were read wrongly from their labels.
UPDATE location_catalog SET duration_minutes = 120
WHERE duration = '1,5-2,5 часа' AND duration_minutes = 300;

UPDATE location_catalog SET duration_minutes = 360
WHERE duration = 'полдня-день' AND duration_minutes IS NULL;

-- Places of the 2024 calendar stored a full address both as city and as region,
-- which filled the filters of the admin catalog with addresses.
UPDATE location_catalog lc
SET address = COALESCE(NULLIF(btrim(lc.address), ''), lc.city),
    city = place.city,
    region = place.region
FROM (VALUES
  ('Мир', 'Гродненская область', ARRAY['001', '005', '072', '079']),
  ('Брест', 'Брестская область', ARRAY['002', '013']),
  ('Залесье', 'Гродненская область', ARRAY['003']),
  ('Минск', 'г. Минск', ARRAY['004', '007', '042', '179']),
  ('Семежево', 'Минская область', ARRAY['006']),
  ('Скоки', 'Брестская область', ARRAY['008', '053', '135']),
  ('Давид-Городок', 'Брестская область', ARRAY['009']),
  ('Пинск', 'Брестская область', ARRAY['010']),
  ('Могилёв', 'Могилёвская область', ARRAY['011', '016', '021', '029', '034']),
  ('Заславль', 'Минская область', ARRAY['012']),
  ('Черни', 'Брестская область', ARRAY['014']),
  ('Лида', 'Гродненская область', ARRAY['017', '058']),
  ('Морино', 'Гродненская область', ARRAY['018']),
  ('Новое Полесье', 'Гомельская область', ARRAY['019']),
  ('Молодечно', 'Минская область', ARRAY['020', '043']),
  ('Гродно', 'Гродненская область', ARRAY['025']),
  ('Тонеж', 'Гомельская область', ARRAY['027']),
  ('Полоцк', 'Витебская область', ARRAY['030', '060']),
  ('Барановичи', 'Брестская область', ARRAY['032']),
  ('Сопоцкин', 'Гродненская область', ARRAY['033']),
  ('Гомель', 'Гомельская область', ARRAY['036']),
  ('Бездеж', 'Брестская область', ARRAY['046']),
  ('Погост', 'Гомельская область', ARRAY['048']),
  ('Телеханы', 'Брестская область', ARRAY['049']),
  ('Симоничи', 'Гомельская область', ARRAY['055']),
  ('Гольшаны', 'Гродненская область', ARRAY['056']),
  ('Любча', 'Гродненская область', ARRAY['089']),
  ('Заосье', 'Брестская область', ARRAY['143']),
  ('Ивацевичи', 'Брестская область', ARRAY['153']),
  ('Индура', 'Гродненская область', ARRAY['165']),
  ('Скирмантово', 'Минская область', ARRAY['167'])
) AS place(city, region, events)
WHERE lc.id LIKE 'event-2024-%'
  AND split_part(lc.id, '-', 3) = ANY(place.events)
  AND 'calendar-event' = ANY(COALESCE(lc.theme_tags, ARRAY[]::text[]))
  AND lc.city = lc.region
  AND lc.city <> place.city;

-- One place published under two ids. The reviewed row stays and takes over the
-- tags, sources and photo of the other one, which is archived and not deleted:
-- saved trips still refer to it.
CREATE TEMP TABLE merged_places ON COMMIT DROP AS
SELECT kept.id AS kept_id, extra.id AS extra_id
FROM (VALUES
  ('manual-table-v2-14-любчанский-замок', 'official-lubcha-castle'),
  ('manual-table-v2-6-дворец-воловичей-в-святске', 'official-sviatsk-volovich-palace'),
  ('belarus-travel-dukorskii-maentak-a75e734281', 'dukorskiy-mayontak-dukora-minsk-region'),
  ('belarus-travel-spaso-preobrazhenskii-khram-g-polotck-b5914dcbe4', 'official-polotsk-transfiguration'),
  ('manual-table-v2-113-костел-святой-анны-в-мосаре', 'official-mosar-st-anne'),
  ('turov-bird-ringing-station-turov-gomel-region', 'turau-meadow-birdwatching-station-gomel-region')
) AS pair(kept_id, extra_id)
JOIN location_catalog kept
  ON kept.id = pair.kept_id AND kept.is_active AND kept.content_status = 'published'
JOIN location_catalog extra
  ON extra.id = pair.extra_id AND extra.content_status <> 'archived'
WHERE abs(kept.lat - extra.lat) < 0.05 AND abs(kept.lng - extra.lng) < 0.08;

UPDATE location_catalog kept
SET theme_tags = ARRAY(SELECT DISTINCT tag FROM unnest(COALESCE(kept.theme_tags, '{}') || COALESCE(extra.theme_tags, '{}')) tag ORDER BY tag),
    protected_area_tags = ARRAY(SELECT DISTINCT tag FROM unnest(COALESCE(kept.protected_area_tags, '{}') || COALESCE(extra.protected_area_tags, '{}')) tag ORDER BY tag),
    aliases = ARRAY(SELECT DISTINCT alias FROM unnest(COALESCE(kept.aliases, '{}') || COALESCE(extra.aliases, '{}') || extra.name) alias WHERE btrim(alias) <> '' ORDER BY alias),
    unesco_status = COALESCE(NULLIF(kept.unesco_status, 'none'), extra.unesco_status),
    address = COALESCE(NULLIF(btrim(kept.address), ''), extra.address),
    working_hours = COALESCE(NULLIF(btrim(kept.working_hours), ''), extra.working_hours),
    contact_website = COALESCE(NULLIF(btrim(kept.contact_website), ''), extra.contact_website),
    contact_phone = COALESCE(NULLIF(btrim(kept.contact_phone), ''), extra.contact_phone),
    contact_email = COALESCE(NULLIF(btrim(kept.contact_email), ''), extra.contact_email),
    rag_status = 'pending',
    rag_indexed_at = NULL
FROM merged_places pair
JOIN location_catalog extra ON extra.id = pair.extra_id
WHERE kept.id = pair.kept_id;

INSERT INTO location_catalog_sources (
  catalog_id, source_name, source_url, source_type, fetched_at, verified_at, content_hash, is_primary, metadata_json, import_run_id
)
SELECT pair.kept_id, source.source_name, source.source_url, source.source_type, source.fetched_at, source.verified_at,
       source.content_hash, false, source.metadata_json, source.import_run_id
FROM merged_places pair
JOIN location_catalog_sources source ON source.catalog_id = pair.extra_id
ON CONFLICT (catalog_id, source_url) DO NOTHING;

INSERT INTO location_catalog_photos (
  catalog_id, webp, width, height, byte_size, content_hash, source_url, attribution, license_code, license_url,
  source_page_url, verified_at, is_approved
)
SELECT pair.kept_id, photo.webp, photo.width, photo.height, photo.byte_size, photo.content_hash, photo.source_url,
       photo.attribution, photo.license_code, photo.license_url, photo.source_page_url, photo.verified_at, true
FROM merged_places pair
JOIN location_catalog_photos photo ON photo.catalog_id = pair.extra_id AND photo.is_approved
ON CONFLICT (catalog_id) DO NOTHING;

UPDATE location_catalog kept
SET photo_approved = true,
    photo_source_url = extra.photo_source_url,
    photo_attribution = extra.photo_attribution,
    photo_license_code = extra.photo_license_code,
    photo_license_url = extra.photo_license_url,
    photo_verified_at = extra.photo_verified_at
FROM merged_places pair
JOIN location_catalog extra ON extra.id = pair.extra_id
JOIN location_catalog_photos source_photo ON source_photo.catalog_id = extra.id
JOIN location_catalog_photos photo ON photo.catalog_id = pair.kept_id
WHERE kept.id = pair.kept_id
  AND NOT kept.photo_approved
  AND photo.is_approved
  AND photo.content_hash = source_photo.content_hash;

UPDATE location_catalog extra
SET is_active = false,
    content_status = 'archived',
    alesya_enabled = false,
    source_reference = 'MERGED_INTO:' || pair.kept_id,
    rag_status = 'pending',
    rag_indexed_at = NULL
FROM merged_places pair
WHERE extra.id = pair.extra_id;

DELETE FROM knowledge_chunks
WHERE source = 'location_catalog'
  AND source_id IN (SELECT extra_id FROM merged_places);

-- Dozens of guest estates share one name. The settlement tells them apart.
UPDATE location_catalog
SET name = 'Агроэкоусадьба, ' || btrim(city),
    name_ru = 'Агроэкоусадьба, ' || btrim(city),
    rag_status = 'pending',
    rag_indexed_at = NULL
WHERE btrim(COALESCE(NULLIF(name_ru, ''), name)) = 'Агроэкоусадьба'
  AND btrim(COALESCE(city, '')) <> '';

-- The other languages get the settlements whose names the interface dictionary knows.
UPDATE location_catalog lc
SET name_be = CASE WHEN lc.name_be = 'Аграэкасядзіба' THEN lc.name_be || ', ' || town.be ELSE lc.name_be END,
    name_en = CASE WHEN lc.name_en IN ('Agritourism estate', 'Rural Guest Estate') THEN lc.name_en || ', ' || town.en ELSE lc.name_en END,
    name_zh = CASE WHEN lc.name_zh IN ('乡村生态民宿', '生态乡村民宿') THEN lc.name_zh || '（' || town.zh || '）' ELSE lc.name_zh END
FROM (VALUES
  ('Нарочь', 'Нарач', 'Narach', '纳罗奇'),
  ('Заславль', 'Заслаўе', 'Zaslavl', '扎斯拉夫尔'),
  ('Ждановичи', 'Ждановічы', 'Zhdanovichi', '日达诺维奇'),
  ('Сеница', 'Сеніца', 'Senitsa', '谢尼察'),
  ('Лошаны', 'Лашаны', 'Loshany', '洛沙内')
) AS town(ru, be, en, zh)
WHERE lc.name_ru = 'Агроэкоусадьба, ' || town.ru;

-- Places of the first route planner. Their region did not match their settlement
-- or point, and the region is also part of every description.
UPDATE legacy_attractions place
SET region = fix.region,
    descriptions = place.descriptions || jsonb_build_object(
      'ru', regexp_replace(place.descriptions->>'ru', ', [^,]+\.$', ', ' || fix.region || '.'),
      'be', regexp_replace(place.descriptions->>'be', ', [^,]+\.$', ', ' || label.be || '.'),
      'en', regexp_replace(place.descriptions->>'en', ', [^,]+\.$', ', ' || label.en || '.'),
      'zh', regexp_replace(place.descriptions->>'zh', '位于[^、]+、', '位于' || label.zh || '、')
    )
FROM (VALUES
  ('Брестская область', 'Гродненская область', ARRAY[
    'new-grodno-castle-grodno-brestskaya-oblast',
    'church-of-the-discovery-of-the-holy-cross-hrodna-grodno-brestskaya-oblast',
    'kuznica-bia-ostocka-grodno-border-crossing-grodno-brestskaya-oblast',
    'old-bridge-grodno-brestskaya-oblast',
    'st-mary-s-church-grodno-brestskaya-oblast',
    'lutheran-church-st-john-in-grodno-grodno-brestskaya-oblast',
    'church-of-our-lady-of-the-angels-and-former-franciscan-monastery-in-hrodna-grodno-brestskaya-oblast',
    'church-of-annunciation-of-virgin-mary-hrodna-grodno-brestskaya-oblast',
    'old-grodno-castle-grodno-brestskaya-oblast',
    'great-synagogue-grodno-brestskaya-oblast',
    'monastery-of-the-nativity-of-the-virgin-mary-hrodna-grodno-brestskaya-oblast',
    'grodno-zoo-grodno-brestskaya-oblast',
    'parish-cemetery-grodno-brestskaya-oblast',
    'jesuit-pharmacy-in-grodno-grodno-brestskaya-oblast',
    'house-of-eliza-azeska-grodno-brestskaya-oblast',
    'chraptovic-palace-grodno-brestskaya-oblast',
    'jewish-cemetery-lunna-lunno-brestskaya-oblast',
    'wolpa-synagogue-volpa-brestskaya-oblast',
    'church-of-nativity-of-virgin-mary-in-muravanka-murovanka-brestskaya-oblast',
    'zelvenskaya-ges-zelva-brestskaya-oblast',
    'tsarkva-georgiya-peramozhtsy-kotra-brestskaya-oblast'
  ]),
  ('Витебская область', 'Гродненская область', ARRAY[
    'belarusian-nuclear-power-plant-ostrovetskiy-rayon-vitebskaya-oblast',
    'church-of-saint-michael-the-archangel-in-smarhon-smorgon-vitebskaya-oblast'
  ]),
  ('Витебская область', 'Минская область', ARRAY[
    'tyskievic-palace-in-lahojsk-logoysk-vitebskaya-oblast',
    'st-casimir-catholic-church-logoysk-vitebskaya-oblast',
    'church-of-saint-andrew-babola-in-narac-narochskiy-selsovet-vitebskaya-oblast',
    'narac-narochskiy-selsovet-vitebskaya-oblast',
    'haradski-stadium-borisovskiy-rayon-vitebskaya-oblast',
    'miadziel-castle-myadel-vitebskaya-oblast',
    'church-of-saint-mary-in-miadziel-myadel-vitebskaya-oblast',
    'maladziecna-train-station-molodechno-vitebskaya-oblast',
    'vileyka-reservoir-vileyskiy-rayon-vitebskaya-oblast',
    'church-of-the-exaltation-of-the-holy-cross-in-viliejka-vileyka-vitebskaya-oblast',
    'dalva-logoyskiy-rayon-vitebskaya-oblast',
    'vileyskaya-ges-ne-ukazano-vitebskaya-oblast',
    'kastsel-unebauzyatstsya-naysvyatseyshay-dzevy-maryi-ne-ukazano-vitebskaya-oblast'
  ]),
  ('Минск', 'Минская область', ARRAY[
    'kurapaty-minskiy-rayon-minsk',
    'zaslawye-reservoir-minskiy-rayon-minsk',
    'viliejka-minsk-water-system-minskiy-rayon-minsk',
    'viaca-reservoirs-minskiy-rayon-minsk'
  ]),
  ('Минская область', 'Брестская область', ARRAY[
    'church-of-the-holy-trinity-iskaldz-ishkold-minskaya-oblast',
    'baranavichy-palyeskiya-baranovichi-minskaya-oblast',
    'baranavichy-tsentral-nyya-baranovichi-minskaya-oblast',
    'church-of-the-protection-of-the-holy-virgin-in-baranavicy-baranovichi-minskaya-oblast',
    'laktysy-gantsevichskiy-rayon-minskaya-oblast',
    'church-of-st-stanislaus-in-pinsk-pinsk-minskaya-oblast',
    'oginski-canal-lyahovichskiy-rayon-minskaya-oblast',
    'mieracouscyna-ivatsevichskiy-rayon-minskaya-oblast',
    'kosava-castle-kossovo-minskaya-oblast',
    'koldichevo-concentration-camp-koldychevo-minskaya-oblast',
    'chateau-de-jaber-zhaber-minskaya-oblast',
    'struve-geodetic-arc-tornio-minskaya-oblast',
    'minichi-ne-ukazano-minskaya-oblast',
    'chemelovskoe-vodohranilische-ne-ukazano-minskaya-oblast'
  ]),
  ('Минская область', 'Гомельская область', ARRAY[
    'turau-castle-turov-minskaya-oblast',
    'svyata-pakrouskaya-tsarkva-petrikov-minskaya-oblast',
    'metallurg-ne-ukazano-minskaya-oblast',
    'european-route-e95-ne-ukazano-minskaya-oblast'
  ]),
  ('Минская область', 'Гродненская область', ARRAY[
    'town-hall-novogrudok-minskaya-oblast',
    'house-museum-of-adam-mickievic-novogrudok-minskaya-oblast',
    'mosque-in-navahrudak-novogrudok-minskaya-oblast',
    'church-of-saints-boris-and-gleb-in-navahrudak-novogrudok-minskaya-oblast',
    'zamkovaya-tserkov-novogrudok-novogrudok-minskaya-oblast',
    'zhyrovichy-monastery-zhirovichi-minskaya-oblast',
    'church-of-st-michael-in-synkavicy-synkovichskiy-selsovet-minskaya-oblast',
    'saint-nicolas-church-in-mir-mir-minskaya-oblast',
    'lauryshava-monastery-novagarodskae-knyastva-minskaya-oblast'
  ]),
  ('Минская область', 'Могилёвская область', ARRAY[
    'church-of-saint-nicholas-bobruysk-minskaya-oblast',
    'babruysk-arena-bobruysk-minskaya-oblast',
    'church-of-the-immaculate-conception-of-saint-virgin-mary-babrujsk-bobruysk-minskaya-oblast',
    'saint-george-orthodox-church-in-babrujsk-bobruysk-minskaya-oblast',
    'hlusk-castle-glusk-minskaya-oblast'
  ])
) AS fix(old_region, region, ids)
JOIN (VALUES
  ('Брестская область', 'Брэсцкая вобласць', 'Brest Region', '布列斯特州'),
  ('Гомельская область', 'Гомельская вобласць', 'Gomel Region', '戈梅利州'),
  ('Гродненская область', 'Гродзенская вобласць', 'Grodno Region', '格罗德诺州'),
  ('Минская область', 'Мінская вобласць', 'Minsk Region', '明斯克州'),
  ('Могилёвская область', 'Магілёўская вобласць', 'Mogilev Region', '莫吉廖夫州')
) AS label(region, be, en, zh) ON label.region = fix.region
WHERE place.id = ANY(fix.ids)
  AND place.region = fix.old_region;

-- One Belarusian text named another region than the row and the other languages.
UPDATE legacy_attractions
SET descriptions = jsonb_set(descriptions, '{be}', to_jsonb(replace(descriptions->>'be', 'Гродзенская вобласць', 'Брэсцкая вобласць')))
WHERE id = 'tsarkva-uspennya-prasvyatoy-bagarodzitsy-kotra-brestskaya-oblast'
  AND strpos(descriptions->>'be', 'Гродзенская вобласць') > 0;

-- A record code, a historical county and a city abroad stood in place of the district.
UPDATE legacy_attractions place
SET city = fix.ru[2],
    descriptions = place.descriptions || jsonb_build_object(
      'ru', replace(place.descriptions->>'ru', fix.ru[1], fix.ru[2]),
      'be', replace(place.descriptions->>'be', fix.be[1], fix.be[2]),
      'en', replace(place.descriptions->>'en', fix.en[1], fix.en[2]),
      'zh', replace(place.descriptions->>'zh', fix.zh[1], fix.zh[2])
    )
FROM (VALUES
  ('vasilkiski-1-q9271802-vitebskaya-oblast',
    ARRAY['Q9271802', 'Браславский район'],
    ARRAY['Q9271802', 'Браслаўскі раён'],
    ARRAY['Q9271802', 'Braslav District'],
    ARRAY['Q9271802', '布拉斯拉夫区']),
  ('dzerzhinovo-oshmyanskiy-uezd-minskaya-oblast',
    ARRAY['Ошмянский уезд', 'Столбцовский район'],
    ARRAY['Стаўбцоўскі раён', 'Стаўбцоўскі раён'],
    ARRAY['Oshmyany Uyezd', 'Stolbtsy District'],
    ARRAY['奥什米亚内县', '斯托尔布齐区']),
  ('struve-geodetic-arc-tornio-minskaya-oblast',
    ARRAY['Торнио', 'Ивановский район'],
    ARRAY['Торніа', 'Іванаўскі раён'],
    ARRAY['Tornio', 'Ivanovo District'],
    ARRAY['托尔尼奥', '伊万诺沃区']),
  ('lauryshava-monastery-novagarodskae-knyastva-minskaya-oblast',
    ARRAY['Новагародскае княства', 'Новогрудский район'],
    ARRAY['Навагрудскае княства', 'Навагрудскі раён'],
    ARRAY['Novogrudok Principality', 'Novogrudok District'],
    ARRAY['新格鲁多克公国', '新格鲁多克区']),
  ('sporovo-meadows-bereza-district-brestskaya-oblast',
    ARRAY['Bereza district', 'Берёзовский район'],
    ARRAY['Бярозаўскі раён', 'Бярозаўскі раён'],
    ARRAY['Bereza district', 'Beryoza District'],
    ARRAY['别廖扎区', '别廖扎区'])
) AS fix(id, ru, be, en, zh)
WHERE place.id = fix.id AND place.city = fix.ru[1];

UPDATE legacy_attractions place
SET lat = fix.lat, lng = fix.lng
FROM (VALUES
  ('bulgak-palace-in-zhilichi-zhilichi-mogilevskaya-oblast', 53.7067, 29.9383, 53.1558, 29.6893),
  ('krasny-bereg-estate-krasnyy-bereg-gomelskaya-oblast', 52.7681, 30.1738, 52.9654, 29.7842)
) AS fix(id, old_lat, old_lng, lat, lng)
WHERE place.id = fix.id
  AND abs(place.lat - fix.old_lat) < 0.0001
  AND abs(place.lng - fix.old_lng) < 0.0001;
