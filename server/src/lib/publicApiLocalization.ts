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
  }
};

/** Also exposed for direct contract tests. */
export function localizedSystemError(error: string, language: unknown): string {
  const locale = normalizePublicMessageLocale(language);
  return MESSAGES[error]?.[locale] ?? error;
}

/** Only API routes presented to ordinary users. Never intercept admin, service or health endpoints. */
const USER_ROUTE = /^\/api\/(?:auth|trips|notifications|profile|friends|billing|transport|uploads|contact|partner-requests)(?:\/|$)/;
export function localizePublicApiErrors(req: Request, res: Response, next: NextFunction): void {
  if (!USER_ROUTE.test(req.path)) { next(); return; }
  const sendJson = res.json.bind(res);
  res.json = ((data: unknown) => {
    if (res.statusCode >= 400 && data && typeof data === "object" && !Array.isArray(data)) {
      const payload = data as Record<string, unknown>;
      if (typeof payload.error === "string") {
        return sendJson({ ...payload, error: localizedSystemError(payload.error, req.header("accept-language")) });
      }
    }
    return sendJson(data);
  }) as typeof res.json;
  next();
}
