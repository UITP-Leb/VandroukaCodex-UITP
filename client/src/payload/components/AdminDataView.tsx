import type { AdminViewServerProps } from "payload";
import { DefaultTemplate } from "@payloadcms/next/templates";
import { redirect } from "next/navigation";
import { adminLoginPath } from "../lib/adminLoginRedirect";
import ResourceBrowser from "./ResourceBrowser";

/**
 * RootPage draws the native header and sidebar, and checks the session, only for the
 * views of Payload itself. A view with a path of its own has to do both.
 */
export default function AdminDataView({ initPageResult, params, searchParams, viewActions }: AdminViewServerProps) {
  const { locale, permissions, req, visibleEntities } = initPageResult;
  if (!req.user) {
    const resource = searchParams?.resource;
    redirect(adminLoginPath(typeof resource === "string" ? `/admin/data?resource=${encodeURIComponent(resource)}` : "/admin/data"));
  }
  // Called as a function: as an element, its shared props break hydration in development at random.
  return DefaultTemplate({
    children: <ResourceBrowser />,
    i18n: req.i18n,
    locale,
    params,
    payload: req.payload,
    permissions,
    req,
    searchParams,
    user: req.user,
    viewActions,
    visibleEntities: { collections: visibleEntities.collections, globals: visibleEntities.globals },
  });
}
