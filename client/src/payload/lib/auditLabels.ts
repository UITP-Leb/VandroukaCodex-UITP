/** Russian names for the codes that writePayloadAudit and writeAdminAudit store. */
const actions: Record<string, string> = {
  "trip.update": "Изменил поездку", "trip.organizer.transfer": "Передал роль организатора",
  "user.update": "Изменил профиль пользователя", "news.update": "Изменил новость", "news.create": "Создал новость",
  "catalog.update": "Изменил карточку места", "catalog.create": "Добавил место в каталог",
  "catalog.photo.upload": "Загрузил фотографию места", "catalog.photo.rollback": "Восстановил фотографию места",
  "catalog.photo-candidate.approve": "Одобрил найденную фотографию места",
  "catalog.photo-candidate.reject": "Отклонил найденную фотографию места",
  "catalog.photo-candidate.reset": "Вернул найденную фотографию места на рассмотрение",
  "catalog.rag-reindex": "Запустил обновление данных Алеси", "message.hide": "Скрыл сообщение",
  "message.restore": "Восстановил сообщение", "escort.status": "Изменил статус заявки",
  "partner-request.status": "Изменил статус партнёрской заявки",
  "curator.update": "Изменил куратора поездки", "curator.assign": "Назначил куратора поездки",
  "curator.revoke": "Отозвал куратора поездки", "media.upload": "Загрузил файл",
};

/** The collections of the site content record the same three operations. */
const operations: Record<string, string> = { create: "Создал", update: "Изменил", delete: "Удалил" };
const contentObjects: Record<string, string> = {
  admin: "учётную запись администратора", blog: "статью блога", event: "событие календаря",
  page: "страницу сайта", "page-block": "блок страницы", "site-text": "текст сайта",
  "site-link": "ссылку сайта", "site-media": "материал медиатеки", "site-settings": "настройки сайта",
};

const sections: Record<string, string> = {
  users: "пользователя", trips: "поездки", members: "участников поездки",
  trip_curator_assignments: "куратора поездки",
  location_catalog: "места", catalog: "места", news_articles: "новости",
  location_catalog_photo_candidates: "найденной фотографии места",
  messages: "сообщения", escort_requests: "заявки сопровождения", partner_requests: "партнёрской заявки",
  admin_users: "администратора", blog_posts: "статьи блога", events: "события календаря",
  pages: "страницы сайта", page_blocks: "блока страницы", site_texts: "текста сайта",
  site_links: "ссылки сайта", site_media: "медиафайла", site_settings: "настроек сайта",
};

export function auditActionLabel(code: string): string {
  if (actions[code]) return actions[code];
  const [object = "", operation = ""] = code.split(".");
  return contentObjects[object] && operations[operation]
    ? `${operations[operation]} ${contentObjects[object]}`
    : `Действие: ${code}`;
}

export function auditSectionLabel(resource: string): string {
  return sections[resource] ?? resource;
}
