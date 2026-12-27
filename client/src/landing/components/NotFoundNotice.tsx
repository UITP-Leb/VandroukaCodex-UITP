import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import Header from "./Header";

/** Shown instead of a removed article or event: the menu and the way back to the list. */
export default function NotFoundNotice({ title, backHref, backLabel }: { title: string; backHref: string; backLabel: string }) {
  return (
    <div className="bg-white min-h-screen text-black font-sans flex flex-col">
      <Header />
      <main className="flex-1 w-full flex flex-col items-center justify-center gap-6 px-6 text-center">
        <h1 className="text-2xl font-bold">{title}</h1>
        <Link href={backHref} className="inline-flex items-center gap-2 text-sm font-bold uppercase tracking-widest">
          <ArrowLeft size={18} aria-hidden />
          {backLabel}
        </Link>
      </main>
    </div>
  );
}
