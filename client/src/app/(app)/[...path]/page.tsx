import { notFound } from "next/navigation";

/** Every address without a page of its own: the visitor gets the site's 404 page in the language of the address. */
export default function UnknownAddressPage() {
  notFound();
}
