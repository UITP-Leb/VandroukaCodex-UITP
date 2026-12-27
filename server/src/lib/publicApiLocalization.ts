/** Public API error messages. Preserve status, error code and structured fields.
 * Apply only to exact known system strings, never user-authored content. */
import type { Request, Response, NextFunction } from "express";
import { normalizePublicMessageLocale, type PublicMessageLocale } from "./publicMessageCopy.js";

const MESSAGES: Readonly<Record<string, Record<PublicMessageLocale, string>>> = {
  "Invalid payload": {
    "ru": "Неверные данные запроса",
    "be": "Некарэктныя даныя запыту",
    "en": "Invalid request data",
    "zh": "请求数据无效"
  },
  "Invalid query": {
    "ru": "Некорректный запрос",
    "be": "Некарэктны запыт",
    "en": "Invalid query",
    "zh": "查询参数无效"
  },
  "The data has changed in the meantime": {
    "ru": "Данные тем временем изменились. Обновите страницу и повторите",
    "be": "Даныя тым часам змяніліся. Абнавіце старонку і паўтарыце",
    "en": "The data has changed in the meantime. Refresh the page and try again",
    "zh": "数据已发生变化，请刷新页面后重试"
  },
  "Internal server error": {
    "ru": "Ошибка сервера. Попробуйте позже",
    "be": "Памылка сервера. Паспрабуйце пазней",
    "en": "Server error. Please try again later",
    "zh": "服务器错误，请稍后重试"
  },
  "Trip not found": {
    "ru": "Поездка не найдена",
    "be": "Паездка не знойдзена",
    "en": "Trip not found",
    "zh": "未找到行程"
  },
  "User not found": {
    "ru": "Пользователь не найден",
    "be": "Карыстальнік не знойдзены",
    "en": "User not found",
    "zh": "未找到用户"
  },
  "User missing": {
    "ru": "Пользователь не найден",
    "be": "Карыстальнік не знойдзены",
    "en": "User not found",
    "zh": "未找到用户"
  },
  "Booking not found": {
    "ru": "Бронирование не найдено",
    "be": "Браніраванне не знойдзена",
    "en": "Booking not found",
    "zh": "未找到预订"
  },
  "Invalid booking participants": {
    "ru": "Неверно указаны участники бронирования",
    "be": "Няправільна пазначаны ўдзельнікі браніравання",
    "en": "Invalid booking participants",
    "zh": "预订参与人无效"
  },
  "Confirmed booking requires a positive amount": {
    "ru": "Подтверждённое бронирование должно иметь положительную стоимость",
    "be": "Пацверджанае браніраванне павінна мець станоўчы кошт",
    "en": "Confirmed booking requires a positive amount",
    "zh": "已确认的预订金额必须大于零"
  },
  "Only the organizer can edit the shared budget plan": {
    "ru": "Только организатор может менять общий бюджет",
    "be": "Толькі арганізатар можа змяняць агульны бюджэт",
    "en": "Only the organizer can edit the shared budget",
    "zh": "只有组织者可以修改共享预算"
  },
  "Members can record only expenses they paid": {
    "ru": "Участники могут записывать только собственные расходы",
    "be": "Удзельнікі могуць запісваць толькі ўласныя выдаткі",
    "en": "Members can record only expenses they paid",
    "zh": "成员只能登记自己支付的费用"
  },
  "Failed to update budget": {
    "ru": "Не удалось обновить бюджет",
    "be": "Не ўдалося абнавіць бюджэт",
    "en": "Failed to update the budget",
    "zh": "更新预算失败"
  },
  "Invalid participant travel plan": {
    "ru": "Некорректный план транспорта участника",
    "be": "Некарэктны транспартны план удзельніка",
    "en": "Invalid participant travel plan",
    "zh": "参与人的交通计划无效"
  },
  "Participant transport operation failed": {
    "ru": "Не удалось обновить транспорт участника",
    "be": "Не ўдалося абнавіць транспарт удзельніка",
    "en": "Could not update participant transport",
    "zh": "更新参与人交通信息失败"
  },
  "Failed to load workspace": {
    "ru": "Не удалось загрузить рабочее пространство поездки",
    "be": "Не ўдалося загрузіць працоўную прастору паездкі",
    "en": "Could not load the trip workspace",
    "zh": "无法加载行程工作区"
  },
  "Failed to save location selections": {
    "ru": "Не удалось сохранить выбранные места",
    "be": "Не ўдалося захаваць выбраныя месцы",
    "en": "Could not save selected places",
    "zh": "无法保存所选地点"
  },
  "Invalid place query": {
    "ru": "Некорректный запрос места",
    "be": "Некарэктны запыт месца",
    "en": "Invalid place query",
    "zh": "地点查询无效"
  },
  "Invalid notification state": {
    "ru": "Некорректное состояние уведомлений",
    "be": "Некарэктны стан апавяшчэнняў",
    "en": "Invalid notification state",
    "zh": "通知状态无效"
  },
  "Notification not found": {
    "ru": "Уведомление не найдено",
    "be": "Апавяшчэнне не знойдзена",
    "en": "Notification not found",
    "zh": "未找到通知"
  },
  "Only the organizer can reorder the shared activity list": {
    "ru": "Только организатор может менять порядок общих занятий",
    "be": "Толькі арганізатар можа змяняць парадак агульных заняткаў",
    "en": "Only the organizer can reorder shared activities",
    "zh": "只有组织者可以调整共享活动顺序"
  },
  "Only the organizer can replace the shared activity list": {
    "ru": "Только организатор может менять общий список занятий",
    "be": "Толькі арганізатар можа змяняць агульны спіс заняткаў",
    "en": "Only the organizer can replace shared activities",
    "zh": "只有组织者可以替换共享活动列表"
  },
  "Assignee must be a trip participant": {
    "ru": "Исполнитель должен участвовать в поездке",
    "be": "Выканаўца павінен удзельнічаць у паездцы",
    "en": "Assignee must be a trip participant",
    "zh": "任务负责人必须是行程参与人"
  },
  "Assignee not found": {
    "ru": "Исполнитель не найден",
    "be": "Выканаўца не знойдзены",
    "en": "Assignee not found",
    "zh": "未找到任务负责人"
  },
  "Task not found": {
    "ru": "Задача не найдена",
    "be": "Задача не знойдзена",
    "en": "Task not found",
    "zh": "未找到任务"
  },
  "Event is outside trip dates": {
    "ru": "Мероприятие вне дат поездки",
    "be": "Мерапрыемства па-за датамі паездкі",
    "en": "Event is outside the trip dates",
    "zh": "活动日期超出行程范围"
  },
  "Events are outside trip dates": {
    "ru": "Мероприятия вне дат поездки",
    "be": "Мерапрыемствы па-за датамі паездкі",
    "en": "Events are outside the trip dates",
    "zh": "活动日期超出行程范围"
  },
  "Duplicate event IDs": {
    "ru": "Повторяются идентификаторы мероприятий",
    "be": "Паўтараюцца ідэнтыфікатары мерапрыемстваў",
    "en": "Duplicate event IDs",
    "zh": "活动编号重复"
  },
  "Event belongs to another trip": {
    "ru": "Мероприятие относится к другой поездке",
    "be": "Мерапрыемства належыць да іншай паездкі",
    "en": "Event belongs to another trip",
    "zh": "活动属于另一个行程"
  },
  "Email already in use": {
    "ru": "Этот e-mail уже используется",
    "be": "Гэты e-mail ужо выкарыстоўваецца",
    "en": "Email is already in use",
    "zh": "此邮箱已被使用"
  },
  "Введите корректный email": {
    "ru": "Введите корректный e-mail",
    "be": "Увядзіце карэктны e-mail",
    "en": "Enter a valid email address",
    "zh": "请输入有效的邮箱地址"
  },
  "Group operation failed": {
    "ru": "Не удалось выполнить действие с группой",
    "be": "Не ўдалося выканаць дзеянне з групай",
    "en": "Group operation failed",
    "zh": "群组操作失败"
  },
  "Group polls require a paid plan": {
    "ru": "Опросы группы доступны в платном тарифе",
    "be": "Групавыя апытанні даступныя ў платным тарыфе",
    "en": "Group polls require a paid plan",
    "zh": "群组投票需要付费套餐"
  },
  "Invite not found": {
    "ru": "Приглашение не найдено",
    "be": "Запрашэнне не знойдзена",
    "en": "Invitation not found",
    "zh": "未找到邀请"
  },
  "Profile is incomplete": {
    "ru": "Профиль заполнен не полностью",
    "be": "Профіль запоўнены не цалкам",
    "en": "Profile is incomplete",
    "zh": "个人资料尚未填写完整"
  },
  "Organizer cannot leave": {
    "ru": "Организатор не может выйти из поездки",
    "be": "Арганізатар не можа пакінуць паездку",
    "en": "The organizer cannot leave the trip",
    "zh": "组织者不能退出行程"
  },
  "The free plan allows up to 5 route points": {
    "ru": "Бесплатный тариф позволяет добавить до 5 точек",
    "be": "Бясплатны тарыф дазваляе дадаць да 5 пунктаў",
    "en": "Free plan allows up to 5 route points",
    "zh": "免费套餐最多可添加 5 个路线站点"
  },
  "Billing state is read-only and managed by the payment service": {
    "ru": "Платёжные данные изменяются только через платёжный сервис",
    "be": "Плацежныя даныя змяняюцца толькі праз плацежны сэрвіс",
    "en": "Billing information is managed by the payment service",
    "zh": "账单状态只能由支付服务更新"
  },
  "revision is required": {
    "ru": "Не указана версия данных",
    "be": "Не пазначана версія даных",
    "en": "Data revision is required",
    "zh": "缺少数据版本号"
  },
  "revision must be a positive integer": {
    "ru": "Версия данных должна быть положительным целым числом",
    "be": "Версія даных павінна быць дадатным цэлым лікам",
    "en": "Data revision must be a positive integer",
    "zh": "数据版本号必须是正整数"
  },
  "A valid invite token is required": {
    "ru": "Требуется действительное приглашение",
    "be": "Патрабуецца сапраўднае запрашэнне",
    "en": "A valid invitation token is required",
    "zh": "需要有效的邀请令牌"
  },
  "Shared trip not found": {
    "ru": "Общая поездка не найдена",
    "be": "Агульная паездка не знойдзена",
    "en": "Shared trip not found",
    "zh": "未找到共享行程"
  },
  "Shared trip unavailable": {
    "ru": "Общая поездка временно недоступна",
    "be": "Агульная паездка часова недаступная",
    "en": "Shared trip is temporarily unavailable",
    "zh": "共享行程暂时不可用"
  },
  "Could not create share link": {
    "ru": "Не удалось создать публичную ссылку",
    "be": "Не ўдалося стварыць публічную спасылку",
    "en": "Could not create a sharing link",
    "zh": "无法创建分享链接"
  },
  "Curators cannot create public share links": {
    "ru": "Кураторы не могут создавать публичные ссылки",
    "be": "Куратары не могуць ствараць публічныя спасылкі",
    "en": "Curators cannot create public sharing links",
    "zh": "协助人员不能创建公开分享链接"
  },
  "Invalid message": {
    "ru": "Некорректное сообщение",
    "be": "Некарэктнае паведамленне",
    "en": "Invalid message",
    "zh": "消息无效"
  },
  "Failed to create poll": {
    "ru": "Не удалось создать опрос",
    "be": "Не ўдалося стварыць апытанне",
    "en": "Could not create poll",
    "zh": "创建投票失败"
  },
  "Poll not found": {
    "ru": "Опрос не найден",
    "be": "Апытанне не знойдзена",
    "en": "Poll not found",
    "zh": "未找到投票"
  },
  "Invalid option": {
    "ru": "Некорректный вариант",
    "be": "Некарэктны варыянт",
    "en": "Invalid option",
    "zh": "选项无效"
  },
  "Invalid verification code": {
    "ru": "Неверный код подтверждения",
    "be": "Няправільны код пацвярджэння",
    "en": "Invalid verification code",
    "zh": "验证码错误"
  },
  "Verification code expired. Request a new code.": {
    "ru": "Срок действия кода истёк. Запросите новый код.",
    "be": "Тэрмін дзеяння кода скончыўся. Запытайце новы код.",
    "en": "Verification code expired. Request a new code.",
    "zh": "验证码已过期，请重新获取。"
  },
  "Too many wrong codes. Open the link from the email or try again in an hour": {
    "ru": "Слишком много неверных кодов. Откройте ссылку из письма или повторите через час.",
    "be": "Занадта шмат няправільных кодаў. Адкрыйце спасылку з ліста або паўтарыце праз гадзіну.",
    "en": "Too many wrong codes. Open the link from the email or try again in an hour.",
    "zh": "验证码错误次数过多。请打开邮件中的链接，或一小时后重试。"
  },
  "Неверный email или пароль": {
    "ru": "Неверный email или пароль",
    "be": "Няправільны email або пароль",
    "en": "Incorrect email or password",
    "zh": "邮箱或密码错误"
  },
  "Имя слишком длинное": {
    "ru": "Имя слишком длинное",
    "be": "Імя занадта доўгае",
    "en": "The name is too long",
    "zh": "姓名过长"
  },
  "У аккаунта ещё нет пароля. Задайте его по ссылке из письма.": {
    "ru": "У аккаунта ещё нет пароля. Задайте его по ссылке из письма.",
    "be": "У акаўнта яшчэ няма пароля. Задайце яго па спасылцы з ліста.",
    "en": "This account has no password yet. Set one with the link from the email.",
    "zh": "该账号尚未设置密码。请通过邮件中的链接设置。"
  },
  "Not a poll": {
    "ru": "Это не опрос",
    "be": "Гэта не апытанне",
    "en": "This is not a poll",
    "zh": "这不是投票"
  },
  "Too many attempts, try again later": {
    "ru": "Слишком много попыток. Повторите позже.",
    "be": "Занадта шмат спроб. Паўтарыце пазней.",
    "en": "Too many attempts. Try again later.",
    "zh": "尝试次数过多，请稍后再试。"
  },
  "Valid email required": {
    "ru": "Введите корректный e-mail",
    "be": "Увядзіце карэктны e-mail",
    "en": "Enter a valid email address",
    "zh": "请输入有效的邮箱地址"
  },
  "Invalid email": {
    "ru": "Введите корректный e-mail",
    "be": "Увядзіце карэктны e-mail",
    "en": "Enter a valid email address",
    "zh": "请输入有效的邮箱地址"
  },
  "Invalid code": {
    "ru": "Неверный код подтверждения",
    "be": "Няправільны код пацвярджэння",
    "en": "Invalid verification code",
    "zh": "验证码错误"
  },
  "Введите имя": {
    "ru": "Введите имя",
    "be": "Увядзіце імя",
    "en": "Enter your name",
    "zh": "请输入姓名"
  },
  "Введите пароль": {
    "ru": "Введите пароль",
    "be": "Увядзіце пароль",
    "en": "Enter your password",
    "zh": "请输入密码"
  },
  "Пароль должен содержать минимум 8 символов": {
    "ru": "Пароль должен содержать минимум 8 символов",
    "be": "Пароль павінен змяшчаць мінімум 8 сімвалаў",
    "en": "The password must be at least 8 characters long",
    "zh": "密码至少需要 8 个字符"
  },
  "Проверьте введённые данные": {
    "ru": "Проверьте введённые данные",
    "be": "Праверце ўведзеныя даныя",
    "en": "Check the entered data",
    "zh": "请检查输入的信息"
  },
  "Этот email уже зарегистрирован": {
    "ru": "Этот e-mail уже зарегистрирован",
    "be": "Гэты e-mail ужо зарэгістраваны",
    "en": "This email is already registered",
    "zh": "此邮箱已注册"
  },
  "Аккаунт уже создан. Войдите с паролем, указанным при регистрации.": {
    "ru": "Аккаунт уже создан. Войдите с паролем, указанным при регистрации.",
    "be": "Акаўнт ужо створаны. Увайдзіце з паролем, указаным пры рэгістрацыі.",
    "en": "The account already exists. Sign in with the password you registered with.",
    "zh": "账号已存在，请使用注册时设置的密码登录。"
  },
  "Не удалось создать аккаунт. Проверьте подключение к базе данных.": {
    "ru": "Не удалось создать аккаунт. Повторите попытку позже.",
    "be": "Не ўдалося стварыць акаўнт. Паўтарыце спробу пазней.",
    "en": "Could not create the account. Try again later.",
    "zh": "无法创建账号，请稍后再试。"
  },
  "Подтвердите email кодом из письма.": {
    "ru": "Подтвердите e-mail кодом из письма.",
    "be": "Пацвердзіце e-mail кодам з ліста.",
    "en": "Confirm your email with the code from the message.",
    "zh": "请使用邮件中的验证码确认邮箱。"
  },
  "Введите временный код подтверждения.": {
    "ru": "Введите временный код подтверждения.",
    "be": "Увядзіце часовы код пацвярджэння.",
    "en": "Enter the temporary confirmation code.",
    "zh": "请输入临时验证码。"
  },
  "Сервис отправки писем временно недоступен. Повторите попытку через минуту.": {
    "ru": "Сервис отправки писем временно недоступен. Повторите попытку через минуту.",
    "be": "Сэрвіс адпраўкі лістоў часова недаступны. Паўтарыце спробу праз хвіліну.",
    "en": "The mail service is temporarily unavailable. Try again in a minute.",
    "zh": "邮件服务暂时不可用，请一分钟后重试。"
  },
  "Ссылка истекла. Запросите новую.": {
    "ru": "Ссылка истекла. Запросите новую.",
    "be": "Тэрмін дзеяння спасылкі скончыўся. Запытайце новую.",
    "en": "The link has expired. Request a new one.",
    "zh": "链接已过期，请重新获取。"
  },
  "Ссылка уже использована": {
    "ru": "Ссылка уже использована",
    "be": "Спасылка ўжо выкарыстана",
    "en": "The link has already been used",
    "zh": "链接已被使用"
  },
  "Ссылка недействительна": {
    "ru": "Ссылка недействительна",
    "be": "Спасылка несапраўдная",
    "en": "The link is not valid",
    "zh": "链接无效"
  },
  "Ссылка недействительна или истекла": {
    "ru": "Ссылка недействительна или истекла",
    "be": "Спасылка несапраўдная або пратэрмінаваная",
    "en": "The link is not valid or has expired",
    "zh": "链接无效或已过期"
  },
  "Войдите в аккаунт, чтобы подтвердить новый email": {
    "ru": "Войдите в аккаунт, чтобы подтвердить новый e-mail",
    "be": "Увайдзіце ў акаўнт, каб пацвердзіць новы e-mail",
    "en": "Sign in to confirm the new email",
    "zh": "请登录账号以确认新邮箱"
  },
  "Неверный пароль": {
    "ru": "Неверный пароль",
    "be": "Няправільны пароль",
    "en": "Incorrect password",
    "zh": "密码错误"
  },
  "Неверный текущий пароль": {
    "ru": "Неверный текущий пароль",
    "be": "Няправільны бягучы пароль",
    "en": "The current password is incorrect",
    "zh": "当前密码错误"
  },
  "Проверьте правильность заполнения формы": {
    "ru": "Проверьте правильность заполнения формы",
    "be": "Праверце, ці правільна запоўнена форма",
    "en": "Check that the form is filled in correctly",
    "zh": "请检查表单填写是否正确"
  },
  "Почтовый сервис временно недоступен": {
    "ru": "Почтовый сервис временно недоступен",
    "be": "Паштовы сэрвіс часова недаступны",
    "en": "The mail service is temporarily unavailable",
    "zh": "邮件服务暂时不可用"
  },
  "Не удалось отправить сообщение. Попробуйте позже.": {
    "ru": "Не удалось отправить сообщение. Попробуйте позже.",
    "be": "Не ўдалося адправіць паведамленне. Паспрабуйце пазней.",
    "en": "Could not send the message. Try again later.",
    "zh": "无法发送消息，请稍后再试。"
  },
  "Фотография слишком большая. Максимум 8 MB.": {
    "ru": "Фотография слишком большая. Максимум 8 МБ.",
    "be": "Фатаграфія занадта вялікая. Максімум 8 МБ.",
    "en": "The photo is too large. The maximum is 8 MB.",
    "zh": "照片过大，最大为 8 MB。"
  },
  "Не удалось загрузить фотографию": {
    "ru": "Не удалось загрузить фотографию",
    "be": "Не ўдалося загрузіць фатаграфію",
    "en": "Could not upload the photo",
    "zh": "无法上传照片"
  },
  "Разрешены только JPG, PNG и WebP": {
    "ru": "Разрешены только JPG, PNG и WebP",
    "be": "Дазволены толькі JPG, PNG і WebP",
    "en": "Only JPG, PNG and WebP are allowed",
    "zh": "仅支持 JPG、PNG 和 WebP"
  },
  "Фотография повреждена. Выберите другой файл.": {
    "ru": "Фотография повреждена. Выберите другой файл.",
    "be": "Фатаграфія пашкоджана. Выберыце іншы файл.",
    "en": "The photo is damaged. Choose another file.",
    "zh": "照片已损坏，请选择其他文件。"
  },
  "Проверьте обязательные поля заявки": {
    "ru": "Проверьте обязательные поля заявки",
    "be": "Праверце абавязковыя палі заяўкі",
    "en": "Check the required fields of the request",
    "zh": "请检查申请的必填项"
  },
  "Проверьте обязательные поля заявки на добавление объекта": {
    "ru": "Проверьте обязательные поля заявки на добавление объекта",
    "be": "Праверце абавязковыя палі заяўкі на даданне аб'екта",
    "en": "Check the required fields of the listing request",
    "zh": "请检查地点申请的必填项"
  },
  "Проверьте обязательные поля заявки на добавление мероприятия": {
    "ru": "Проверьте обязательные поля заявки на добавление мероприятия",
    "be": "Праверце абавязковыя палі заяўкі на даданне мерапрыемства",
    "en": "Check the required fields of the event request",
    "zh": "请检查活动申请的必填项"
  },
  "Неизвестный тип заявки": {
    "ru": "Неизвестный тип заявки",
    "be": "Невядомы тып заяўкі",
    "en": "Unknown request type",
    "zh": "未知的申请类型"
  },
  "Не удалось отправить заявку. Попробуйте позже.": {
    "ru": "Не удалось отправить заявку. Попробуйте позже.",
    "be": "Не ўдалося адправіць заяўку. Паспрабуйце пазней.",
    "en": "Could not send the request. Try again later.",
    "zh": "无法发送申请，请稍后再试。"
  },
  "Too many invitations, try again later": {
    "ru": "Слишком много приглашений. Повторите позже.",
    "be": "Занадта шмат запрашэнняў. Паўтарыце пазней.",
    "en": "Too many invitations. Try again later.",
    "zh": "邀请过于频繁，请稍后再试。"
  },
  "Too many friend requests, try again later": {
    "ru": "Слишком много заявок. Повторите позже.",
    "be": "Занадта шмат заявак. Паўтарыце пазней.",
    "en": "Too many requests. Try again later.",
    "zh": "好友请求过于频繁，请稍后再试。"
  },
  "Unauthorized": {
    "ru": "Войдите в аккаунт, чтобы продолжить",
    "be": "Увайдзіце ў акаўнт, каб працягнуць",
    "en": "Sign in to continue",
    "zh": "请登录后继续"
  },
  "Invalid or expired token": {
    "ru": "Сессия истекла. Войдите снова.",
    "be": "Сесія скончылася. Увайдзіце зноў.",
    "en": "Your session has expired. Sign in again.",
    "zh": "登录已过期，请重新登录。"
  },
  "Failed to create user": {
    "ru": "Не удалось создать аккаунт. Попробуйте позже.",
    "be": "Не ўдалося стварыць акаўнт. Паспрабуйце пазней.",
    "en": "Could not create the account. Try again later.",
    "zh": "无法创建账户，请稍后再试。"
  },
  "refreshToken required": {
    "ru": "Сессия истекла. Войдите снова.",
    "be": "Сесія скончылася. Увайдзіце зноў.",
    "en": "Your session has expired. Sign in again.",
    "zh": "登录已过期，请重新登录。"
  },
  "Invalid refresh token": {
    "ru": "Сессия истекла. Войдите снова.",
    "be": "Сесія скончылася. Увайдзіце зноў.",
    "en": "Your session has expired. Sign in again.",
    "zh": "登录已过期，请重新登录。"
  },
  "Refresh token expired": {
    "ru": "Сессия истекла. Войдите снова.",
    "be": "Сесія скончылася. Увайдзіце зноў.",
    "en": "Your session has expired. Sign in again.",
    "zh": "登录已过期，请重新登录。"
  },
  "User no longer exists": {
    "ru": "Этот аккаунт удалён",
    "be": "Гэты акаўнт выдалены",
    "en": "This account has been deleted",
    "zh": "该账户已被删除"
  },
  "Token required": {
    "ru": "Ссылка недействительна",
    "be": "Спасылка несапраўдная",
    "en": "The link is not valid",
    "zh": "链接无效"
  },
  "The provider has not confirmed this email": {
    "ru": "Сервис входа не подтвердил этот email",
    "be": "Сэрвіс уваходу не пацвердзіў гэты email",
    "en": "The sign-in service has not confirmed this email",
    "zh": "登录服务未确认此邮箱"
  },
  "Failed to resolve user": {
    "ru": "Не удалось войти. Попробуйте ещё раз.",
    "be": "Не ўдалося ўвайсці. Паспрабуйце яшчэ раз.",
    "en": "Could not sign you in. Try again.",
    "zh": "登录失败，请重试。"
  },
  "Auth service temporarily unavailable": {
    "ru": "Вход временно недоступен. Попробуйте позже.",
    "be": "Уваход часова недаступны. Паспрабуйце пазней.",
    "en": "Sign-in is temporarily unavailable. Try again later.",
    "zh": "登录暂时不可用，请稍后再试。"
  },
  "Мы отправили новый код подтверждения на вашу почту.": {
    "ru": "Мы отправили новый код подтверждения на вашу почту.",
    "be": "Мы адправілі новы код пацвярджэння на вашу пошту.",
    "en": "We have sent a new confirmation code to your email.",
    "zh": "新的验证码已发送到您的邮箱。"
  },
  "Код подтверждения отправлен на вашу почту.": {
    "ru": "Код подтверждения отправлен на вашу почту.",
    "be": "Код пацвярджэння адпраўлены на вашу пошту.",
    "en": "A confirmation code has been sent to your email.",
    "zh": "验证码已发送到您的邮箱。"
  },
  "Используйте временный код подтверждения.": {
    "ru": "Используйте временный код подтверждения.",
    "be": "Выкарыстайце часовы код пацвярджэння.",
    "en": "Use the temporary confirmation code.",
    "zh": "请使用临时验证码。"
  },
  "Если аккаунт существует, введите полученный код подтверждения.": {
    "ru": "Если аккаунт существует, введите полученный код подтверждения.",
    "be": "Калі акаўнт існуе, увядзіце атрыманы код пацвярджэння.",
    "en": "If the account exists, enter the confirmation code you received.",
    "zh": "如果账户存在，请输入收到的验证码。"
  },
  "Email already verified": {
    "ru": "Email уже подтверждён",
    "be": "Email ужо пацверджаны",
    "en": "This email is already confirmed",
    "zh": "该邮箱已验证"
  },
  "Пароль изменён": {
    "ru": "Пароль изменён",
    "be": "Пароль зменены",
    "en": "The password has been changed",
    "zh": "密码已修改"
  },
  "Аккаунт удалён": {
    "ru": "Аккаунт удалён",
    "be": "Акаўнт выдалены",
    "en": "The account has been deleted",
    "zh": "账户已删除"
  },
  "Cannot add yourself": {
    "ru": "Нельзя добавить в друзья самого себя",
    "be": "Нельга дадаць у сябры самога сябе",
    "en": "You cannot add yourself as a friend",
    "zh": "不能添加自己为好友"
  },
  "Already friends": {
    "ru": "Вы уже друзья",
    "be": "Вы ўжо сябры",
    "en": "You are already friends",
    "zh": "你们已经是好友"
  },
  "No registered user found with this email": {
    "ru": "Пользователь с таким email не зарегистрирован",
    "be": "Карыстальнік з такім email не зарэгістраваны",
    "en": "No user is registered with this email",
    "zh": "没有使用该邮箱注册的用户"
  },
  "Friend request not found": {
    "ru": "Заявка в друзья не найдена",
    "be": "Заяўка ў сябры не знойдзена",
    "en": "Friend request not found",
    "zh": "未找到好友请求"
  },
  "Friend request is invalid or expired": {
    "ru": "Заявка в друзья больше не действует",
    "be": "Заяўка ў сябры больш не дзейнічае",
    "en": "This friend request is no longer valid",
    "zh": "该好友请求已失效"
  },
  "Friend request is addressed to another user": {
    "ru": "Эта заявка адресована другому пользователю",
    "be": "Гэтая заяўка адрасавана іншаму карыстальніку",
    "en": "This friend request is addressed to another user",
    "zh": "该好友请求是发给其他用户的"
  },
  "Cannot accept your own request": {
    "ru": "Нельзя принять собственную заявку",
    "be": "Нельга прыняць уласную заяўку",
    "en": "You cannot accept your own request",
    "zh": "不能接受自己发出的请求"
  },
  "Friend not found": {
    "ru": "Друг не найден",
    "be": "Сябар не знойдзены",
    "en": "Friend not found",
    "zh": "未找到好友"
  },
  "Invite link is invalid or expired.": {
    "ru": "Ссылка-приглашение недействительна или истекла",
    "be": "Спасылка-запрашэнне несапраўдная або скончылася",
    "en": "The invite link is not valid or has expired",
    "zh": "邀请链接无效或已过期"
  },
  "Cannot accept your own invite.": {
    "ru": "Нельзя принять собственное приглашение",
    "be": "Нельга прыняць уласнае запрашэнне",
    "en": "You cannot accept your own invite",
    "zh": "不能接受自己发出的邀请"
  },
  "Cannot decline your own invite.": {
    "ru": "Нельзя отклонить собственное приглашение",
    "be": "Нельга адхіліць уласнае запрашэнне",
    "en": "You cannot decline your own invite",
    "zh": "不能拒绝自己发出的邀请"
  },
  "This is an addressed friend request. Accept it from the Friends page.": {
    "ru": "Это личная заявка в друзья. Примите её на странице «Друзья».",
    "be": "Гэта асабістая заяўка ў сябры. Прыміце яе на старонцы «Сябры».",
    "en": "This is a personal friend request. Accept it on the Friends page.",
    "zh": "这是定向好友请求，请在“好友”页面接受。"
  },
  "Too many checkout attempts": {
    "ru": "Слишком много попыток оплаты. Повторите позже.",
    "be": "Занадта шмат спроб аплаты. Паўтарыце пазней.",
    "en": "Too many payment attempts. Try again later.",
    "zh": "支付尝试过于频繁，请稍后再试。"
  },
  "Too many tester access attempts": {
    "ru": "Слишком много попыток. Повторите позже.",
    "be": "Занадта шмат спроб. Паўтарыце пазней.",
    "en": "Too many attempts. Try again later.",
    "zh": "尝试次数过多，请稍后再试。"
  },
  "Invalid QA paid mode": {
    "ru": "Неверные данные запроса",
    "be": "Некарэктныя даныя запыту",
    "en": "Invalid request data",
    "zh": "请求数据无效"
  },
  "Invalid billing mode": {
    "ru": "Неверный способ оплаты группы",
    "be": "Няправільны спосаб аплаты групы",
    "en": "Invalid group payment mode",
    "zh": "团队付款方式无效"
  },
  "Invalid checkout payload": {
    "ru": "Неверные данные оплаты",
    "be": "Няправільныя даныя аплаты",
    "en": "Invalid payment details",
    "zh": "支付信息无效"
  },
  "Payment not found": {
    "ru": "Платёж не найден",
    "be": "Плацёж не знойдзены",
    "en": "Payment not found",
    "zh": "未找到付款"
  },
  "Invalid mock outcome": {
    "ru": "Неверные данные запроса",
    "be": "Некарэктныя даныя запыту",
    "en": "Invalid request data",
    "zh": "请求数据无效"
  },
  "Invalid tester secret": {
    "ru": "Неверный код тестировщика",
    "be": "Няправільны код тэсціроўшчыка",
    "en": "Invalid tester code",
    "zh": "测试员代码无效"
  },
  "Tester access is unavailable": {
    "ru": "Доступ тестировщика недоступен",
    "be": "Доступ тэсціроўшчыка недаступны",
    "en": "Tester access is unavailable",
    "zh": "测试员访问不可用"
  },
  "Invalid tester grant": {
    "ru": "Неверные данные запроса",
    "be": "Некарэктныя даныя запыту",
    "en": "Invalid request data",
    "zh": "请求数据无效"
  },
  "Invalid tester revoke": {
    "ru": "Неверные данные запроса",
    "be": "Некарэктныя даныя запыту",
    "en": "Invalid request data",
    "zh": "请求数据无效"
  },
  "The plan switch exists only on the QA stack": {
    "ru": "Переключатель тарифа есть только на тестовом стенде",
    "be": "Пераключальнік тарыфу ёсць толькі на тэставым стэндзе",
    "en": "The plan switch exists only on the test site",
    "zh": "套餐切换仅在测试站点可用"
  },
  "Only the organizer can choose the group billing mode": {
    "ru": "Способ оплаты группы выбирает только организатор",
    "be": "Спосаб аплаты групы выбірае толькі арганізатар",
    "en": "Only the organizer can choose how the group pays",
    "zh": "只有组织者可以选择团队付款方式"
  },
  "Organizer payment is active or waiting for confirmation": {
    "ru": "Оплата организатора действует или ждёт подтверждения",
    "be": "Аплата арганізатара дзейнічае або чакае пацвярджэння",
    "en": "The organizer's payment is active or waiting for confirmation",
    "zh": "组织者的付款已生效或正在等待确认"
  },
  "Annual billing is temporarily unavailable": {
    "ru": "Оплата за год временно недоступна",
    "be": "Аплата за год часова недаступная",
    "en": "Annual billing is temporarily unavailable",
    "zh": "年付暂时不可用"
  },
  "WebPay merchant credentials are not configured yet": {
    "ru": "Онлайн-оплата пока недоступна",
    "be": "Анлайн-аплата пакуль недаступная",
    "en": "Online payment is not available yet",
    "zh": "在线支付尚未开放"
  },
  "WebPay adapter awaits the official merchant integration contract": {
    "ru": "Онлайн-оплата пока недоступна",
    "be": "Анлайн-аплата пакуль недаступная",
    "en": "Online payment is not available yet",
    "zh": "在线支付尚未开放"
  },
  "WebPay checkout prices are not fully configured": {
    "ru": "Онлайн-оплата пока недоступна",
    "be": "Анлайн-аплата пакуль недаступная",
    "en": "Online payment is not available yet",
    "zh": "在线支付尚未开放"
  },
  "WebPay checkout adapter implementation is pending": {
    "ru": "Онлайн-оплата пока недоступна",
    "be": "Анлайн-аплата пакуль недаступная",
    "en": "Online payment is not available yet",
    "zh": "在线支付尚未开放"
  },
  "Production BYN tariff prices are not configured": {
    "ru": "Онлайн-оплата пока недоступна",
    "be": "Анлайн-аплата пакуль недаступная",
    "en": "Online payment is not available yet",
    "zh": "在线支付尚未开放"
  },
  "Mock payments are disabled": {
    "ru": "Тестовая оплата отключена",
    "be": "Тэставая аплата адключана",
    "en": "Test payments are turned off",
    "zh": "测试支付已关闭"
  },
  "Mock checkout is not allowed in production": {
    "ru": "Тестовая оплата отключена",
    "be": "Тэставая аплата адключана",
    "en": "Test payments are turned off",
    "zh": "测试支付已关闭"
  },
  "tripId is required for a group payment": {
    "ru": "Выберите поездку, за которую хотите заплатить",
    "be": "Выберыце паездку, за якую хочаце заплаціць",
    "en": "Choose the trip you want to pay for",
    "zh": "请选择要付款的行程"
  },
  "tripId is required": {
    "ru": "Выберите поездку",
    "be": "Выберыце паездку",
    "en": "Choose a trip",
    "zh": "请选择行程"
  },
  "Only the organizer can pay for the whole group": {
    "ru": "Оплатить всю группу может только организатор",
    "be": "Аплаціць усю групу можа толькі арганізатар",
    "en": "Only the organizer can pay for the whole group",
    "zh": "只有组织者可以为整个团队付款"
  },
  "Choose organizer-paid mode before paying for the whole group": {
    "ru": "Сначала выберите оплату за всю группу организатором",
    "be": "Спачатку выберыце аплату за ўсю групу арганізатарам",
    "en": "First choose that the organizer pays for the group",
    "zh": "请先选择由组织者为团队付款"
  },
  "This group is paid by its organizer": {
    "ru": "Эту группу оплачивает организатор",
    "be": "Гэтую групу аплачвае арганізатар",
    "en": "The organizer pays for this group",
    "zh": "该团队由组织者付款"
  },
  "Idempotency key already used for another checkout": {
    "ru": "Этот запрос на оплату уже использован. Начните оплату заново.",
    "be": "Гэты запыт на аплату ўжо выкарыстаны. Пачніце аплату нанова.",
    "en": "This payment request has already been used. Start the payment again.",
    "zh": "该支付请求已被使用，请重新发起支付。"
  },
  "Payment owner no longer exists": {
    "ru": "Аккаунт, с которого начата оплата, удалён",
    "be": "Акаўнт, з якога пачата аплата, выдалены",
    "en": "The account that started this payment has been deleted",
    "zh": "发起付款的账户已被删除"
  },
  "Payment trip no longer exists": {
    "ru": "Поездка, за которую начата оплата, удалена",
    "be": "Паездка, за якую пачата аплата, выдалена",
    "en": "The trip of this payment has been deleted",
    "zh": "该付款对应的行程已被删除"
  },
  "Not a mock payment": {
    "ru": "Это не тестовый платёж",
    "be": "Гэта не тэставы плацёж",
    "en": "This is not a test payment",
    "zh": "这不是测试支付"
  },
  "Payment does not belong to this account": {
    "ru": "Этот платёж относится к другому аккаунту",
    "be": "Гэты плацёж адносіцца да іншага акаўнта",
    "en": "This payment belongs to another account",
    "zh": "该付款属于其他账户"
  },
  "Payment is already finalized": {
    "ru": "Этот платёж уже завершён",
    "be": "Гэты плацёж ужо завершаны",
    "en": "This payment is already completed",
    "zh": "该付款已完成"
  },
  "Local paid shortcut is unavailable": {
    "ru": "Эта функция здесь недоступна",
    "be": "Гэтая функцыя тут недаступная",
    "en": "This function is not available here",
    "zh": "此功能在这里不可用"
  },
  "Billing tester privilege required": {
    "ru": "Нужен доступ тестировщика",
    "be": "Патрэбны доступ тэсціроўшчыка",
    "en": "Tester access is required",
    "zh": "需要测试员权限"
  },
  "Tester group overrides are limited to your own groups": {
    "ru": "Тестировщик может менять тариф только своих групп",
    "be": "Тэсціроўшчык можа змяняць тарыф толькі сваіх груп",
    "en": "A tester can change the plan of their own groups only",
    "zh": "测试员只能修改自己团队的套餐"
  },
  "Файл слишком большой. Максимум 5 MB.": {
    "ru": "Файл слишком большой. Максимум 5 MB.",
    "be": "Файл занадта вялікі. Максімум 5 MB.",
    "en": "The file is too large. The maximum is 5 MB.",
    "zh": "文件太大，最大 5 MB。"
  },
  "Файл не загружен": {
    "ru": "Файл не загружен",
    "be": "Файл не загружаны",
    "en": "No file was uploaded",
    "zh": "未上传文件"
  },
  "Ошибка загрузки файла": {
    "ru": "Ошибка загрузки файла",
    "be": "Памылка загрузкі файла",
    "en": "Could not upload the file",
    "zh": "文件上传失败"
  },
  "Изображение повреждено или имеет неподдерживаемый формат": {
    "ru": "Изображение повреждено или имеет неподдерживаемый формат",
    "be": "Выява пашкоджана або мае непадтрыманы фармат",
    "en": "The image is damaged or has an unsupported format",
    "zh": "图片已损坏或格式不受支持"
  },
  "Email delivery failed": {
    "ru": "Не удалось отправить сообщение. Попробуйте позже.",
    "be": "Не ўдалося адправіць паведамленне. Паспрабуйце пазней.",
    "en": "Could not send the message. Try again later.",
    "zh": "无法发送消息，请稍后再试。"
  },
  "Forbidden": {
    "ru": "Нет доступа к этому действию",
    "be": "Няма доступу да гэтага дзеяння",
    "en": "You do not have access to this action",
    "zh": "您无权执行此操作"
  },
  "Group is closed and read-only": {
    "ru": "Группа закрыта, доступен только просмотр",
    "be": "Група закрыта, даступны толькі прагляд",
    "en": "The group is closed and can only be viewed",
    "zh": "团队已关闭，仅可查看"
  },
  "Only the organizer can manage the group": {
    "ru": "Управлять группой может только организатор",
    "be": "Кіраваць групай можа толькі арганізатар",
    "en": "Only the organizer can manage the group",
    "zh": "只有组织者可以管理团队"
  },
  "This invite is no longer active": {
    "ru": "Это приглашение больше не действует",
    "be": "Гэтае запрашэнне больш не дзейнічае",
    "en": "This invite is no longer active",
    "zh": "该邀请已失效"
  },
  "Invite recipient is required": {
    "ru": "Укажите, кого пригласить",
    "be": "Пакажыце, каго запрасіць",
    "en": "Enter whom to invite",
    "zh": "请填写要邀请的人"
  },
  "All 8 participant slots are occupied or reserved": {
    "ru": "Все 8 мест в группе заняты или ждут ответа",
    "be": "Усе 8 месцаў у групе занятыя або чакаюць адказу",
    "en": "All 8 places in the group are taken or reserved",
    "zh": "团队的 8 个名额已占满或已预留"
  },
  "The group already has 8 accepted participants": {
    "ru": "В группе уже 8 участников",
    "be": "У групе ўжо 8 удзельнікаў",
    "en": "The group already has 8 participants",
    "zh": "团队已有 8 名成员"
  },
  "Invite is addressed to another email": {
    "ru": "Приглашение отправлено на другой email",
    "be": "Запрашэнне адпраўлена на іншы email",
    "en": "The invite was sent to another email",
    "zh": "该邀请发送给了其他邮箱"
  },
  "Invite has already been used": {
    "ru": "Приглашение уже использовано",
    "be": "Запрашэнне ўжо выкарыстана",
    "en": "The invite has already been used",
    "zh": "该邀请已被使用"
  },
  "Invite was accepted": {
    "ru": "Приглашение уже принято",
    "be": "Запрашэнне ўжо прынята",
    "en": "The invite has already been accepted",
    "zh": "该邀请已被接受"
  },
  "Invite was declined": {
    "ru": "Приглашение отклонено",
    "be": "Запрашэнне адхілена",
    "en": "The invite was declined",
    "zh": "该邀请已被拒绝"
  },
  "Invite was revoked": {
    "ru": "Приглашение отозвано",
    "be": "Запрашэнне адклікана",
    "en": "The invite was withdrawn",
    "zh": "该邀请已被撤回"
  },
  "Invite has expired": {
    "ru": "Срок приглашения истёк",
    "be": "Тэрмін запрашэння скончыўся",
    "en": "The invite has expired",
    "zh": "该邀请已过期"
  },
  "Invite is not pending": {
    "ru": "На это приглашение уже ответили",
    "be": "На гэтае запрашэнне ўжо адказалі",
    "en": "This invite has already been answered",
    "zh": "该邀请已得到答复"
  },
  "Member not found": {
    "ru": "Участник не найден",
    "be": "Удзельнік не знойдзены",
    "en": "Participant not found",
    "zh": "未找到成员"
  },
  "Group chat is available on a paid plan": {
    "ru": "Групповой чат доступен на платном тарифе",
    "be": "Групавы чат даступны на платным тарыфе",
    "en": "Group chat is available on a paid plan",
    "zh": "付费套餐才能使用群聊"
  },
  "Too many messages, slow down": {
    "ru": "Слишком много сообщений. Подождите немного.",
    "be": "Занадта шмат паведамленняў. Пачакайце крыху.",
    "en": "Too many messages. Wait a moment.",
    "zh": "消息过于频繁，请稍候。"
  }
};

/** Also exposed for direct contract tests. */
export function localizedSystemError(error: string, language: unknown): string {
  const locale = normalizePublicMessageLocale(language);
  return MESSAGES[error]?.[locale] ?? error;
}

/** Only API routes presented to ordinary users. Never intercept admin, service or health endpoints. */
const USER_ROUTE = /^\/api\/(?:auth|trips|notifications|profile|friends|billing|transport|uploads|contact|partner-requests)(?:\/|$)/;
const AUTH_ROUTE = /^\/api\/auth(?:\/|$)/;
export function localizePublicApiErrors(req: Request, res: Response, next: NextFunction): void {
  if (!USER_ROUTE.test(req.path)) { next(); return; }
  // Taken here: inside a mounted router the path no longer has its prefix.
  const authRoute = AUTH_ROUTE.test(req.path);
  const sendJson = res.json.bind(res);
  res.json = ((data: unknown) => {
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const payload = data as Record<string, unknown>;
      const language = req.header("accept-language");
      if (res.statusCode >= 400 && typeof payload.error === "string") {
        return sendJson({ ...payload, error: localizedSystemError(payload.error, language) });
      }
      // The account screens show the note of a successful answer as it is.
      if (authRoute && typeof payload.message === "string") {
        return sendJson({ ...payload, message: localizedSystemError(payload.message, language) });
      }
    }
    return sendJson(data);
  }) as typeof res.json;
  next();
}
