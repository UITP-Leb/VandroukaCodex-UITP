import { APIError, type CollectionConfig } from "payload";
import { ADMIN_PASSWORD_TOO_SHORT, adminPasswordTooShort } from "@/admin/passwordPolicy";
import { writePayloadAudit } from "../audit";
import { keepOneSuperadmin } from "../lib/superadminGuard";

const PASSWORD_OPERATIONS = ["create", "update", "resetPassword"];

export const AdminUsers: CollectionConfig = {
  slug: "admin-users",
  auth: {
    forgotPassword: {
      expiration: 60 * 60 * 1000,
      generateEmailSubject: () => "Сброс пароля BELTRIP Admin",
      generateEmailHTML: ({ token }) => {
        const origin = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
        const url = `${origin}/admin/reset/${token}`;
        return `<p>Получен запрос на сброс пароля BELTRIP Admin.</p><p><a href="${url}">Установить новый пароль</a></p><p>Ссылка действует один час. Если это были не вы, проигнорируйте письмо.</p><p>${url}</p>`;
      },
    },
  },
  admin: {
    useAsTitle: "email",
    group: "Система",
    description: "Администраторы панели управления",
    hidden: ({ user }) => (user as { role?: string } | undefined)?.role !== "superadmin",
  },
  labels: {
    singular: "Администратор",
    plural: "Администраторы",
  },
  access: {
    read: ({ req }) => {
      if ((req.user as { role?: string } | undefined)?.role === "superadmin") return true;
      return req.user ? { id: { equals: req.user.id } } : false;
    },
    create: ({ req }) => (req.user as { role?: string } | undefined)?.role === "superadmin",
    update: ({ req }) => {
      if ((req.user as { role?: string } | undefined)?.role === "superadmin") return true;
      return req.user ? { id: { equals: req.user.id } } : false;
    },
    delete: ({ req }) => (req.user as { role?: string } | undefined)?.role === "superadmin",
  },
  hooks: {
    beforeOperation: [
      ({ args, operation }) => {
        const password = (args as { data?: { password?: unknown } }).data?.password;
        if (!PASSWORD_OPERATIONS.includes(operation) || !password) return;
        if (adminPasswordTooShort(password)) throw new APIError(ADMIN_PASSWORD_TOO_SHORT, 400, null, true);
      },
    ],
    beforeChange: [
      async ({ data, originalDoc, operation, req }) => {
        const losesRole = operation === "update"
          && originalDoc?.role === "superadmin"
          && data.role !== undefined
          && data.role !== "superadmin";
        if (losesRole) await keepOneSuperadmin(req, originalDoc.id);
        return data;
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        const account = await req.payload.findByID({
          collection: "admin-users", id, depth: 0, disableErrors: true, overrideAccess: true, req,
        });
        if (account?.role === "superadmin") await keepOneSuperadmin(req, id);
      },
    ],
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        if (!req.user) return doc;
        await writePayloadAudit(
          req,
          `admin.${operation}`,
          "admin_users",
          doc.id,
          previousDoc ? { email: previousDoc.email, name: previousDoc.name, role: previousDoc.role } : null,
          { email: doc.email, name: doc.name, role: doc.role },
        );
        return doc;
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        await writePayloadAudit(
          req,
          "admin.delete",
          "admin_users",
          doc.id,
          { email: doc.email, name: doc.name, role: doc.role },
          null,
        );
        return doc;
      },
    ],
  },
  fields: [
    {
      name: "name",
      type: "text",
      label: "Имя",
      required: true,
      access: {
        update: ({ req }) => Boolean(req.user),
      },
    },
    {
      name: "role",
      type: "select",
      label: "Роль",
      defaultValue: "admin",
      options: [
        { label: "Суперадмин", value: "superadmin" },
        { label: "Администратор", value: "admin" },
        { label: "Менеджер контента", value: "content-manager" },
        { label: "Модератор", value: "moderator" },
      ],
      required: true,
      access: {
        update: ({ req }) => (req.user as { role?: string } | undefined)?.role === "superadmin",
      },
    },
  ],
};
