-- The import read any "free" in the price text of a place as a free admission, also when only children or
-- the car park were free, and read "1 200" as 200. The fee of the cards that no editor has saved is counted
-- again from the stored text, by the rule of entryFeeFromPriceDetails() in server/src/catalog/belarusTravel.ts.
WITH stored AS (
  SELECT id, entry_fee, regexp_replace(
      translate(price_details, chr(160) || chr(8201) || chr(8239), '   '),
      '(?<![\d.,])0(?:[.,]00?)?\s*(?:руб(?:л(?:ей|я|ь))?\.?|р\.|BYN)(?!\s*\d+\s*коп)', ' бесплатно ', 'gi'
    ) AS details
  FROM public.location_catalog
  WHERE moderated_at IS NULL
    AND btrim(COALESCE(price_details, '')) <> ''
    AND (source_url ~* '^https?://([a-z0-9-]+\.)*belarus\.travel/' OR source_reference LIKE 'belarus.travel:%')
), part AS (
  SELECT stored.id, item.text, lead(item.text) OVER (PARTITION BY stored.id, sentence.no ORDER BY item.no) AS next
  FROM stored
  CROSS JOIN LATERAL regexp_split_to_table(stored.details, '[;\n]+|[.!]\s+(?=[А-ЯЁA-Z«])') WITH ORDINALITY AS sentence(text, no)
  CROSS JOIN LATERAL regexp_split_to_table(sentence.text, ',\s+') WITH ORDINALITY AS item(text, no)
), rule(price, condition, service) AS (
  VALUES (
    '\d\s*(?:бел(?:орусск(?:их|ого|ий|ие))?\.?\s*)?(?:руб|р\.|BYN)',
    'дет(?:и|ей|ям|ск)|реб[её]н|школьн|студент|учащ|пенсион|инвалид|ветеран|льгот|категори|многодет|сирот|участник|групп|сопровожд|(?:^|[^\d\s]\s+)до\s+\d+(?![.:]?\d)|\d\s*лет|понедельник|вторник|сред[ауы]|четверг|пятниц|суббот|воскресен|перв|последн|(?:^|\s)(?<!(?:каждый|любой|весь)\s)д(?:ень|ня|ни|нях)(?:\s|$)|небесплатн|(?:^|\s)не\s+(?:бесплатн|свободн)|кроме|(?:^|\s)если\s|при\s+(?:наличии|предъявлении|покупке)|(?:^|\s)для\s+(?!всех|посетител|гостей|туристов)',
    'парков|стоян|экскурс|туалет|wi-?fi'
  )
), admission AS (
  SELECT part.id,
    bool_or(
      part.text !~* rule.price AND part.text !~* rule.condition AND part.text !~* rule.service
      AND NOT (part.next IS NOT NULL AND part.next ~* rule.condition AND part.next !~* rule.price)
      AND (
        part.text ~* '^(?:[^:–—-]*(?:стоимость|цена|тариф)[^:–—-]*[:–—-])?\s*(?:вход\s*[:–—-])?\s*(?:бесплатно|бесплатн(?:ый|ая|ое)|свободн(?:ый|ая|ое))[\s.!]*$'
        OR (part.text ~* 'свободн|бесплатн' AND part.text ~* 'вход|посещени|доступ|осмотр')
      )
    ) AS free,
    bool_or(part.text ~* rule.price AND part.text ~* 'билет|вход|посещени|взросл|музе|экспозици|выставк' AND part.text !~* 'экскурс') AS paid
  FROM part CROSS JOIN rule
  GROUP BY part.id
), counted AS (
  SELECT stored.id, stored.entry_fee,
    stored.details ~* '(?<![\d.,])[1-9]\d{0,2}(?: \d{3})+(?:[.,]\d{1,2})?\s*(?:бел(?:орусск(?:их|ого|ий|ие))?\.?\s*)?(?:руб|р\.|BYN)' AS thousands,
    CASE
      WHEN admission.free AND NOT admission.paid THEN 0
      WHEN stored.details ~* '(?:на|за)\s+групп(?:у|ы)|групп(?:а|е)\s+до\s+\d+'
        AND stored.details !~* '(?:индивидуальн|разового\s+посещения|входн(?:ой|ого)\s+билет|для\s+(?:детей|взрослых|посетител|остальных))' THEN NULL
      ELSE (
        SELECT min(amount.value) FROM (
          SELECT replace(found[1], ' ', '')::numeric
              + COALESCE(rpad(found[2], 2, '0')::numeric, 0) / 100 + COALESCE(found[3]::numeric, 0) / 100 AS value
          FROM regexp_matches(stored.details,
            '(?<![\d.,])([1-9]\d{0,2}(?: \d{3})+|\d{1,6})(?:[.,](\d{1,2}))?\s*(?:бел(?:орусск(?:их|ого|ий|ие))?\.?\s*)?(?:руб(?:л(?:ей|я|ь))?\.?|р\.|BYN)(?:\s*(\d{1,2})\s*коп)?', 'gi') AS found
          UNION ALL
          SELECT replace(found[1], ' ', '')::numeric + COALESCE(rpad(found[2], 2, '0')::numeric, 0) / 100
          FROM regexp_matches(stored.details,
            '\mот\s+(?<![\d.,])([1-9]\d{0,2}(?: \d{3})+|\d{1,6})(?:[.,](\d{1,2}))?\s+до\s+\d[\d ]*(?:[.,]\d{1,2})?\s*(?:бел(?:орусск(?:их|ого|ий|ие))?\.?\s*)?(?:руб|р\.|BYN)', 'gi') AS found
        ) AS amount
        WHERE amount.value > 0 AND amount.value <= 1000000
      )
    END AS fee
  FROM stored JOIN admission ON admission.id = stored.id
)
UPDATE public.location_catalog AS lc
SET entry_fee = counted.fee,
    price = CASE WHEN counted.fee IS NULL THEN 'Стоимость уточняйте' WHEN counted.fee = 0 THEN 'Бесплатно' ELSE trim_scale(counted.fee) || ' BYN' END,
    entry_fee_source_url = CASE WHEN counted.fee IS NOT NULL THEN lc.entry_fee_source_url END,
    entry_fee_source_reference = CASE WHEN counted.fee IS NOT NULL THEN lc.entry_fee_source_reference END,
    entry_fee_verified_at = CASE WHEN counted.fee IS NOT NULL THEN lc.entry_fee_verified_at END,
    rag_status = 'pending'
FROM counted
WHERE lc.id = counted.id
  AND (counted.entry_fee = 0 OR counted.thousands)
  AND counted.fee IS DISTINCT FROM counted.entry_fee;
