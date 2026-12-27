/**
 * Shared visibility rules for places exposed as tourist content.
 *
 * Belarus.travel is a broad directory and contains universities, hospitals and
 * other institutions that are not tourist POIs. Keep them out of the public
 * catalog, the guest planner and Alesya's location retrieval. The names are only
 * a guess: a place that a moderator has checked and published stays visible.
 *
 * SQL fragments expect the outer location_catalog alias to be `lc`.
 */
const touristPlaceSql = (alias: string) => `(
  ${alias}.moderated_at IS NOT NULL
  OR lower(COALESCE(${alias}.name_ru, ${alias}.name, '')) !~
    '(университет|академи[яи]|институт|факультет|колледж|школ[аы]|гимнази|лицей|больниц|поликлиник|рнпц|медицинск(ий|ая|ое)[[:space:]]+центр|центр[[:space:]]+хирург|роддом|диспансер|амбулатор|university|academy|faculty|college|hospital|polyclinic|clinic|medical[[:space:]]+center)'
  OR lower(COALESCE(${alias}.name_ru, ${alias}.name, '')) ~
    '(музей|галере|экспозиц|мемориал|памятник|museum|gallery|memorial)'
)`;

const withoutPhotoSql = (alias: string) => `NOT EXISTS (
        SELECT 1 FROM location_catalog_photos photo WHERE photo.catalog_id = ${alias}.id AND photo.is_approved
      )`;

export const PUBLIC_TOURIST_PLACE_SQL = touristPlaceSql("lc");

/** Of several rows with one name and one point the row with an approved photo is shown, then the smaller id. */
export const PUBLIC_TOURIST_CANONICAL_SQL = `(${PUBLIC_TOURIST_PLACE_SQL})
  AND NOT EXISTS (
    SELECT 1
    FROM location_catalog duplicate
    WHERE duplicate.is_active = true
      AND duplicate.content_status = 'published'
      AND duplicate.id <> lc.id
      AND round(duplicate.lat, 4) = round(lc.lat, 4)
      AND round(duplicate.lng, 4) = round(lc.lng, 4)
      AND lower(regexp_replace(COALESCE(NULLIF(duplicate.name_ru, ''), duplicate.name), '[^[:alnum:]]+', '', 'g')) =
          lower(regexp_replace(COALESCE(NULLIF(lc.name_ru, ''), lc.name), '[^[:alnum:]]+', '', 'g'))
      AND (lc.moderated_at IS NULL OR ${touristPlaceSql("duplicate")})
      AND (${withoutPhotoSql("duplicate")}, duplicate.id) < (${withoutPhotoSql("lc")}, lc.id)
  )`;
